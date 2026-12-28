"""SQLite WAL persistence layer with strict CHECK constraints and atomic transactions."""

from __future__ import annotations

import json
import math
import sqlite3
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from cli.schemas import (
    VALID_REVIEW_STATES,
    VALID_STATUSES,
    Garment,
    ReviewState,
    utc_now_iso,
)

GARMENTS_SCHEMA_STATEMENTS: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS garments (
        id TEXT PRIMARY KEY,
        file_sha256 TEXT NOT NULL UNIQUE,
        image_rel_path TEXT NOT NULL,
        category TEXT NOT NULL CHECK (
            category IN (
                'tshirt',
                'shirt_polo',
                'sweater_hoodie',
                'jeans_pants',
                'shorts',
                'outerwear',
                'shoes',
                'activewear',
                'other'
            )
        ),
        season TEXT NOT NULL CHECK (
            season IN ('summer', 'winter', 'transitional', 'all_season')
        ),
        color_primary TEXT NOT NULL,
        style TEXT NOT NULL CHECK (
            style IN ('casual', 'smart_casual', 'sport', 'home')
        ),
        status TEXT NOT NULL DEFAULT 'active' CHECK (
            status IN ('active', 'declutter', 'repair', 'archive')
        ),
        review_state TEXT NOT NULL DEFAULT 'ok' CHECK (
            review_state IN ('ok', 'needs_review')
        ),
        review_reason TEXT,
        ai_confidence REAL,
        notes TEXT NOT NULL DEFAULT '',
        purchase_price_eur REAL,
        purchase_date TEXT,
        wear_count INTEGER NOT NULL DEFAULT 0,
        last_worn_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_garments_review_state ON garments(review_state)",
    "CREATE INDEX IF NOT EXISTS idx_garments_status ON garments(status)",
    """
    CREATE TABLE IF NOT EXISTS app_meta (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )
    """,
)

GARMENT_COLUMNS: tuple[str, ...] = (
    "id",
    "file_sha256",
    "image_rel_path",
    "category",
    "season",
    "color_primary",
    "style",
    "status",
    "review_state",
    "review_reason",
    "ai_confidence",
    "notes",
    "purchase_price_eur",
    "purchase_date",
    "wear_count",
    "last_worn_at",
    "created_at",
    "updated_at",
)


@dataclass(frozen=True, slots=True)
class MergeCounts:
    """Summary counters returned by a deterministic Master backup merge."""

    updated: int
    inserted: int

    @property
    def total(self) -> int:
        """Total number of garments processed during the merge."""
        return self.updated + self.inserted


