"""Offline tests for the read-only `python -m cli.main stats` subcommand."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from cli.db import WardrobeDB
from cli.main import main
from cli.schemas import Garment


def _make_garment(
    *,
    garment_id: str,
    sha_char: str,
    category: str = "tshirt",
    status: str = "active",
    review_state: str = "ok",
    review_reason: str | None = None,
    purchase_price_eur: float | None = None,
    purchase_date: str | None = None,
    wear_count: int = 0,
    last_worn_at: str | None = None,
) -> Garment:
    """Build a valid canonical Garment record for stats testing."""
    return Garment(
        id=garment_id,
        file_sha256=sha_char * 64,
        image_rel_path=f"media_webp/{garment_id}.webp",
        category=category,  # type: ignore[arg-type]
        season="all_season",
        color_primary="navy",
        style="casual",
        status=status,  # type: ignore[arg-type]
        review_state=review_state,  # type: ignore[arg-type]
        review_reason=review_reason,
        ai_confidence=0.88 if review_state == "ok" else 0.45,
        notes="",
        purchase_price_eur=purchase_price_eur,
        purchase_date=purchase_date,
        wear_count=wear_count,
        last_worn_at=last_worn_at,
        created_at="2026-12-27T10:00:00Z",
        updated_at="2026-12-27T10:00:00Z",
    )


def test_cli_stats_missing_db_is_fail_closed_and_creates_nothing(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """`cli.main stats` must report db_exists=False without creating wardrobe.db or data_dir."""
    data_dir = tmp_path / "missing_data"
    db_path = data_dir / "wardrobe.db"

    exit_code = main(["stats", "--data-dir", str(data_dir)])
    assert exit_code == 0

    payload = json.loads(capsys.readouterr().out)
    assert payload == {
        "by_category": {},
        "by_review_state": {
            "needs_review": 0,
            "ok": 0,
        },
        "by_status": {
            "active": 0,
            "archive": 0,
            "declutter": 0,
            "repair": 0,
        },
        "db_exists": False,
        "economics": {
            "priced_active_count": 0,
            "total_active_capital_eur": 0.0,
            "total_wears_active": 0,
            "unworn_active_count": 0,
        },
        "review_reasons": {},
        "total_garments": 0,
    }
    assert not db_path.exists()
    assert not data_dir.exists()


def test_cli_stats_populated_db_returns_exact_breakdowns(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """`cli.main stats` must report exact counts by status, review_state, category, and reasons."""
    data_dir = tmp_path / "populated_data"
    db_path = data_dir / "wardrobe.db"
    db = WardrobeDB(db_path)
    db.init_schema()

    items = [
        _make_garment(
            garment_id="grm_000000000001",
            sha_char="1",
            category="tshirt",
            status="active",
            review_state="ok",
            purchase_price_eur=24.95,
            purchase_date="2026-04-01",
            wear_count=5,
            last_worn_at="2026-12-20T09:00:00Z",
        ),
        _make_garment(
            garment_id="grm_000000000002",
            sha_char="2",
            category="tshirt",
            status="active",
            review_state="needs_review",
            review_reason="low_confidence",
            purchase_price_eur=35.10,
            wear_count=0,
        ),
        _make_garment(
            garment_id="grm_000000000003",
            sha_char="3",
            category="jeans_pants",
            status="declutter",
            review_state="ok",
            purchase_price_eur=99.00,
            wear_count=12,
        ),
        _make_garment(
            garment_id="grm_000000000004",
            sha_char="4",
            category="shoes",
            status="repair",
            review_state="needs_review",
            review_reason="low_confidence",
            purchase_price_eur=140.00,
            wear_count=7,
        ),
        _make_garment(
            garment_id="grm_000000000005",
            sha_char="5",
            category="other",
            status="archive",
            review_state="needs_review",
            review_reason="invalid_json",
            purchase_price_eur=50.00,
            wear_count=3,
        ),
        _make_garment(
            garment_id="grm_000000000006",
            sha_char="6",
            category="other",
            status="active",
            review_state="needs_review",
            review_reason=None,
            purchase_price_eur=None,
            wear_count=2,
            last_worn_at="2026-12-26T12:00:00Z",
        ),
    ]
    for item in items:
        assert db.insert_garment_idempotent(item) is True

    exit_code = main(["stats", "--data-dir", str(data_dir)])
    assert exit_code == 0

    payload = json.loads(capsys.readouterr().out)
    assert payload == {
        "by_category": {
            "jeans_pants": 1,
            "other": 2,
            "shoes": 1,
            "tshirt": 2,
        },
        "by_review_state": {
            "needs_review": 4,
            "ok": 2,
        },
        "by_status": {
            "active": 3,
            "archive": 1,
            "declutter": 1,
            "repair": 1,
        },
        "db_exists": True,
        "economics": {
            "priced_active_count": 2,
            "total_active_capital_eur": 60.05,
            "total_wears_active": 7,
            "unworn_active_count": 1,
        },
        "review_reasons": {
            "invalid_json": 1,
            "low_confidence": 2,
            "unknown": 1,
        },
        "total_garments": 6,
    }
