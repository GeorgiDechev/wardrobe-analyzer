"""Image deduplication (SHA-256), EXIF stripping, resizing, and atomic WebP conversion."""

from __future__ import annotations

import hashlib
import io
import logging
import os
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageOps, UnidentifiedImageError

logger = logging.getLogger(__name__)

SUPPORTED_IMAGE_EXTENSIONS: frozenset[str] = frozenset(
    {".jpg", ".jpeg", ".png", ".webp", ".heic"}
)
HASH_CHUNK_SIZE = 65536


def _register_optional_heif() -> bool:
    """Register pillow-heif opener when installed; fail-closed per file otherwise."""
    try:
        import pillow_heif  # type: ignore[import-not-found]
    except ImportError:
        return False
    pillow_heif.register_heif_opener()
    return True


HEIF_SUPPORTED: bool = _register_optional_heif()


class ImageProcessingError(RuntimeError):
    """Base error raised when an input image cannot be decoded or normalized."""


class UnsupportedImageFormatError(ImageProcessingError):
    """Raised for unsupported extensions or HEIC files when pillow-heif is absent."""


@dataclass(frozen=True, slots=True)
class ProcessedImage:
    """Metadata and bytes produced by normalizing an input garment photo to WebP."""

    garment_id: str
    file_sha256: str
    output_path: Path
    image_rel_path: str
    webp_bytes: bytes
    width: int
    height: int


def compute_file_sha256(file_path: Path) -> str:
    """Compute SHA-256 hex digest over the raw bytes of the original file."""
    hasher = hashlib.sha256()
    with file_path.open("rb") as handle:
        while chunk := handle.read(HASH_CHUNK_SIZE):
            hasher.update(chunk)
    return hasher.hexdigest()


def derive_garment_id(file_sha256: str) -> str:
    """Derive canonical 16-hex-character garment id from the full SHA-256 digest."""
    return file_sha256[:16]


def scan_inbox_files(inbox_dir: Path) -> tuple[list[Path], list[Path]]:
    """Scan an inbox directory recursively and partition supported vs unsupported files.

    Returns deterministic path-sorted lists: (supported_images, unsupported_files).
    """
    if not inbox_dir.exists():
        return [], []

    supported: list[Path] = []
    unsupported: list[Path] = []
    for entry in sorted(inbox_dir.rglob("*")):
        if not entry.is_file():
            continue
        if entry.suffix.lower() in SUPPORTED_IMAGE_EXTENSIONS:
            supported.append(entry)
        else:
            unsupported.append(entry)
    return supported, unsupported


def atomic_write_bytes(dest_path: Path, payload: bytes) -> None:
    """Atomically write bytes to dest_path via a sibling .tmp file and os.replace."""
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = dest_path.with_name(f"{dest_path.name}.{os.getpid()}.tmp")
    try:
        with tmp_path.open("wb") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, dest_path)
    except BaseException:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError as cleanup_exc:
                logger.warning(
                    "Failed to remove temporary file after write failure: path=%s error=%s",
                    tmp_path,
                    cleanup_exc,
                )
        raise


def _strip_metadata_and_normalize_mode(img: Image.Image) -> Image.Image:
    """Apply EXIF transpose, normalize pixel mode, and return a metadata-free image."""
    transposed = ImageOps.exif_transpose(img)
    has_alpha = (
        transposed.mode in ("RGBA", "LA")
        or (transposed.mode == "P" and "transparency" in transposed.info)
    )
    target_mode = "RGBA" if has_alpha else "RGB"
    converted = transposed.convert(target_mode)
    # Reconstruct pixel buffer from raw bytes to guarantee 100% EXIF/XMP/ICC stripping.
    return Image.frombytes(converted.mode, converted.size, converted.tobytes())


def _resize_to_max_side(img: Image.Image, max_side_px: int) -> Image.Image:
    """Downscale image preserving aspect ratio so max(width, height) <= max_side_px."""
    width, height = img.size
    longest_side = max(width, height)
    if longest_side <= max_side_px:
        return img
    scale = max_side_px / float(longest_side)
    new_width = max(1, round(width * scale))
    new_height = max(1, round(height * scale))
    return img.resize((new_width, new_height), Image.Resampling.LANCZOS)


def process_image_to_webp(
    src_path: Path,
    media_webp_dir: Path,
    *,
    max_side_px: int = 1024,
    quality: int = 80,
    file_sha256: str | None = None,
    heif_supported: bool | None = None,
) -> ProcessedImage:
    """Normalize a raw garment image to EXIF-stripped WebP and write it atomically.

    Steps:
    1. Validate file extension (fail-closed for .heic when pillow-heif is unavailable).
    2. Compute SHA-256 over the original raw bytes (if not already computed).
    3. Apply EXIF orientation transpose and strip all EXIF/embedded metadata.
    4. Downscale longest side to <= max_side_px (default 1024px).
    5. Encode as WebP (quality=80) and atomically write media_webp/<id>.webp.
    """
    ext = src_path.suffix.lower()
    if ext not in SUPPORTED_IMAGE_EXTENSIONS:
        raise UnsupportedImageFormatError(f"Unsupported image extension: {ext!r}")

    effective_heif = HEIF_SUPPORTED if heif_supported is None else heif_supported
    if ext == ".heic" and not effective_heif:
        raise UnsupportedImageFormatError(
            "HEIC file cannot be decoded because optional dependency "
            "'pillow-heif' is not installed."
        )

    digest = file_sha256 or compute_file_sha256(src_path)
    garment_id = derive_garment_id(digest)

    try:
        with Image.open(src_path) as opened:
            opened.load()
            clean_img = _strip_metadata_and_normalize_mode(opened)
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise ImageProcessingError(f"Failed to decode image {src_path.name}: {exc}") from exc

    resized = _resize_to_max_side(clean_img, max_side_px=max_side_px)
    width, height = resized.size

    buffer = io.BytesIO()
    try:
        resized.save(buffer, format="WEBP", quality=quality, method=4)
    except OSError as exc:
        raise ImageProcessingError(f"Failed to encode WebP for {src_path.name}: {exc}") from exc

    webp_bytes = buffer.getvalue()
    output_path = media_webp_dir / f"{garment_id}.webp"
    atomic_write_bytes(output_path, webp_bytes)

    return ProcessedImage(
        garment_id=garment_id,
        file_sha256=digest,
        output_path=output_path,
        image_rel_path=f"media_webp/{garment_id}.webp",
        webp_bytes=webp_bytes,
        width=width,
        height=height,
    )
