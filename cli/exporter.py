"""Atomic wardrobe_bundle.json exporter with SHA-256 integrity and Master backup merge."""

from __future__ import annotations

import hashlib
import json
import logging
import os
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from cli.db import WardrobeDB
from cli.image_proc import atomic_write_bytes
from cli.schemas import TargetProfile, WardrobeBundle, utc_now_iso

logger = logging.getLogger(__name__)


class BundleError(RuntimeError):
    """Base error for wardrobe bundle export or backup merge operations."""


class BundleChecksumError(BundleError):
    """Raised when a backup bundle fails SHA-256 integrity verification (fail-closed)."""


@dataclass(frozen=True, slots=True)
class ExportSummary:
    """Result summary emitted after an atomic wardrobe bundle export."""

    bundle_path: Path
    media_out_dir: Path
    bundle_sha256: str
    item_count: int
    copied_media_count: int
    missing_media_count: int
    pack_zip_path: Path
    pack_zip_size_bytes: int


@dataclass(frozen=True, slots=True)
class MergeSummary:
    """Result summary emitted after a verified phone Master backup merge."""

    backup_path: Path
    bundle_sha256: str
    updated_count: int
    inserted_count: int
    total_count: int


def compute_bundle_sha256(
    target_profile: dict[str, Any],
    items: list[dict[str, Any]],
) -> str:
    """Compute canonical SHA-256 hex digest over {target_profile, items} with sort_keys=True."""
    canonical_payload = {
        "items": items,
        "target_profile": target_profile,
    }
    serialized = json.dumps(
        canonical_payload,
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(serialized).hexdigest()


def load_target_profile(target_profile_path: Path) -> TargetProfile:
    """Read and validate config/target_profile.json using Pydantic v2."""
    if not target_profile_path.is_file():
        raise BundleError(f"Target profile file not found: {target_profile_path}")
    try:
        raw = json.loads(target_profile_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise BundleError(
            f"Failed to read target profile JSON at {target_profile_path}: {exc}"
        ) from exc
    try:
        return TargetProfile.model_validate(raw)
    except ValidationError as exc:
        raise BundleError(
            f"Target profile schema validation failed for {target_profile_path}: {exc}"
        ) from exc


def _atomic_write_phone_pack_zip(
    dest_path: Path,
    *,
    bundle_bytes: bytes,
    webp_entries: dict[str, bytes],
) -> int:
    """Atomically write wardrobe_phone_pack.zip using ZIP_STORED via sibling .tmp + os.replace."""
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = dest_path.with_name(f"{dest_path.name}.{os.getpid()}.tmp")
    deterministic_dt = (2026, 1, 1, 0, 0, 0)
    try:
        with tmp_path.open("wb") as handle:
            with zipfile.ZipFile(handle, mode="w", compression=zipfile.ZIP_STORED) as zf:
                bundle_info = zipfile.ZipInfo(
                    filename="wardrobe_bundle.json",
                    date_time=deterministic_dt,
                )
                bundle_info.compress_type = zipfile.ZIP_STORED
                zf.writestr(bundle_info, bundle_bytes)

                for arcname in sorted(webp_entries):
                    media_info = zipfile.ZipInfo(
                        filename=arcname,
                        date_time=deterministic_dt,
                    )
                    media_info.compress_type = zipfile.ZIP_STORED
                    zf.writestr(media_info, webp_entries[arcname])

            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, dest_path)
        return dest_path.stat().st_size
    except BaseException:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError as cleanup_exc:
                logger.warning(
                    "Failed to remove temporary ZIP after write failure: path=%s error=%s",
                    tmp_path,
                    cleanup_exc,
                )
        raise


def export_wardrobe_bundle(
    *,
    db: WardrobeDB,
    target_profile_path: Path,
    media_webp_dir: Path,
    out_dir: Path,
) -> ExportSummary:
    """Export target_profile + SQLite garments into an atomic bundle with SHA-256 checksum.

    Copies all referenced WebP files into <out_dir>/media_webp/ atomically and writes
    <out_dir>/wardrobe_bundle.json atomically via sibling .tmp + os.replace.
    Also writes a deterministic 1-file <out_dir>/wardrobe_phone_pack.zip (ZIP_STORED).
    """
    target_profile = load_target_profile(target_profile_path)
    items = db.list_garments()

    target_profile_dict = target_profile.model_dump(mode="json")
    items_list = [item.model_dump(mode="json") for item in items]
    bundle_sha256 = compute_bundle_sha256(target_profile_dict, items_list)

    bundle = WardrobeBundle(
        schema_version="1.0",
        exported_at=utc_now_iso(),
        currency="EUR",
        bundle_sha256=bundle_sha256,
        target_profile=target_profile,
        items=items,
    )

    out_dir.mkdir(parents=True, exist_ok=True)
    media_out_dir = out_dir / "media_webp"
    media_out_dir.mkdir(parents=True, exist_ok=True)

    copied_media = 0
    missing_media = 0
    copied_webp_entries: dict[str, bytes] = {}
    for item in items:
        if not item.image_rel_path:
            missing_media += 1
            logger.warning(
                "Garment has empty image_rel_path during export: id=%s",
                item.id,
            )
            continue
        webp_filename = Path(item.image_rel_path).name
        src_webp = media_webp_dir / webp_filename
        if src_webp.is_file():
            webp_bytes = src_webp.read_bytes()
            dst_webp = media_out_dir / webp_filename
            atomic_write_bytes(dst_webp, webp_bytes)
            copied_webp_entries[f"media_webp/{webp_filename}"] = webp_bytes
            copied_media += 1
        else:
            missing_media += 1
            logger.warning(
                "Referenced WebP missing during export: id=%s expected=%s",
                item.id,
                src_webp,
            )

    bundle_path = out_dir / "wardrobe_bundle.json"
    canonical_json = (
        json.dumps(
            bundle.model_dump(mode="json"),
            sort_keys=True,
            indent=2,
            ensure_ascii=False,
        )
        + "\n"
    )
    bundle_bytes = canonical_json.encode("utf-8")
    atomic_write_bytes(bundle_path, bundle_bytes)

    pack_zip_path = out_dir / "wardrobe_phone_pack.zip"
    pack_zip_size_bytes = _atomic_write_phone_pack_zip(
        pack_zip_path,
        bundle_bytes=bundle_bytes,
        webp_entries=copied_webp_entries,
    )

    return ExportSummary(
        bundle_path=bundle_path,
        media_out_dir=media_out_dir,
        bundle_sha256=bundle_sha256,
        item_count=len(items),
        copied_media_count=copied_media,
        missing_media_count=missing_media,
        pack_zip_path=pack_zip_path,
        pack_zip_size_bytes=pack_zip_size_bytes,
    )


def merge_phone_backup(*, db: WardrobeDB, backup_path: Path) -> MergeSummary:
    """Verify bundle_sha256 fail-closed and merge phone Master backup into SQLite.

    Any JSON corruption, schema error, or checksum mismatch raises BundleError /
    BundleChecksumError BEFORE modifying SQLite.
    """
    if not backup_path.is_file():
        raise BundleError(f"Backup bundle file not found: {backup_path}")

    try:
        raw_data = json.loads(backup_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise BundleError(f"Failed to parse backup JSON at {backup_path}: {exc}") from exc

    if not isinstance(raw_data, dict):
        raise BundleError(f"Backup JSON root must be an object, got {type(raw_data).__name__}")

    try:
        bundle = WardrobeBundle.model_validate(raw_data)
    except ValidationError as exc:
        raise BundleError(f"Backup bundle schema validation failed: {exc}") from exc

    raw_profile = raw_data.get("target_profile")
    raw_items = raw_data.get("items")
    if not isinstance(raw_profile, dict) or not isinstance(raw_items, list):
        raise BundleError("Backup bundle missing valid target_profile object or items array.")

    computed_sha256 = compute_bundle_sha256(raw_profile, raw_items)
    if computed_sha256 != bundle.bundle_sha256:
        logger.error(
            "Backup checksum verification failed (fail-closed): path=%s expected=%s actual=%s",
            backup_path,
            bundle.bundle_sha256,
            computed_sha256,
        )
        raise BundleChecksumError(
            f"Bundle SHA-256 mismatch for {backup_path.name}: "
            f"declared={bundle.bundle_sha256}, computed={computed_sha256}"
        )

    db.init_schema()
    counts = db.upsert_from_master_backup(bundle.items)

    return MergeSummary(
        backup_path=backup_path,
        bundle_sha256=computed_sha256,
        updated_count=counts.updated,
        inserted_count=counts.inserted,
        total_count=counts.total,
    )
