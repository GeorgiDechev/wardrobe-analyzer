"""Offline tests for optional local background removal (zero internet, zero rembg required)."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest
from PIL import Image, ImageDraw

from cli.bg_remove import (
    BgRemoveUnavailableError,
    has_transparent_background,
    process_media_file_remove_bg,
    remove_background_pil,
)
from cli.db import WardrobeDB
from cli.exporter import export_wardrobe_bundle
from cli.main import main as cli_main
from cli.schemas import Garment, utc_now_iso

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_TARGET_PROFILE = REPO_ROOT / "config" / "target_profile.json"


def _make_opaque_webp(path: Path, size: tuple[int, int] = (200, 240)) -> bytes:
    """Create a deterministic opaque RGB WebP image on disk and return its bytes."""
    path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGB", size, color=(215, 220, 225))
    draw = ImageDraw.Draw(img)
    draw.rectangle([50, 40, 150, 200], fill=(30, 60, 110))
    img.save(path, format="WEBP", quality=85)
    return path.read_bytes()


def _make_cutout_pil(size: tuple[int, int] = (200, 240)) -> Image.Image:
    """Return a clean RGBA garment image with transparent outer background."""
    img = Image.new("RGBA", size, color=(0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.rectangle([50, 40, 150, 200], fill=(30, 60, 110, 255))
    return img


def _seed_phone_garment(db: WardrobeDB, media_dir: Path, sha_char: str = "e") -> Garment:
    """Insert a phone-captured garment with WebP media and NO corresponding raw_inbox file."""
    digest = sha_char * 64
    gid = digest[:16]
    now = utc_now_iso()
    garment = Garment(
        id=gid,
        file_sha256=digest,
        image_rel_path=f"media_webp/{gid}.webp",
        category="outerwear",
        season="transitional",
        color_primary="navy",
        style="casual",
        status="active",
        review_state="ok",
        review_reason=None,
        ai_confidence=None,
        notes="phone photo without raw_inbox",
        created_at=now,
        updated_at=now,
    )
    db.insert_garment_idempotent(garment)
    _make_opaque_webp(media_dir / f"{gid}.webp")
    return garment


def test_has_transparent_background_distinguishes_opaque_vs_cutout(tmp_path: Path) -> None:
    """Opaque RGB and opaque RGBA images return False; cutout RGBA returns True."""
    rgb_path = tmp_path / "opaque_rgb.webp"
    _make_opaque_webp(rgb_path)
    assert has_transparent_background(rgb_path) is False

    opaque_rgba = Image.new("RGBA", (100, 100), color=(40, 80, 120, 255))
    opaque_rgba_path = tmp_path / "opaque_rgba.webp"
    opaque_rgba.save(opaque_rgba_path, format="WEBP", quality=85)
    assert has_transparent_background(opaque_rgba_path) is False
    assert has_transparent_background(opaque_rgba) is False

    cutout_rgba = _make_cutout_pil()
    cutout_path = tmp_path / "cutout.webp"
    cutout_rgba.save(cutout_path, format="WEBP", quality=85)
    assert has_transparent_background(cutout_path) is True
    assert has_transparent_background(cutout_rgba) is True


def test_process_media_file_cuts_out_backs_up_and_is_idempotent(tmp_path: Path) -> None:
    """First run cuts out + saves original once; second run skips idempotently."""
    media_dir = tmp_path / "media_webp"
    originals_dir = tmp_path / "media_originals"
    media_path = media_dir / "abcdef0123456789.webp"
    original_bytes = _make_opaque_webp(media_path, size=(1200, 1400))

    call_count = 0

    def _mock_remover(img: Image.Image) -> Image.Image:
        nonlocal call_count
        call_count += 1
        out = Image.new("RGBA", img.size, color=(0, 0, 0, 0))
        draw = ImageDraw.Draw(out)
        draw.rectangle([200, 150, 1000, 1250], fill=(20, 50, 95, 255))
        return out

    # 1) First pass removes background, crops + 6% pads, normalizes <= 1024px, keeps backup
    status1 = process_media_file_remove_bg(
        media_path,
        originals_dir,
        force=False,
        remover_fn=_mock_remover,
    )
    assert status1 == "processed"
    assert call_count == 1
    assert (originals_dir / media_path.name).is_file()
    assert (originals_dir / media_path.name).read_bytes() == original_bytes
    assert media_path.is_file()
    assert has_transparent_background(media_path) is True

    with Image.open(media_path) as result_img:
        assert max(result_img.size) <= 1024
        assert result_img.mode in ("RGBA", "LA")

    cutout_bytes = media_path.read_bytes()

    # 2) Second pass is idempotent and does not invoke remover or alter bytes
    status2 = process_media_file_remove_bg(
        media_path,
        originals_dir,
        force=False,
        remover_fn=_mock_remover,
    )
    assert status2 == "already_transparent"
    assert call_count == 1
    assert media_path.read_bytes() == cutout_bytes


def test_process_media_file_fail_closed_on_empty_and_uncut_output(tmp_path: Path) -> None:
    """Empty (<2% opaque) and uncut (>98% opaque) results return skipped_low_quality."""
    media_dir = tmp_path / "media_webp"
    originals_dir = tmp_path / "media_originals"
    media_path = media_dir / "1111222233334444.webp"
    original_bytes = _make_opaque_webp(media_path)

    empty_status = process_media_file_remove_bg(
        media_path,
        originals_dir,
        remover_fn=lambda img: Image.new("RGBA", img.size, (0, 0, 0, 0)),
    )
    assert empty_status == "skipped_low_quality"
    assert media_path.read_bytes() == original_bytes
    assert not (originals_dir / media_path.name).exists()

    uncut_status = process_media_file_remove_bg(
        media_path,
        originals_dir,
        remover_fn=lambda img: Image.new("RGBA", img.size, (50, 60, 70, 255)),
    )
    assert uncut_status == "skipped_low_quality"
    assert media_path.read_bytes() == original_bytes
    assert not (originals_dir / media_path.name).exists()


def test_phone_photo_without_raw_inbox_preserves_bundle_sha256_parity(tmp_path: Path) -> None:
    """Removing bg on a phone WebP (no raw_inbox) keeps DB metadata & bundle_sha256 unchanged."""
    data_dir = tmp_path / "data"
    media_dir = data_dir / "media_webp"
    originals_dir = data_dir / "media_originals"
    exports_before = tmp_path / "exports_before"
    exports_after = tmp_path / "exports_after"

    db = WardrobeDB(data_dir / "wardrobe.db")
    db.init_schema()
    garment = _seed_phone_garment(db, media_dir, sha_char="f")
    assert not (data_dir / "raw_inbox").exists()

    before_summary = export_wardrobe_bundle(
        db=db,
        target_profile_path=DEFAULT_TARGET_PROFILE,
        media_webp_dir=media_dir,
        out_dir=exports_before,
    )

    status = process_media_file_remove_bg(
        media_dir / f"{garment.id}.webp",
        originals_dir,
        remover_fn=lambda img: _make_cutout_pil(img.size),
    )
    assert status == "processed"

    after_garment = db.get_by_id(garment.id)
    assert after_garment is not None
    assert after_garment.id == garment.id
    assert after_garment.file_sha256 == garment.file_sha256
    assert after_garment.image_rel_path == garment.image_rel_path

    after_summary = export_wardrobe_bundle(
        db=db,
        target_profile_path=DEFAULT_TARGET_PROFILE,
        media_webp_dir=media_dir,
        out_dir=exports_after,
    )
    assert after_summary.bundle_sha256 == before_summary.bundle_sha256


def test_missing_rembg_raises_clear_error_and_cli_exits_1(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """When optional rembg is absent, helper raises BgRemoveUnavailableError and CLI exits 1."""
    monkeypatch.setitem(sys.modules, "rembg", None)

    sample = Image.new("RGB", (64, 64), (10, 20, 30))
    with pytest.raises(BgRemoveUnavailableError, match="pip install rembg onnxruntime"):
        remove_background_pil(sample)

    data_dir = tmp_path / "data"
    db = WardrobeDB(data_dir / "wardrobe.db")
    db.init_schema()
    _seed_phone_garment(db, data_dir / "media_webp", sha_char="9")

    capsys.readouterr()
    exit_code = cli_main(["remove-bg", "--data-dir", str(data_dir)])
    assert exit_code == 1
    captured = capsys.readouterr()
    assert "pip install rembg onnxruntime" in captured.err


def test_cli_remove_bg_json_report_with_mocked_remover(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """CLI remove-bg emits structured JSON counters covering processed, skipped, and missing."""
    data_dir = tmp_path / "data"
    media_dir = data_dir / "media_webp"
    db = WardrobeDB(data_dir / "wardrobe.db")
    db.init_schema()

    g_proc = _seed_phone_garment(db, media_dir, sha_char="1")
    g_already = _seed_phone_garment(db, media_dir, sha_char="2")
    _make_cutout_pil().save(media_dir / f"{g_already.id}.webp", format="WEBP", quality=85)

    g_missing = Garment(
        id="3" * 16,
        file_sha256="3" * 64,
        image_rel_path=f"media_webp/{'3' * 16}.webp",
        category="tshirt",
        season="all_season",
        color_primary="white",
        style="casual",
        status="active",
        review_state="ok",
        review_reason=None,
        ai_confidence=None,
        notes="",
        created_at=utc_now_iso(),
        updated_at=utc_now_iso(),
    )
    db.insert_garment_idempotent(g_missing)

    class _FakeRembgModule:
        @staticmethod
        def new_session(model: str) -> str:
            return model

        @staticmethod
        def remove(img: Image.Image, session: str) -> Image.Image:
            assert session
            return _make_cutout_pil(img.size)

    monkeypatch.setitem(sys.modules, "rembg", _FakeRembgModule())

    exit_code = cli_main(["remove-bg", "--data-dir", str(data_dir)])
    assert exit_code == 0

    payload = json.loads(capsys.readouterr().out)
    assert payload["processed"] == 1
    assert payload["already_transparent"] == 1
    assert payload["skipped_low_quality"] == 0
    assert payload["missing_media"] == 1
    assert payload["failed"] == 0
    assert payload["originals_dir"].endswith("media_originals")
    assert (data_dir / "media_originals" / f"{g_proc.id}.webp").is_file()
