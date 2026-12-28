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
from cli.schemas import ClientState, TargetProfile, WardrobeBundle, utc_now_iso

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
    imported_media_count: int = 0
    target_profile_updated: bool = False
    target_profile_path: Path | None = None


def _is_valid_webp_bytes(data: bytes) -> bool:
    """Return True if bytes start with a valid RIFF....WEBP container header."""
    return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"


def _validate_zip_member_path(entry_path: str) -> None:
    """Fail-closed zip-slip guard for archive member paths."""
    if not entry_path:
        raise BundleError("ZIP backup contains an empty entry path.")
    if "\x00" in entry_path:
        raise BundleError(f"ZIP backup entry path contains NUL byte: {entry_path!r}")
    if ".." in entry_path:
        raise BundleError(f"Zip-slip rejected (contains '..'): {entry_path!r}")
    if entry_path.startswith("/") or entry_path.startswith("\\") or "\\" in entry_path:
        raise BundleError(f"Zip-slip rejected (invalid slash): {entry_path!r}")
    if ":" in entry_path:
        raise BundleError(f"Zip-slip rejected (contains ':'): {entry_path!r}")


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

    Copies all referenced WebP files into <out_dir>/media_webp/ atomically, removes
    stale WebP files from previous exports, and writes <out_dir>/wardrobe_bundle.json
    atomically via sibling .tmp + os.replace. Also writes a deterministic 1-file
    <out_dir>/wardrobe_phone_pack.zip (ZIP_STORED).
    """
    target_profile = load_target_profile(target_profile_path)
    items = db.list_garments()

    stored_client_state = db.get_app_meta("client_state")
    client_state_model: ClientState | None = None
    if stored_client_state is not None:
        try:
            client_state_model = ClientState.model_validate(stored_client_state)
        except ValidationError as exc:
            raise BundleError(f"Stored app_meta client_state failed validation: {exc}") from exc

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
        client_state=client_state_model,
    )

    out_dir.mkdir(parents=True, exist_ok=True)
    media_out_dir = out_dir / "media_webp"
    media_out_dir.mkdir(parents=True, exist_ok=True)

    copied_media = 0
    missing_media = 0
    copied_webp_entries: dict[str, bytes] = {}
    active_webp_filenames: set[str] = set()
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
            active_webp_filenames.add(webp_filename)
            copied_media += 1
        else:
            missing_media += 1
            logger.warning(
                "Referenced WebP missing during export: id=%s expected=%s",
                item.id,
                src_webp,
            )

    for existing_webp in sorted(media_out_dir.glob("*.webp")):
        if existing_webp.is_file() and existing_webp.name not in active_webp_filenames:
            existing_webp.unlink()

    bundle_dict = bundle.model_dump(mode="json")
    if bundle.client_state is None:
        bundle_dict.pop("client_state", None)
    else:
        bundle_dict["client_state"] = bundle.client_state.model_dump(
            mode="json",
            exclude_unset=True,
        )

    bundle_path = out_dir / "wardrobe_bundle.json"
    canonical_json = (
        json.dumps(
            bundle_dict,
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


def _validate_and_parse_bundle(
    raw_data: Any,
    *,
    backup_path: Path,
) -> tuple[WardrobeBundle, str]:
    """Validate bundle schema and verify canonical SHA-256 digest (fail-closed)."""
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

    return bundle, computed_sha256


def _read_backup_zip(
    backup_path: Path,
) -> tuple[WardrobeBundle, str, dict[str, bytes]]:
    """Fail-closed read & verification of a phone Master Backup .zip archive."""
    try:
        zf_ctx = zipfile.ZipFile(backup_path, mode="r")
    except (OSError, zipfile.BadZipFile) as exc:
        raise BundleError(f"Failed to open backup ZIP at {backup_path}: {exc}") from exc

    with zf_ctx as zf:
        seen_names: set[str] = set()
        for info in zf.infolist():
            _validate_zip_member_path(info.filename)
            if info.filename in seen_names:
                raise BundleError(f"Duplicate ZIP entry path detected: {info.filename!r}")
            seen_names.add(info.filename)

        bad_member = zf.testzip()
        if bad_member is not None:
            raise BundleError(f"ZIP integrity check (CRC-32) failed for entry: {bad_member!r}")

        if "wardrobe_bundle.json" not in seen_names:
            raise BundleError(
                "Backup ZIP archive is missing required 'wardrobe_bundle.json' entry."
            )

        bundle_info = zf.getinfo("wardrobe_bundle.json")
        if bundle_info.is_dir():
            raise BundleError("Backup ZIP entry 'wardrobe_bundle.json' must be a file.")

        try:
            raw_json_text = zf.read(bundle_info).decode("utf-8")
            raw_data = json.loads(raw_json_text)
        except (OSError, UnicodeDecodeError, json.JSONDecodeError, zipfile.BadZipFile) as exc:
            raise BundleError(
                f"Failed to parse wardrobe_bundle.json inside {backup_path}: {exc}"
            ) from exc

        bundle, computed_sha256 = _validate_and_parse_bundle(raw_data, backup_path=backup_path)
        bundle_item_ids = {item.id for item in bundle.items}
        verified_webp_by_id: dict[str, bytes] = {}

        for name in sorted(seen_names):
            info = zf.getinfo(name)
            if info.is_dir():
                continue
            if not name.startswith("media_webp/") or not name.lower().endswith(".webp"):
                continue
            filename = name[len("media_webp/") :]
            if not filename or "/" in filename or len(filename) <= 5:
                raise BundleError(f"Invalid WebP entry path inside backup ZIP: {name!r}")
            webp_bytes = zf.read(info)
            if not _is_valid_webp_bytes(webp_bytes):
                raise BundleError(
                    f"Corrupted WebP image inside backup ZIP (missing RIFF/WEBP): {name!r}"
                )
            garment_id = filename[:-5]
            if garment_id in bundle_item_ids:
                verified_webp_by_id[garment_id] = webp_bytes

    return bundle, computed_sha256, verified_webp_by_id


def merge_phone_backup(
    *,
    db: WardrobeDB,
    backup_path: Path,
    target_profile_path: Path | None = None,
    media_webp_dir: Path | None = None,
) -> MergeSummary:
    """Verify bundle_sha256 fail-closed and merge phone Master backup (.zip or .json).

    Any JSON/ZIP corruption, zip-slip path, invalid WebP signature, schema error,
    or checksum mismatch raises BundleError / BundleChecksumError BEFORE modifying
    SQLite, target_profile.json, or local WebP media.
    """
    if not backup_path.is_file():
        raise BundleError(f"Backup bundle file not found: {backup_path}")

    try:
        with backup_path.open("rb") as handle:
            magic = handle.read(4)
    except OSError as exc:
        raise BundleError(f"Failed to read backup file header at {backup_path}: {exc}") from exc

    is_zip = backup_path.suffix.lower() == ".zip" or magic.startswith(
        (b"PK\x03\x04", b"PK\x05\x06")
    )

    if is_zip:
        bundle, computed_sha256, verified_webp_by_id = _read_backup_zip(backup_path)
    else:
        try:
            raw_data = json.loads(backup_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise BundleError(f"Failed to parse backup JSON at {backup_path}: {exc}") from exc
        bundle, computed_sha256 = _validate_and_parse_bundle(raw_data, backup_path=backup_path)
        verified_webp_by_id = {}

    effective_media_dir = (
        media_webp_dir if media_webp_dir is not None else (db.db_path.parent / "media_webp")
    )

    imported_media_count = 0
    for garment_id, webp_bytes in verified_webp_by_id.items():
        dst_webp = effective_media_dir / f"{garment_id}.webp"
        if not dst_webp.is_file():
            atomic_write_bytes(dst_webp, webp_bytes)
            imported_media_count += 1

    items_to_upsert = []
    for item in bundle.items:
        canonical_rel_path = f"media_webp/{item.id}.webp"
        has_media = (
            item.id in verified_webp_by_id
            or (effective_media_dir / f"{item.id}.webp").is_file()
        )
        if has_media and item.image_rel_path != canonical_rel_path:
            item = item.model_copy(update={"image_rel_path": canonical_rel_path})
        items_to_upsert.append(item)

    client_state_payload = (
        bundle.client_state.model_dump(mode="json", exclude_unset=True)
        if bundle.client_state is not None
        else None
    )

    db.init_schema()
    counts = db.upsert_from_master_backup(
        items_to_upsert,
        client_state=client_state_payload,
        client_state_updated_at=bundle.exported_at,
    )

    target_profile_updated = False
    if target_profile_path is not None:
        profile_json = (
            json.dumps(
                bundle.target_profile.model_dump(mode="json"),
                sort_keys=True,
                indent=2,
                ensure_ascii=False,
            )
            + "\n"
        )
        atomic_write_bytes(target_profile_path, profile_json.encode("utf-8"))
        target_profile_updated = True

    return MergeSummary(
        backup_path=backup_path,
        bundle_sha256=computed_sha256,
        updated_count=counts.updated,
        inserted_count=counts.inserted,
        total_count=counts.total,
        imported_media_count=imported_media_count,
        target_profile_updated=target_profile_updated,
        target_profile_path=target_profile_path,
    )
