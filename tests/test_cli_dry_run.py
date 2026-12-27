"""Offline tests verifying --dry-run creates zero WebP files and does not touch SQLite."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from PIL import Image

from cli.db import WardrobeDB
from cli.main import main


def _write_test_jpeg(path: Path, color: tuple[int, int, int]) -> None:
    """Create a small deterministic RGB JPEG test image."""
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (320, 240), color=color).save(path, format="JPEG", quality=85)


def test_cli_dry_run_creates_no_webp_and_no_sqlite(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """--dry-run must report new/duplicate files without creating media_webp/ or wardrobe.db."""
    # Even if cloud is configured without a key, --dry-run must never call any real Vision API.
    monkeypatch.setenv("VISION_PROVIDER", "cloud")
    monkeypatch.delenv("CLOUD_VISION_API_KEY", raising=False)

    data_dir = tmp_path / "data"
    inbox_dir = data_dir / "raw_inbox"
    media_dir = data_dir / "media_webp"
    db_path = data_dir / "wardrobe.db"

    first = inbox_dir / "shirt1.jpg"
    dup = inbox_dir / "shirt1_copy.jpg"
    second = inbox_dir / "pants1.jpg"
    _write_test_jpeg(first, (10, 20, 30))
    dup.write_bytes(first.read_bytes())
    _write_test_jpeg(second, (120, 40, 60))
    (inbox_dir / "notes.txt").write_text("not an image", encoding="utf-8")

    exit_code = main(
        [
            "ingest",
            "--dry-run",
            "--data-dir",
            str(data_dir),
            "--inbox-dir",
            str(inbox_dir),
        ]
    )
    assert exit_code == 0

    captured = capsys.readouterr()
    report = json.loads(captured.out)
    assert report["mode"] == "dry_run"
    assert report["scanned_supported"] == 3
    assert report["new_items"] == 2
    assert report["duplicate_items"] == 1
    assert report["unsupported_files"] == 1

    # Strict zero-side-effect guarantees.
    assert not media_dir.exists()
    assert not db_path.exists()


def test_cli_dry_run_does_not_modify_existing_sqlite_or_webp(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """--dry-run with an existing DB must detect DB duplicates without mutating DB or WebP."""
    data_dir = tmp_path / "data"
    inbox_dir = data_dir / "raw_inbox"
    media_dir = data_dir / "media_webp"
    db_path = data_dir / "wardrobe.db"

    img1 = inbox_dir / "item1.jpg"
    _write_test_jpeg(img1, (40, 90, 130))

    # First run a real mock ingest to populate 1 item.
    assert main(["ingest", "--provider", "mock", "--data-dir", str(data_dir)]) == 0
    capsys.readouterr()  # Clear stdout buffer.

    db = WardrobeDB(db_path)
    before_items = db.list_garments()
    assert len(before_items) == 1
    webp_before = sorted(p.name for p in media_dir.glob("*.webp"))
    assert len(webp_before) == 1

    # Add a second new photo into raw_inbox, then run --dry-run.
    img2 = inbox_dir / "item2.jpg"
    _write_test_jpeg(img2, (200, 120, 30))

    assert main(["ingest", "--dry-run", "--data-dir", str(data_dir)]) == 0
    report = json.loads(capsys.readouterr().out)
    assert report["mode"] == "dry_run"
    assert report["scanned_supported"] == 2
    assert report["new_items"] == 1
    assert report["duplicate_items"] == 1

    # Verify neither SQLite rows nor WebP files changed during --dry-run.
    assert db.list_garments() == before_items
    assert sorted(p.name for p in media_dir.glob("*.webp")) == webp_before
