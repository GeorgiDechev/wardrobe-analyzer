"""Offline tests for atomic export checksum, corrupted backup rejection, and Master merge."""

from __future__ import annotations

import json
import zipfile
from pathlib import Path

import pytest

from cli.db import WardrobeDB
from cli.exporter import (
    BundleChecksumError,
    compute_bundle_sha256,
    export_wardrobe_bundle,
    load_target_profile,
    merge_phone_backup,
)
from cli.main import main as cli_main
from cli.schemas import Garment, utc_now_iso

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_TARGET_PROFILE = REPO_ROOT / "config" / "target_profile.json"


def _seed_garment(db: WardrobeDB, media_dir: Path, *, sha_char: str = "c") -> Garment:
    """Insert a garment row and write its matching dummy WebP file."""
    digest = sha_char * 64
    gid = digest[:16]
    now = utc_now_iso()
    garment = Garment(
        id=gid,
        file_sha256=digest,
        image_rel_path=f"media_webp/{gid}.webp",
        category="tshirt",
        season="all_season",
        color_primary="white",
        style="casual",
        status="active",
        review_state="needs_review",
        review_reason="low_confidence",
        ai_confidence=0.61,
        notes="initial desktop note",
        created_at=now,
        updated_at=now,
    )
    db.insert_garment_idempotent(garment)
    media_dir.mkdir(parents=True, exist_ok=True)
    (media_dir / f"{gid}.webp").write_bytes(b"RIFF\x00\x00\x00\x00WEBP")
    return garment


def test_starter_target_profile_has_12_eur_rows() -> None:
    """config/target_profile.json must contain all 12 starter men's capsule EUR rows."""
    profile = load_target_profile(DEFAULT_TARGET_PROFILE)
    assert profile.currency == "EUR"
    assert len(profile.targets) == 12

    price_map = {(row.category, row.season): row.est_unit_price_eur for row in profile.targets}
    expected_prices = {
        ("tshirt", "all_season"): 20.0,
        ("shirt_polo", "all_season"): 45.0,
        ("sweater_hoodie", "winter"): 55.0,
        ("sweater_hoodie", "transitional"): 45.0,
        ("jeans_pants", "all_season"): 70.0,
        ("shorts", "summer"): 35.0,
        ("outerwear", "winter"): 160.0,
        ("outerwear", "transitional"): 100.0,
        ("shoes", "summer"): 90.0,
        ("shoes", "winter"): 130.0,
        ("shoes", "transitional"): 100.0,
        ("activewear", "all_season"): 30.0,
    }
    assert price_map == expected_prices


def test_export_writes_valid_bundle_sha256_and_copies_webp(tmp_path: Path) -> None:
    """Export must produce valid canonical SHA-256 checksum and copy WebP files."""
    db = WardrobeDB(tmp_path / "wardrobe.db")
    db.init_schema()
    media_dir = tmp_path / "media_webp"
    garment = _seed_garment(db, media_dir, sha_char="d")

    out_dir = tmp_path / "exports"
    summary = export_wardrobe_bundle(
        db=db,
        target_profile_path=DEFAULT_TARGET_PROFILE,
        media_webp_dir=media_dir,
        out_dir=out_dir,
    )

    assert summary.item_count == 1
    assert summary.copied_media_count == 1
    assert summary.missing_media_count == 0
    assert summary.bundle_path.is_file()
    assert (summary.media_out_dir / f"{garment.id}.webp").is_file()

    written = json.loads(summary.bundle_path.read_text(encoding="utf-8"))
    recomputed = compute_bundle_sha256(written["target_profile"], written["items"])
    assert written["bundle_sha256"] == summary.bundle_sha256 == recomputed
    assert written["currency"] == "EUR"

    # Verify 1-file ZIP phone pack (ZIP_STORED, deterministic POSIX paths, exact bytes)
    assert summary.pack_zip_path == out_dir / "wardrobe_phone_pack.zip"
    assert summary.pack_zip_path.is_file()
    assert summary.pack_zip_size_bytes == summary.pack_zip_path.stat().st_size
    assert summary.pack_zip_size_bytes > 0

    with zipfile.ZipFile(summary.pack_zip_path, mode="r") as zf:
        assert zf.testzip() is None
        names = zf.namelist()
        assert names == ["wardrobe_bundle.json", f"media_webp/{garment.id}.webp"]
        for info in zf.infolist():
            assert info.compress_type == zipfile.ZIP_STORED
            assert "\\" not in info.filename
        assert zf.read("wardrobe_bundle.json") == summary.bundle_path.read_bytes()
        assert (
            zf.read(f"media_webp/{garment.id}.webp")
            == (media_dir / f"{garment.id}.webp").read_bytes()
        )


