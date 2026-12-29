"""Optional 100% local background removal module (fail-closed, lazy rembg import).

Updates only the pixel content of ``data/media_webp/<id>.webp`` (after saving a
single opaque backup copy in ``data/media_originals/<id>.webp``) and never alters
SQLite IDs, ``file_sha256``, ``image_rel_path``, or ``bundle_sha256``.
"""

from __future__ import annotations

import io
import os
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from PIL import Image, ImageOps, UnidentifiedImageError

from cli.image_proc import _resize_to_max_side, atomic_write_bytes

DEFAULT_REMOVE_BG_MODEL = "isnet-general-use"
BG_PADDING_RATIO = 0.06
BG_MAX_SIDE_PX = 1024
BG_WEBP_QUALITY = 85
ALPHA_TRANSPARENT_THRESHOLD = 128
ALPHA_BBOX_THRESHOLD = 16
MIN_PERIMETER_TRANSPARENT_RATIO = 0.15
MIN_OPAQUE_RATIO = 0.02
MAX_OPAQUE_RATIO = 0.98

INSTALL_HINT = "Install optional background removal: pip install rembg onnxruntime"

RemoverCallable = Callable[[Image.Image], Image.Image | bytes]

_SESSIONS: dict[str, Any] = {}


class BgRemoveError(RuntimeError):
    """Base error raised during local background removal."""


class BgRemoveUnavailableError(BgRemoveError):
    """Raised when optional dependency ``rembg`` (or ``onnxruntime``) is not installed."""


@dataclass(frozen=True, slots=True)
class BgRemoveResult:
    """Result returned by ``remove_background_pil``."""

    status: Literal["ok", "skipped_low_quality"]
    image: Image.Image | None
    opaque_ratio: float


@dataclass(frozen=True, slots=True)
class BgRemoveBatchReport:
    """Structured JSON summary emitted by the ``remove-bg`` CLI subcommand."""

    processed: int
    already_transparent: int
    skipped_low_quality: int
    missing_media: int
    failed: int
    originals_dir: str


def ensure_rembg_available() -> Any:
    """Lazy-import ``rembg`` or raise a clear ``BgRemoveUnavailableError``."""
    try:
        import rembg  # type: ignore[import-not-found]
    except ImportError as exc:
        raise BgRemoveUnavailableError(
            f"Optional dependency 'rembg' is not installed. {INSTALL_HINT}"
        ) from exc
    if rembg is None:
        raise BgRemoveUnavailableError(
            f"Optional dependency 'rembg' is not available. {INSTALL_HINT}"
        )
    return rembg


def _resolve_model_name(model_name: str | None = None) -> str:
    """Resolve the background removal model name from argument or REMOVE_BG_MODEL env."""
    raw = model_name if model_name is not None else os.getenv("REMOVE_BG_MODEL", "")
    cleaned = raw.strip()
    return cleaned or DEFAULT_REMOVE_BG_MODEL


def _get_default_remover(model_name: str | None = None) -> RemoverCallable:
    """Return a cached local ``rembg`` remover callable for the resolved ONNX model."""
    rembg = ensure_rembg_available()
    model = _resolve_model_name(model_name)
    session = _SESSIONS.get(model)
    if session is None:
        try:
            session = rembg.new_session(model)
        except ImportError as exc:
            raise BgRemoveUnavailableError(
                f"Optional dependency 'onnxruntime' (required by rembg) is missing. {INSTALL_HINT}"
            ) from exc
        _SESSIONS[model] = session

    def _run(img: Image.Image) -> Image.Image:
        return rembg.remove(img, session=session)

    return _run


def _image_has_alpha_channel(img: Image.Image) -> bool:
    """Return True if a PIL image carries an explicit alpha or palette transparency channel."""
    return img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info)


