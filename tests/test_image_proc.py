"""Offline tests for SHA-256 stability, EXIF stripping, WebP resizing, and HEIC fail-closed."""

from __future__ import annotations

from pathlib import Path

import pytest
from PIL import Image

from cli.image_proc import (
    UnsupportedImageFormatError,
    compute_file_sha256,
    derive_garment_id,
    process_image_to_webp,
)


def _create_jpeg_with_exif(dest: Path, *, width: int, height: int, orientation: int = 6) -> None:
    """Create a synthetic JPEG image containing EXIF orientation and camera metadata."""
    img = Image.new("RGB", (width, height), color=(30, 80, 140))
    exif = Image.Exif()
    exif[271] = "TestCameraMake"  # Make
    exif[272] = "TestCameraModel"  # Model
    exif[274] = orientation  # Orientation (6 = rotate 270 CW / swap width & height)
    img.save(dest, format="JPEG", quality=92, exif=exif.tobytes())


def test_sha256_stability_and_id_derivation(tmp_path: Path) -> None:
    """Identical file contents must yield identical SHA-256 hashes and 16-char garment ids."""
    img_a = tmp_path / "photo_a.jpg"
    img_b = tmp_path / "photo_b.jpg"
    _create_jpeg_with_exif(img_a, width=400, height=300, orientation=1)
    img_b.write_bytes(img_a.read_bytes())

    hash_a1 = compute_file_sha256(img_a)
    hash_a2 = compute_file_sha256(img_a)
    hash_b = compute_file_sha256(img_b)

    assert len(hash_a1) == 64
    assert hash_a1 == hash_a2 == hash_b
    assert derive_garment_id(hash_a1) == hash_a1[:16]
    assert len(derive_garment_id(hash_a1)) == 16


def test_exif_strip_and_orientation_transpose(tmp_path: Path) -> None:
    """WebP output must apply EXIF orientation and strip 100% of EXIF metadata."""
    src = tmp_path / "rotated.jpg"
    # Stored as 800x400 with Orientation=6 -> transposed image becomes 400x800.
    _create_jpeg_with_exif(src, width=800, height=400, orientation=6)

    media_dir = tmp_path / "media_webp"
    processed = process_image_to_webp(src, media_dir, max_side_px=1024, quality=80)

    assert processed.output_path.is_file()
    assert processed.width == 400
    assert processed.height == 800

    with Image.open(processed.output_path) as out_img:
        assert out_img.format == "WEBP"
        assert out_img.size == (400, 800)
        assert len(out_img.getexif()) == 0
        assert "exif" not in out_img.info


def test_webp_resize_caps_longest_side_to_1024(tmp_path: Path) -> None:
    """Images larger than 1024px must be downscaled cleanly while smaller images stay untouched."""
    large_src = tmp_path / "large.png"
    Image.new("RGB", (2400, 1200), color=(200, 50, 50)).save(large_src, format="PNG")

    small_src = tmp_path / "small.png"
    Image.new("RGB", (600, 400), color=(50, 200, 50)).save(small_src, format="PNG")

    media_dir = tmp_path / "media_webp"
    large_out = process_image_to_webp(large_src, media_dir, max_side_px=1024, quality=80)
    small_out = process_image_to_webp(small_src, media_dir, max_side_px=1024, quality=80)

    assert max(large_out.width, large_out.height) == 1024
    assert large_out.width == 1024
    assert large_out.height == 512

    assert small_out.width == 600
    assert small_out.height == 400


def test_heic_fails_closed_when_pillow_heif_absent(tmp_path: Path) -> None:
    """HEIC files must fail closed with UnsupportedImageFormatError if pillow-heif is missing."""
    heic_path = tmp_path / "iphone_photo.heic"
    heic_path.write_bytes(b"not-a-real-heic-stream")

    with pytest.raises(UnsupportedImageFormatError):
        process_image_to_webp(
            heic_path,
            tmp_path / "media_webp",
            heif_supported=False,
        )
