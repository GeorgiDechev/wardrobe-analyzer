"""Offline tests for SQLite WAL mode, CHECK constraints, and SHA-256 idempotency."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from cli.db import WardrobeDB
from cli.schemas import Garment, utc_now_iso


def _make_garment(
    *,
    sha_char: str = "a",
    category: str = "tshirt",
    status: str = "active",
) -> Garment:
    """Create a valid Garment test fixture with deterministic id and sha256."""
    digest = sha_char * 64
    now = utc_now_iso()
    return Garment(
        id=digest[:16],
        file_sha256=digest,
        image_rel_path=f"media_webp/{digest[:16]}.webp",
        category=category,  # type: ignore[arg-type]
        season="all_season",
        color_primary="navy",
        style="casual",
        status=status,  # type: ignore[arg-type]
        review_state="ok",
        review_reason=None,
        ai_confidence=0.92,
        notes="",
        purchase_price_eur=25.0,
        purchase_date="2026-05-01",
        wear_count=3,
        last_worn_at=now,
        created_at=now,
        updated_at=now,
    )


def test_wal_mode_enabled(tmp_path: Path) -> None:
    """Database connections must enable WAL journal mode."""
    db = WardrobeDB(tmp_path / "wardrobe.db")
    db.init_schema()
    assert db.get_journal_mode() == "wal"


def test_check_constraints_reject_invalid_category_and_status(tmp_path: Path) -> None:
    """SQLite CHECK constraints must reject invalid category and status values directly."""
    db = WardrobeDB(tmp_path / "wardrobe.db")
    db.init_schema()
    now = utc_now_iso()

    with pytest.raises(sqlite3.IntegrityError), db.transaction() as conn:
        conn.execute(
            """
            INSERT INTO garments (
                id, file_sha256, image_rel_path, category, season,
                color_primary, style, status, review_state, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "1111111111111111",
                "1" * 64,
                "media_webp/1111111111111111.webp",
                "invalid_category",
                "summer",
                "black",
                "casual",
                "active",
                "ok",
                now,
                now,
            ),
        )

    with pytest.raises(sqlite3.IntegrityError), db.transaction() as conn:
        conn.execute(
            """
            INSERT INTO garments (
                id, file_sha256, image_rel_path, category, season,
                color_primary, style, status, review_state, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "2222222222222222",
                "2" * 64,
                "media_webp/2222222222222222.webp",
                "tshirt",
                "summer",
                "black",
                "casual",
                "burned_status",
                "ok",
                now,
                now,
            ),
        )


def test_insert_idempotent_by_file_sha256(tmp_path: Path) -> None:
    """Inserting the same file_sha256 twice must be idempotent without creating duplicates."""
    db = WardrobeDB(tmp_path / "wardrobe.db")
    db.init_schema()

    garment = _make_garment(sha_char="b")
    assert db.insert_garment_idempotent(garment) is True
    assert db.insert_garment_idempotent(garment) is False

    rows = db.list_garments()
    assert len(rows) == 1
    assert rows[0].file_sha256 == garment.file_sha256
    assert rows[0].purchase_price_eur == 25.0
    assert rows[0].wear_count == 3