def _check_pil_transparent_perimeter(img: Image.Image) -> bool:
    """Check whether >= 15% of unique perimeter pixels have alpha < 128."""
    if not _image_has_alpha_channel(img):
        return False
    rgba = img.convert("RGBA")
    width, height = rgba.size
    if width <= 0 or height <= 0:
        return False

    alpha_band = rgba.getchannel("A")
    alpha_bytes = alpha_band.tobytes()

    transparent_count = 0
    total_perimeter = 0

    if height == 1:
        for x in range(width):
            total_perimeter += 1
            if alpha_bytes[x] < ALPHA_TRANSPARENT_THRESHOLD:
                transparent_count += 1
    elif width == 1:
        for y in range(height):
            total_perimeter += 1
            if alpha_bytes[y] < ALPHA_TRANSPARENT_THRESHOLD:
                transparent_count += 1
    else:
        # Top row (y = 0) and bottom row (y = height - 1), including all 4 corners.
        top_offset = 0
        bottom_offset = (height - 1) * width
        for x in range(width):
            total_perimeter += 1
            if alpha_bytes[top_offset + x] < ALPHA_TRANSPARENT_THRESHOLD:
                transparent_count += 1
            total_perimeter += 1
            if alpha_bytes[bottom_offset + x] < ALPHA_TRANSPARENT_THRESHOLD:
                transparent_count += 1
        # Left column (x = 0) and right column (x = width - 1), excluding corners.
        for y in range(1, height - 1):
            row_offset = y * width
            total_perimeter += 1
            if alpha_bytes[row_offset] < ALPHA_TRANSPARENT_THRESHOLD:
                transparent_count += 1
            total_perimeter += 1
            if alpha_bytes[row_offset + width - 1] < ALPHA_TRANSPARENT_THRESHOLD:
                transparent_count += 1

    if total_perimeter == 0:
        return False
    return (transparent_count / total_perimeter) >= MIN_PERIMETER_TRANSPARENT_RATIO


def has_transparent_background(image_path_or_pil: Path | str | Image.Image) -> bool:
    """Return True if the image has RGBA/LA alpha and >= 15% transparent perimeter pixels."""
    if isinstance(image_path_or_pil, Image.Image):
        return _check_pil_transparent_perimeter(image_path_or_pil)

    image_path = Path(image_path_or_pil)
    try:
        with Image.open(image_path) as opened:
            opened.load()
            return _check_pil_transparent_perimeter(opened)
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise BgRemoveError(
            f"Failed to inspect alpha channel for {image_path.name}: {exc}"
        ) from exc