def test_cli_export_json_includes_pack_zip_fields(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """`cli.main export` JSON output must include pack_zip_path and pack_zip_size_bytes."""
    data_dir = tmp_path / "data"
    db = WardrobeDB(data_dir / "wardrobe.db")
    db.init_schema()
    media_dir = data_dir / "media_webp"
    g1 = _seed_garment(db, media_dir, sha_char="a")
    g2 = _seed_garment(db, media_dir, sha_char="b")
    out_dir = tmp_path / "exports"

    exit_code = cli_main(
        [
            "export",
            "--data-dir",
            str(data_dir),
            "--out-dir",
            str(out_dir),
            "--target-profile",
            str(DEFAULT_TARGET_PROFILE),
        ]
    )
    assert exit_code == 0

    payload = json.loads(capsys.readouterr().out)
    pack_zip = Path(payload["pack_zip_path"])
    assert pack_zip == out_dir / "wardrobe_phone_pack.zip"
    assert pack_zip.is_file()
    assert payload["pack_zip_size_bytes"] == pack_zip.stat().st_size

    with zipfile.ZipFile(pack_zip, mode="r") as zf:
        expected_media = sorted([f"media_webp/{g1.id}.webp", f"media_webp/{g2.id}.webp"])
        assert zf.namelist() == ["wardrobe_bundle.json", *expected_media]


def test_merge_rejects_corrupted_backup_checksum_fail_closed(tmp_path: Path) -> None:
    """Tampering with backup JSON without recomputing bundle_sha256 must fail closed."""
    db = WardrobeDB(tmp_path / "wardrobe.db")
    db.init_schema()
    media_dir = tmp_path / "media_webp"
    garment = _seed_garment(db, media_dir, sha_char="e")

    out_dir = tmp_path / "exports"
    summary = export_wardrobe_bundle(
        db=db,
        target_profile_path=DEFAULT_TARGET_PROFILE,
        media_webp_dir=media_dir,
        out_dir=out_dir,
    )

    # Tamper with status without updating bundle_sha256.
    corrupted_data = json.loads(summary.bundle_path.read_text(encoding="utf-8"))
    corrupted_data["items"][0]["status"] = "declutter"
    corrupted_path = tmp_path / "corrupted_backup.json"
    corrupted_path.write_text(json.dumps(corrupted_data), encoding="utf-8")

    with pytest.raises(BundleChecksumError):
        merge_phone_backup(db=db, backup_path=corrupted_path)

    # Local SQLite row must remain completely unchanged.
    stored = db.get_by_id(garment.id)
    assert stored is not None
    assert stored.status == "active"


def test_merge_phone_master_overwrites_existing_and_inserts_new_items(tmp_path: Path) -> None:
    """Phone Master backup must overwrite existing garment fields and insert new phone items."""
    db = WardrobeDB(tmp_path / "wardrobe.db")
    db.init_schema()
    media_dir = tmp_path / "media_webp"
    existing = _seed_garment(db, media_dir, sha_char="f")

    out_dir = tmp_path / "exports"
    summary = export_wardrobe_bundle(
        db=db,
        target_profile_path=DEFAULT_TARGET_PROFILE,
        media_webp_dir=media_dir,
        out_dir=out_dir,
    )

    backup_data = json.loads(summary.bundle_path.read_text(encoding="utf-8"))
    # Master phone edits on existing item (including v2 CPW/rotation fields).
    edited = backup_data["items"][0]
    edited["status"] = "repair"
    edited["category"] = "shirt_polo"
    edited["season"] = "summer"
    edited["color_primary"] = "sky_blue"
    edited["style"] = "smart_casual"
    edited["notes"] = "missing top button"
    edited["review_state"] = "ok"
    edited["review_reason"] = None
    edited["purchase_price_eur"] = 49.5
    edited["purchase_date"] = "2026-04-12"
    edited["wear_count"] = 7
    edited["last_worn_at"] = "2026-12-20T09:30:00Z"
    edited["updated_at"] = "2026-12-27T12:00:00Z"

    # Brand new garment added directly on the phone.
    phone_sha = "9" * 64
    phone_id = phone_sha[:16]
    backup_data["items"].append(
        {
            "id": phone_id,
            "file_sha256": phone_sha,
            "image_rel_path": f"media_webp/{phone_id}.webp",
            "category": "shoes",
            "season": "winter",
            "color_primary": "brown",
            "style": "smart_casual",
            "status": "active",
            "review_state": "ok",
            "review_reason": None,
            "ai_confidence": 0.95,
            "notes": "added on phone PWA",
            "purchase_price_eur": 135.0,
            "purchase_date": "2026-11-01",
            "wear_count": 4,
            "last_worn_at": "2026-12-25T10:00:00Z",
            "created_at": "2026-11-01T10:00:00Z",
            "updated_at": "2026-12-25T10:00:00Z",
        }
    )

    backup_data["bundle_sha256"] = compute_bundle_sha256(
        backup_data["target_profile"],
        backup_data["items"],
    )
    valid_backup = tmp_path / "phone_master_backup.json"
    valid_backup.write_text(json.dumps(backup_data, sort_keys=True, indent=2), encoding="utf-8")

    merge_summary = merge_phone_backup(db=db, backup_path=valid_backup)
    assert merge_summary.updated_count == 1
    assert merge_summary.inserted_count == 1
    assert merge_summary.total_count == 2

    updated_existing = db.get_by_id(existing.id)
    assert updated_existing is not None
    assert updated_existing.status == "repair"
    assert updated_existing.category == "shirt_polo"
    assert updated_existing.season == "summer"
    assert updated_existing.color_primary == "sky_blue"
    assert updated_existing.style == "smart_casual"
    assert updated_existing.notes == "missing top button"
    assert updated_existing.review_state == "ok"
    assert updated_existing.purchase_price_eur == pytest.approx(49.5)
    assert updated_existing.purchase_date == "2026-04-12"
    assert updated_existing.wear_count == 7
    assert updated_existing.last_worn_at == "2026-12-20T09:30:00Z"

    inserted_phone = db.get_by_id(phone_id)
    assert inserted_phone is not None
    assert inserted_phone.category == "shoes"
    assert inserted_phone.purchase_price_eur == pytest.approx(135.0)
    assert inserted_phone.notes == "added on phone PWA"