class WardrobeDB:
    """SQLite WAL repository for wardrobe garments with atomic transactions."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = Path(db_path)

    def _connect(self) -> sqlite3.Connection:
        """Open a SQLite connection configured with WAL, foreign keys, and busy timeout."""
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(self.db_path), timeout=5.0, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        conn.execute("PRAGMA busy_timeout=5000;")
        return conn

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        """Run a block inside an explicit atomic SQLite transaction (BEGIN IMMEDIATE)."""
        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE;")
            yield conn
            conn.execute("COMMIT;")
        except BaseException:
            if conn.in_transaction:
                conn.execute("ROLLBACK;")
            raise
        finally:
            conn.close()

    def init_schema(self) -> None:
        """Create database tables and indexes atomically and idempotently."""
        with self.transaction() as conn:
            for statement in GARMENTS_SCHEMA_STATEMENTS:
                conn.execute(statement)

    def init_db(self) -> None:
        """Alias for init_schema() to keep DB initialization entrypoints consistent."""
        self.init_schema()

    @staticmethod
    def _upsert_app_meta_in_conn(
        conn: sqlite3.Connection,
        key: str,
        value_dict: dict[str, Any],
        updated_at: str,
    ) -> None:
        """Upsert a JSON object into app_meta within an active SQLite transaction."""
        cleaned_key = key.strip()
        if not cleaned_key:
            raise ValueError("app_meta key must not be empty")
        if not isinstance(value_dict, dict):
            raise ValueError(f"app_meta value must be a dict, got {type(value_dict).__name__}")
        payload = json.dumps(
            value_dict,
            sort_keys=True,
            ensure_ascii=False,
            allow_nan=False,
        )
        conn.execute(
            """
            INSERT INTO app_meta (key, value_json, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET
                value_json = excluded.value_json,
                updated_at = excluded.updated_at
            """,
            (cleaned_key, payload, updated_at),
        )

    def get_app_meta(self, key: str) -> dict[str, Any] | None:
        """Return a parsed JSON object stored in app_meta, or None when absent."""
        if not self.db_path.is_file():
            return None
        conn = self._connect()
        try:
            table_exists = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='app_meta'"
            ).fetchone()
            if table_exists is None:
                return None
            row = conn.execute(
                "SELECT value_json FROM app_meta WHERE key = ?",
                (key,),
            ).fetchone()
            if row is None:
                return None
            parsed = json.loads(str(row["value_json"]))
            if not isinstance(parsed, dict):
                raise ValueError(
                    f"app_meta[{key!r}] must decode to a JSON object, got {type(parsed).__name__}"
                )
            return parsed
        finally:
            conn.close()

    def set_app_meta(
        self,
        key: str,
        value_dict: dict[str, Any],
        updated_at: str | None = None,
    ) -> None:
        """Atomically persist a JSON object under key in app_meta."""
        ts = updated_at if updated_at is not None else utc_now_iso()
        with self.transaction() as conn:
            self._upsert_app_meta_in_conn(conn, key, value_dict, ts)

    def get_journal_mode(self) -> str:
        """Return the active SQLite journal_mode pragma value."""
        conn = self._connect()
        try:
            row = conn.execute("PRAGMA journal_mode;").fetchone()
            return str(row[0]).lower() if row else ""
        finally:
            conn.close()

    @staticmethod
    def _row_to_garment(row: sqlite3.Row) -> Garment:
        """Convert a SQLite row mapping into a validated Garment model."""
        return Garment(**dict(row))

    @staticmethod
    def _garment_to_params(garment: Garment) -> dict[str, object]:
        """Convert a Garment model into SQLite named parameter dictionary."""
        return garment.model_dump(mode="python")

    def get_by_id(self, garment_id: str) -> Garment | None:
        """Fetch a single garment by its primary key id."""
        conn = self._connect()
        try:
            row = conn.execute(
                f"SELECT {', '.join(GARMENT_COLUMNS)} FROM garments WHERE id = ?",
                (garment_id,),
            ).fetchone()
            return self._row_to_garment(row) if row is not None else None
        finally:
            conn.close()

    def get_by_sha256(self, file_sha256: str) -> Garment | None:
        """Fetch a single garment by its original file SHA-256 digest."""
        conn = self._connect()
        try:
            row = conn.execute(
                f"SELECT {', '.join(GARMENT_COLUMNS)} FROM garments WHERE file_sha256 = ?",
                (file_sha256,),
            ).fetchone()
            return self._row_to_garment(row) if row is not None else None
        finally:
            conn.close()

    def get_all_sha256s(self) -> set[str]:
        """Return the set of all stored file_sha256 hashes (for deduplication)."""
        if not self.db_path.exists():
            return set()
        conn = self._connect()
        try:
            table_exists = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='garments'"
            ).fetchone()
            if table_exists is None:
                return set()
            rows = conn.execute("SELECT file_sha256 FROM garments").fetchall()
            return {str(row["file_sha256"]) for row in rows}
        finally:
            conn.close()

    def list_garments(self, *, review_state: ReviewState | None = None) -> list[Garment]:
        """Return garments ordered deterministically by id, optionally filtered by review_state."""
        conn = self._connect()
        try:
            cols = ", ".join(GARMENT_COLUMNS)
            if review_state is not None:
                rows = conn.execute(
                    f"SELECT {cols} FROM garments WHERE review_state = ? ORDER BY id ASC",
                    (review_state,),
                ).fetchall()
            else:
                rows = conn.execute(f"SELECT {cols} FROM garments ORDER BY id ASC").fetchall()
            return [self._row_to_garment(row) for row in rows]
        finally:
            conn.close()

    def insert_garment_idempotent(self, garment: Garment) -> bool:
        """Insert a garment idempotently by file_sha256.

        Uses ON CONFLICT(file_sha256) DO NOTHING so duplicate hashes are ignored
        while CHECK constraint violations still fail closed with IntegrityError.

        Returns True if a new row was inserted, False if the file_sha256 already existed.
        """
        cols = ", ".join(GARMENT_COLUMNS)
        placeholders = ", ".join(f":{col}" for col in GARMENT_COLUMNS)
        sql = (
            f"INSERT INTO garments ({cols}) VALUES ({placeholders}) "
            "ON CONFLICT(file_sha256) DO NOTHING"
        )
        with self.transaction() as conn:
            cursor = conn.execute(sql, self._garment_to_params(garment))
            return cursor.rowcount == 1

    def update_vision_classification(
        self,
        *,
        garment_id: str,
        category: str,
        season: str,
        color_primary: str,
        style: str,
        review_state: str,
        review_reason: str | None,
        ai_confidence: float | None,
        notes: str,
        image_rel_path: str | None = None,
    ) -> bool:
        """Update AI-derived fields for an existing garment (used by --retry-needs-review)."""
        now = utc_now_iso()
        with self.transaction() as conn:
            if image_rel_path is not None:
                cursor = conn.execute(
                    """
                    UPDATE garments
                    SET category = ?,
                        season = ?,
                        color_primary = ?,
                        style = ?,
                        review_state = ?,
                        review_reason = ?,
                        ai_confidence = ?,
                        notes = ?,
                        image_rel_path = ?,
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        category,
                        season,
                        color_primary,
                        style,
                        review_state,
                        review_reason,
                        ai_confidence,
                        notes,
                        image_rel_path,
                        now,
                        garment_id,
                    ),
                )
            else:
                cursor = conn.execute(
                    """
                    UPDATE garments
                    SET category = ?,
                        season = ?,
                        color_primary = ?,
                        style = ?,
                        review_state = ?,
                        review_reason = ?,
                        ai_confidence = ?,
                        notes = ?,
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        category,
                        season,
                        color_primary,
                        style,
                        review_state,
                        review_reason,
                        ai_confidence,
                        notes,
                        now,
                        garment_id,
                    ),
                )
            return cursor.rowcount == 1

    def upsert_from_master_backup(
        self,
        garments: Sequence[Garment],
        *,
        client_state: dict[str, Any] | None = None,
        client_state_updated_at: str | None = None,
    ) -> MergeCounts:
        """Deterministically merge a phone Master backup into SQLite in one atomic transaction.

        For existing garments (matched by id or file_sha256), the phone backup is
        treated as the sole Master and overwrites status, category, season,
        color_primary, style, notes, review_state, review_reason, ai_confidence,
        and all v2 Cost-Per-Wear & Rotation fields. New garments created on the
        phone are inserted verbatim. When client_state is provided, it is persisted
        atomically under app_meta["client_state"] inside the same transaction.
        """
        updated = 0
        inserted = 0
        cols = ", ".join(GARMENT_COLUMNS)
        placeholders = ", ".join(f":{col}" for col in GARMENT_COLUMNS)
        insert_sql = f"INSERT INTO garments ({cols}) VALUES ({placeholders})"

        with self.transaction() as conn:
            for item in garments:
                existing = conn.execute(
                    "SELECT id FROM garments WHERE id = ? OR file_sha256 = ?",
                    (item.id, item.file_sha256),
                ).fetchone()

                if existing is not None:
                    target_id = str(existing["id"])
                    conn.execute(
                        """
                        UPDATE garments
                        SET image_rel_path = :image_rel_path,
                            category = :category,
                            season = :season,
                            color_primary = :color_primary,
                            style = :style,
                            status = :status,
                            review_state = :review_state,
                            review_reason = :review_reason,
                            ai_confidence = :ai_confidence,
                            notes = :notes,
                            purchase_price_eur = :purchase_price_eur,
                            purchase_date = :purchase_date,
                            wear_count = :wear_count,
                            last_worn_at = :last_worn_at,
                            updated_at = :updated_at
                        WHERE id = :target_id
                        """,
                        {
                            "image_rel_path": item.image_rel_path,
                            "category": item.category,
                            "season": item.season,
                            "color_primary": item.color_primary,
                            "style": item.style,
                            "status": item.status,
                            "review_state": item.review_state,
                            "review_reason": item.review_reason,
                            "ai_confidence": item.ai_confidence,
                            "notes": item.notes,
                            "purchase_price_eur": item.purchase_price_eur,
                            "purchase_date": item.purchase_date,
                            "wear_count": item.wear_count,
                            "last_worn_at": item.last_worn_at,
                            "updated_at": item.updated_at,
                            "target_id": target_id,
                        },
                    )
                    updated += 1
                else:
                    conn.execute(insert_sql, self._garment_to_params(item))
                    inserted += 1

            if client_state is not None:
                self._upsert_app_meta_in_conn(
                    conn,
                    "client_state",
                    client_state,
                    client_state_updated_at or utc_now_iso(),
                )

        return MergeCounts(updated=updated, inserted=inserted)

    def get_stats(self) -> dict[str, object]:
        """Return read-only aggregate statistics without creating or mutating SQLite.

        Fail-closed behavior: when the database file does not exist, returns a clean
        canonical report with ``db_exists: False`` and zeroed counters without creating
        any directory or empty database file.
        """
        by_status: dict[str, int] = {status: 0 for status in VALID_STATUSES}
        by_review_state: dict[str, int] = {state: 0 for state in VALID_REVIEW_STATES}
        by_category: dict[str, int] = {}
        review_reasons: dict[str, int] = {}
        economics: dict[str, int | float] = {
            "total_active_capital_eur": 0.0,
            "priced_active_count": 0,
            "total_wears_active": 0,
            "unworn_active_count": 0,
        }

        if not self.db_path.is_file():
            return {
                "db_exists": False,
                "total_garments": 0,
                "by_status": by_status,
                "by_review_state": by_review_state,
                "by_category": by_category,
                "review_reasons": review_reasons,
                "economics": economics,
            }

        ro_uri = f"{self.db_path.resolve().as_uri()}?mode=ro"
        conn = sqlite3.connect(ro_uri, uri=True, timeout=5.0)
        conn.row_factory = sqlite3.Row
        try:
            table_exists = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='garments'"
            ).fetchone()
            if table_exists is None:
                return {
                    "db_exists": True,
                    "total_garments": 0,
                    "by_status": by_status,
                    "by_review_state": by_review_state,
                    "by_category": by_category,
                    "review_reasons": review_reasons,
                    "economics": economics,
                }

            total_row = conn.execute("SELECT COUNT(*) AS cnt FROM garments").fetchone()
            total_garments = int(total_row["cnt"]) if total_row is not None else 0

            for row in conn.execute(
                "SELECT status, COUNT(*) AS cnt FROM garments GROUP BY status"
            ).fetchall():
                by_status[str(row["status"])] = int(row["cnt"])

            for row in conn.execute(
                "SELECT review_state, COUNT(*) AS cnt FROM garments GROUP BY review_state"
            ).fetchall():
                by_review_state[str(row["review_state"])] = int(row["cnt"])

            for row in conn.execute(
                """
                SELECT category, COUNT(*) AS cnt
                FROM garments
                GROUP BY category
                ORDER BY category ASC
                """
            ).fetchall():
                by_category[str(row["category"])] = int(row["cnt"])

            for row in conn.execute(
                """
                SELECT COALESCE(NULLIF(TRIM(review_reason), ''), 'unknown') AS reason,
                       COUNT(*) AS cnt
                FROM garments
                WHERE review_state = 'needs_review'
                GROUP BY reason
                ORDER BY reason ASC
                """
            ).fetchall():
                review_reasons[str(row["reason"])] = int(row["cnt"])

            econ_row = conn.execute(
                """
                SELECT
                    COALESCE(
                        SUM(
                            CASE
                                WHEN purchase_price_eur IS NOT NULL THEN purchase_price_eur
                                ELSE 0.0
                            END
                        ),
                        0.0
                    ) AS total_active_capital_eur,
                    COALESCE(
                        SUM(CASE WHEN purchase_price_eur IS NOT NULL THEN 1 ELSE 0 END),
                        0
                    ) AS priced_active_count,
                    COALESCE(SUM(wear_count), 0) AS total_wears_active,
                    COALESCE(
                        SUM(CASE WHEN wear_count = 0 THEN 1 ELSE 0 END),
                        0
                    ) AS unworn_active_count
                FROM garments
                WHERE status = 'active'
                """
            ).fetchone()
            if econ_row is not None:
                raw_capital = float(econ_row["total_active_capital_eur"])
                safe_capital = round(raw_capital, 2) if math.isfinite(raw_capital) else 0.0
                economics = {
                    "total_active_capital_eur": safe_capital,
                    "priced_active_count": int(econ_row["priced_active_count"]),
                    "total_wears_active": int(econ_row["total_wears_active"]),
                    "unworn_active_count": int(econ_row["unworn_active_count"]),
                }

            return {
                "db_exists": True,
                "total_garments": total_garments,
                "by_status": by_status,
                "by_review_state": by_review_state,
                "by_category": by_category,
                "review_reasons": review_reasons,
                "economics": economics,
            }
        finally:
            conn.close()