def remove_background_pil(
    pil_image: Image.Image,
    remover_fn: RemoverCallable | None = None,
    *,
    model_name: str | None = None,
    max_side_px: int = BG_MAX_SIDE_PX,
) -> BgRemoveResult:
    """Remove background from a PIL image with fail-closed quality guards and auto-crop.

    Quality checks run on the raw RGBA output BEFORE cropping or adding the 6%
    transparent padding so uncut (>= 98% opaque) or empty (< 2% opaque) outputs
    are safely rejected as ``skipped_low_quality``.
    """
    active_remover = remover_fn if remover_fn is not None else _get_default_remover(model_name)
    input_rgba = ImageOps.exif_transpose(pil_image).convert("RGBA")

    raw_output = active_remover(input_rgba)
    if isinstance(raw_output, (bytes, bytearray)):
        try:
            with Image.open(io.BytesIO(raw_output)) as decoded:
                decoded.load()
                raw_rgba = decoded.convert("RGBA")
        except (UnidentifiedImageError, OSError, ValueError) as exc:
            raise BgRemoveError(
                f"Background remover returned unreadable image bytes: {exc}"
            ) from exc
    elif isinstance(raw_output, Image.Image):
        raw_rgba = raw_output.convert("RGBA")
    else:
        raise BgRemoveError(
            f"Background remover returned unsupported type: {type(raw_output).__name__}"
        )

    # Evaluate opaque pixel ratio on the raw output BEFORE auto-crop + padding.
    raw_alpha = raw_rgba.getchannel("A")
    alpha_bytes = raw_alpha.tobytes()
    total_px = len(alpha_bytes)
    opaque_px = sum(1 for a in alpha_bytes if a >= ALPHA_TRANSPARENT_THRESHOLD)
    opaque_ratio = (opaque_px / total_px) if total_px > 0 else 0.0

    if total_px == 0 or opaque_ratio < MIN_OPAQUE_RATIO or opaque_ratio > MAX_OPAQUE_RATIO:
        return BgRemoveResult(
            status="skipped_low_quality",
            image=None,
            opaque_ratio=opaque_ratio,
        )

    bbox_mask = raw_alpha.point(lambda a: 255 if a >= ALPHA_BBOX_THRESHOLD else 0)
    bbox = bbox_mask.getbbox()
    if bbox is None:
        return BgRemoveResult(
            status="skipped_low_quality",
            image=None,
            opaque_ratio=opaque_ratio,
        )

    cropped = raw_rgba.crop(bbox)
    pad_x = max(1, round(cropped.width * BG_PADDING_RATIO))
    pad_y = max(1, round(cropped.height * BG_PADDING_RATIO))
    canvas = Image.new(
        "RGBA",
        (cropped.width + 2 * pad_x, cropped.height + 2 * pad_y),
        (0, 0, 0, 0),
    )
    canvas.paste(cropped, (pad_x, pad_y))

    resized = _resize_to_max_side(canvas, max_side_px=max_side_px)
    # Reconstruct pixel buffer from raw bytes to guarantee clean metadata-free RGBA output.
    normalized_rgba = Image.frombytes("RGBA", resized.size, resized.tobytes())

    if not has_transparent_background(normalized_rgba):
        return BgRemoveResult(
            status="skipped_low_quality",
            image=None,
            opaque_ratio=opaque_ratio,
        )

    return BgRemoveResult(
        status="ok",
        image=normalized_rgba,
        opaque_ratio=opaque_ratio,
    )


def process_media_file_remove_bg(
    media_webp_path: Path,
    originals_dir: Path,
    force: bool = False,
    remover_fn: RemoverCallable | None = None,
    *,
    model_name: str | None = None,
) -> Literal["processed", "already_transparent", "skipped_low_quality"]:
    """Idempotently remove background from ``media_webp/<id>.webp`` preserving original once.

    - Skips already transparent WebP files unless ``force=True``.
    - Saves the opaque original WebP atomically into ``originals_dir / name`` once.
    - Writes the new RGBA WebP (lossless=False, quality=85, method=4) atomically.
    - On low-quality output, leaves both ``media_webp_path`` and ``originals_dir`` untouched.
    """
    target_path = Path(media_webp_path)
    backup_dir = Path(originals_dir)
    if not force and has_transparent_background(target_path):
        return "already_transparent"

    backup_path = backup_dir / target_path.name
    source_path = backup_path if (force and backup_path.is_file()) else target_path

    try:
        with Image.open(source_path) as opened:
            opened.load()
            result = remove_background_pil(
                opened,
                remover_fn=remover_fn,
                model_name=model_name,
            )
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise BgRemoveError(f"Failed to open media image {source_path.name}: {exc}") from exc

    if result.status != "ok" or result.image is None:
        return "skipped_low_quality"

    if not backup_path.exists():
        original_bytes = target_path.read_bytes()
        atomic_write_bytes(backup_path, original_bytes)

    buffer = io.BytesIO()
    try:
        result.image.save(
            buffer,
            format="WEBP",
            lossless=False,
            quality=BG_WEBP_QUALITY,
            method=4,
        )
    except OSError as exc:
        raise BgRemoveError(
            f"Failed to encode transparent WebP for {target_path.name}: {exc}"
        ) from exc

    atomic_write_bytes(target_path, buffer.getvalue())
    return "processed"
