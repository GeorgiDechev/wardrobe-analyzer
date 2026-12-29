"""Layer A Command-Line Interface: ingest, export, and merge-backup."""

from __future__ import annotations

import argparse
import json
import logging
import sqlite3
import sys
from collections.abc import Sequence
from dataclasses import asdict, dataclass
from pathlib import Path

from cli.bg_remove import (
    BgRemoveBatchReport,
    BgRemoveError,
    BgRemoveUnavailableError,
    ensure_rembg_available,
    process_media_file_remove_bg,
)
from cli.config import AppConfig, ConfigError, load_config, validate_provider_preflight
from cli.db import WardrobeDB
from cli.exporter import BundleError, export_wardrobe_bundle, merge_phone_backup
from cli.image_proc import (
    ImageProcessingError,
    compute_file_sha256,
    derive_garment_id,
    process_image_to_webp,
    scan_inbox_files,
)
from cli.schemas import Garment, utc_now_iso
from cli.vision_client import (
    FailClosedVisionTagger,
    VisionProviderError,
    create_vision_provider,
)

logger = logging.getLogger("wardrobe_cli")


@dataclass(frozen=True, slots=True)
class IngestReport:
    """Structured summary produced by the ingest subcommand."""

    mode: str
    provider: str
    scanned_supported: int
    unsupported_files: int
    new_items: int
    duplicate_items: int
    ok_items: int
    needs_review_items: int
    retried_items: int


def configure_logging(*, verbose: bool = False) -> None:
    """Configure structured logging to stderr without touching stdout JSON reports."""
    level = logging.DEBUG if verbose else logging.INFO
    logging.basicConfig(
        level=level,
        stream=sys.stderr,
        format="%(asctime)s level=%(levelname)s logger=%(name)s msg=%(message)s",
        force=True,
    )


def _run_dry_run_ingest(
    *,
    config: AppConfig,
    provider_name: str,
    inbox_dir: Path,
    db_path: Path,
) -> IngestReport:
    """Inspect inbox files and SHA-256 duplicates without touching SQLite, media, or Vision API."""
    supported_files, unsupported_files = scan_inbox_files(inbox_dir)
    db = WardrobeDB(db_path)
    existing_hashes = db.get_all_sha256s()
    seen_hashes = set(existing_hashes)

    new_count = 0
    duplicate_count = 0

    for image_path in supported_files:
        digest = compute_file_sha256(image_path)
        if digest in seen_hashes:
            duplicate_count += 1
        else:
            seen_hashes.add(digest)
            new_count += 1

    return IngestReport(
        mode="dry_run",
        provider=provider_name,
        scanned_supported=len(supported_files),
        unsupported_files=len(unsupported_files),
        new_items=new_count,
        duplicate_items=duplicate_count,
        ok_items=0,
        needs_review_items=0,
        retried_items=0,
    )


def _run_live_ingest(
    *,
    config: AppConfig,
    provider_override: str | None,
    inbox_dir: Path,
    media_webp_dir: Path,
    db_path: Path,
    retry_needs_review: bool,
) -> IngestReport:
    """Execute fail-closed Cold-Start ingest and optional --retry-needs-review pass."""
    provider_name = validate_provider_preflight(
        config,
        provider_override=provider_override,
        dry_run=False,
    )
    provider = create_vision_provider(config, provider_override=provider_name)
    provider.healthcheck()
    tagger = FailClosedVisionTagger(
        provider=provider,
        min_confidence=config.vision_min_confidence,
    )

    db = WardrobeDB(db_path)
    db.init_schema()
    existing_hashes = db.get_all_sha256s()

    supported_files, unsupported_files = scan_inbox_files(inbox_dir)
    for skipped in unsupported_files:
        logger.warning("Skipping unsupported file in inbox: path=%s", skipped)

    new_items = 0
    duplicate_items = 0
    ok_items = 0
    needs_review_items = 0
    inbox_file_by_sha256: dict[str, Path] = {}
    newly_inserted_ids: set[str] = set()

    for src_path in supported_files:
        try:
            digest = compute_file_sha256(src_path)
        except OSError as exc:
            logger.error("Failed reading inbox file for SHA-256: path=%s error=%s", src_path, exc)
            continue

        inbox_file_by_sha256.setdefault(digest, src_path)

        if digest in existing_hashes:
            duplicate_items += 1
            logger.info("Duplicate photo skipped by SHA-256: path=%s sha256=%s", src_path, digest)
            continue

        garment_id = derive_garment_id(digest)
        now = utc_now_iso()

        try:
            processed = process_image_to_webp(
                src_path,
                media_webp_dir,
                max_side_px=config.image_max_side_px,
                quality=config.image_webp_quality,
                file_sha256=digest,
            )
        except ImageProcessingError as exc:
            logger.error(
                "Image processing failed (fail-closed -> needs_review): path=%s id=%s error=%s",
                src_path,
                garment_id,
                exc,
            )
            failed_garment = Garment(
                id=garment_id,
                file_sha256=digest,
                image_rel_path="",
                category="other",
                season="all_season",
                color_primary="unknown",
                style="casual",
                status="active",
                review_state="needs_review",
                review_reason=f"image_processing_error: {exc}",
                ai_confidence=None,
                notes=f"source_file={src_path.name}",
                created_at=now,
                updated_at=now,
            )
            inserted = db.insert_garment_idempotent(failed_garment)
            if inserted:
                existing_hashes.add(digest)
                newly_inserted_ids.add(garment_id)
                new_items += 1
                needs_review_items += 1
            else:
                duplicate_items += 1
            continue

        tag_result = tagger.tag_image(processed.webp_bytes, context_id=garment_id)
        garment = Garment(
            id=processed.garment_id,
            file_sha256=processed.file_sha256,
            image_rel_path=processed.image_rel_path,
            category=tag_result.category,
            season=tag_result.season,
            color_primary=tag_result.color_primary,
            style=tag_result.style,
            status="active",
            review_state=tag_result.review_state,
            review_reason=tag_result.review_reason,
            ai_confidence=tag_result.ai_confidence,
            notes=tag_result.notes,
            created_at=now,
            updated_at=now,
        )

        inserted = db.insert_garment_idempotent(garment)
        if inserted:
            existing_hashes.add(digest)
            newly_inserted_ids.add(garment.id)
            new_items += 1
            if garment.review_state == "ok":
                ok_items += 1
            else:
                needs_review_items += 1
        else:
            duplicate_items += 1

    retried_items = 0
    if retry_needs_review:
        pending_items = db.list_garments(review_state="needs_review")
        for item in pending_items:
            if item.id in newly_inserted_ids:
                continue
            new_image_rel_path: str | None = None
            if not item.image_rel_path:
                src_for_retry = inbox_file_by_sha256.get(item.file_sha256)
                if src_for_retry is None:
                    logger.warning(
                        "Cannot retry garment without normalized WebP: id=%s reason=%s",
                        item.id,
                        item.review_reason,
                    )
                    continue
                try:
                    processed = process_image_to_webp(
                        src_for_retry,
                        media_webp_dir,
                        max_side_px=config.image_max_side_px,
                        quality=config.image_webp_quality,
                        file_sha256=item.file_sha256,
                    )
                except ImageProcessingError as exc:
                    logger.error(
                        "Retry image conversion failed (still needs_review): id=%s path=%s err=%s",
                        item.id,
                        src_for_retry,
                        exc,
                    )
                    continue
                webp_bytes = processed.webp_bytes
                new_image_rel_path = processed.image_rel_path
            else:
                webp_path = media_webp_dir / Path(item.image_rel_path).name
                if not webp_path.is_file():
                    logger.warning(
                        "Cannot retry garment; WebP file missing: id=%s expected=%s",
                        item.id,
                        webp_path,
                    )
                    continue
                webp_bytes = webp_path.read_bytes()

            tag_result = tagger.tag_image(webp_bytes, context_id=item.id)
            db.update_vision_classification(
                garment_id=item.id,
                category=tag_result.category,
                season=tag_result.season,
                color_primary=tag_result.color_primary,
                style=tag_result.style,
                review_state=tag_result.review_state,
                review_reason=tag_result.review_reason,
                ai_confidence=tag_result.ai_confidence,
                notes=tag_result.notes,
                image_rel_path=new_image_rel_path,
            )
            retried_items += 1

    return IngestReport(
        mode="live",
        provider=provider_name,
        scanned_supported=len(supported_files),
        unsupported_files=len(unsupported_files),
        new_items=new_items,
        duplicate_items=duplicate_items,
        ok_items=ok_items,
        needs_review_items=needs_review_items,
        retried_items=retried_items,
    )


def _run_remove_bg_pass(
    *,
    db: WardrobeDB,
    media_webp_dir: Path,
    originals_dir: Path,
    model_name: str,
    force: bool = False,
    garment_id: str | None = None,
    strict_missing_rembg: bool = True,
    target_ids: set[str] | None = None,
) -> BgRemoveBatchReport:
    """Run optional local background removal over DB media records (idempotent, fail-closed)."""
    if strict_missing_rembg:
        ensure_rembg_available()

    processed = 0
    already_transparent = 0
    skipped_low_quality = 0
    missing_media = 0
    failed = 0

    if not db.db_path.is_file():
        if garment_id is not None:
            raise BgRemoveError(
                f"Database not found at {db.db_path}; cannot look up --id {garment_id}"
            )
        return BgRemoveBatchReport(
            processed=0,
            already_transparent=0,
            skipped_low_quality=0,
            missing_media=0,
            failed=0,
            originals_dir=str(originals_dir),
        )

    if garment_id is not None:
        item = db.get_by_id(garment_id)
        if item is None:
            raise BgRemoveError(f"Garment id not found in SQLite: {garment_id}")
        items = [item]
    else:
        items = db.list_garments()

    for item in items:
        if target_ids is not None and item.id not in target_ids:
            continue
        if not item.image_rel_path.strip():
            missing_media += 1
            continue
        webp_path = media_webp_dir / Path(item.image_rel_path).name
        if not webp_path.is_file():
            missing_media += 1
            logger.warning(
                "Skipping background removal; media WebP missing: id=%s expected=%s",
                item.id,
                webp_path,
            )
            continue

        try:
            status = process_media_file_remove_bg(
                webp_path,
                originals_dir,
                force=force,
                model_name=model_name,
            )
        except BgRemoveUnavailableError as exc:
            if strict_missing_rembg:
                raise
            logger.warning("Background removal unavailable; preserving opaque WebP: %s", exc)
            break
        except (BgRemoveError, OSError, ValueError, RuntimeError) as exc:
            failed += 1
            logger.warning(
                "Background removal failed for garment (preserving original WebP): id=%s err=%s",
                item.id,
                exc,
            )
            continue

        if status == "processed":
            processed += 1
        elif status == "already_transparent":
            already_transparent += 1
        elif status == "skipped_low_quality":
            skipped_low_quality += 1

    return BgRemoveBatchReport(
        processed=processed,
        already_transparent=already_transparent,
        skipped_low_quality=skipped_low_quality,
        missing_media=missing_media,
        failed=failed,
        originals_dir=str(originals_dir),
    )


def build_parser() -> argparse.ArgumentParser:
    """Build the CLI argument parser for ingest, export, merge-backup, stats, and remove-bg."""
    parser = argparse.ArgumentParser(
        prog="python -m cli.main",
        description="Wardrobe Analyzer Layer A: Windows 11 Batch Data & Vision CLI",
    )
    parser.add_argument(
        "--verbose",
        action="store_true",
        help="Enable debug logging to stderr.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    ingest_parser = subparsers.add_parser(
        "ingest",
        help="Deduplicate raw photos, convert to WebP, and classify via Vision provider.",
    )
    ingest_parser.add_argument(
        "--provider",
        choices=("local", "cloud", "mock"),
        default=None,
        help="Vision provider override (default from VISION_PROVIDER in .env).",
    )
    ingest_parser.add_argument(
        "--retry-needs-review",
        action="store_true",
        help="Re-run Vision classification for existing garments in review_state='needs_review'.",
    )
    ingest_parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Scan inbox and count new vs duplicate files without calling Vision API or writing.",
    )
    ingest_parser.add_argument(
        "--inbox-dir",
        type=Path,
        default=None,
        help="Optional override for raw inbox directory (default: data/raw_inbox).",
    )
    ingest_parser.add_argument(
        "--data-dir",
        type=Path,
        default=None,
        help="Optional override for data root directory (default: data).",
    )
    ingest_parser.add_argument(
        "--remove-bg",
        action="store_true",
        help="Optionally remove photo backgrounds locally after ingest (requires rembg).",
    )

    export_parser = subparsers.add_parser(
        "export",
        help="Atomically export wardrobe_bundle.json + SHA-256 checksum + WebP media.",
    )
    export_parser.add_argument(
        "--out-dir",
        type=Path,
        default=None,
        help="Export destination directory (default: data/exports).",
    )
    export_parser.add_argument(
        "--data-dir",
        type=Path,
        default=None,
        help="Optional override for data root directory (default: data).",
    )
    export_parser.add_argument(
        "--target-profile",
        type=Path,
        default=None,
        help="Optional override for target_profile.json path.",
    )

    merge_parser = subparsers.add_parser(
        "merge-backup",
        help="Verify SHA-256 checksum and merge a phone Master backup into local SQLite.",
    )
    merge_parser.add_argument(
        "--backup",
        type=Path,
        required=True,
        help="Path to phone Master backup (.zip or .json) file.",
    )
    merge_parser.add_argument(
        "--data-dir",
        type=Path,
        default=None,
        help="Optional override for data root directory (default: data).",
    )
    merge_parser.add_argument(
        "--target-profile",
        type=Path,
        default=None,
        help="Optional override for target_profile.json path.",
    )
    merge_parser.add_argument(
        "--remove-bg",
        action="store_true",
        help="Optionally remove photo backgrounds locally after merge (requires rembg).",
    )

    stats_parser = subparsers.add_parser(
        "stats",
        help="Print read-only JSON statistics from local SQLite without creating/mutating the DB.",
    )
    stats_parser.add_argument(
        "--data-dir",
        type=Path,
        default=None,
        help="Optional override for data root directory (default: data).",
    )

    remove_bg_parser = subparsers.add_parser(
        "remove-bg",
        help="Remove backgrounds locally from media_webp/<id>.webp (optional rembg).",
    )
    remove_bg_parser.add_argument(
        "--force",
        action="store_true",
        help="Re-process images even if they already have a transparent background.",
    )
    remove_bg_parser.add_argument(
        "--id",
        dest="garment_id",
        type=str,
        default=None,
        help="Process only a single garment by its 16-hex id.",
    )
    remove_bg_parser.add_argument(
        "--data-dir",
        type=Path,
        default=None,
        help="Optional override for data root directory (default: data).",
    )

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """CLI entry point returning POSIX/Windows exit code (0 on success, non-zero on error)."""
    parser = build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)
    configure_logging(verbose=bool(args.verbose))

    try:
        config = load_config()
    except ConfigError as exc:
        logger.error("Configuration error: %s", exc)
        return 2

    data_dir = args.data_dir.resolve() if getattr(args, "data_dir", None) else config.data_dir
    db_path = data_dir / "wardrobe.db"
    media_webp_dir = data_dir / "media_webp"
    originals_dir = data_dir / "media_originals"

    try:
        if args.command == "ingest":
            inbox_dir = (
                args.inbox_dir.resolve() if args.inbox_dir is not None else (data_dir / "raw_inbox")
            )
            if args.dry_run:
                provider_name = validate_provider_preflight(
                    config,
                    provider_override=args.provider,
                    dry_run=True,
                )
                report = _run_dry_run_ingest(
                    config=config,
                    provider_name=provider_name,
                    inbox_dir=inbox_dir,
                    db_path=db_path,
                )
            else:
                report = _run_live_ingest(
                    config=config,
                    provider_override=args.provider,
                    inbox_dir=inbox_dir,
                    media_webp_dir=media_webp_dir,
                    db_path=db_path,
                    retry_needs_review=bool(args.retry_needs_review),
                )
                if args.remove_bg or config.remove_bg_enabled:
                    bg_report = _run_remove_bg_pass(
                        db=WardrobeDB(db_path),
                        media_webp_dir=media_webp_dir,
                        originals_dir=originals_dir,
                        model_name=config.remove_bg_model,
                        force=False,
                        strict_missing_rembg=False,
                    )
                    logger.info("Post-ingest background removal summary: %s", asdict(bg_report))
            print(json.dumps(asdict(report), indent=2, sort_keys=True))
            return 0

        if args.command == "export":
            out_dir = (
                args.out_dir.resolve() if args.out_dir is not None else (data_dir / "exports")
            )
            target_profile_path = (
                args.target_profile.resolve()
                if args.target_profile is not None
                else config.target_profile_path
            )
            db = WardrobeDB(db_path)
            db.init_schema()
            summary = export_wardrobe_bundle(
                db=db,
                target_profile_path=target_profile_path,
                media_webp_dir=media_webp_dir,
                out_dir=out_dir,
            )
            print(
                json.dumps(
                    {
                        "bundle_path": str(summary.bundle_path),
                        "bundle_sha256": summary.bundle_sha256,
                        "copied_media_count": summary.copied_media_count,
                        "item_count": summary.item_count,
                        "media_out_dir": str(summary.media_out_dir),
                        "missing_media_count": summary.missing_media_count,
                        "pack_zip_path": str(summary.pack_zip_path),
                        "pack_zip_size_bytes": summary.pack_zip_size_bytes,
                    },
                    indent=2,
                    sort_keys=True,
                )
            )
            return 0

        if args.command == "merge-backup":
            target_profile_path = (
                args.target_profile.resolve()
                if args.target_profile is not None
                else config.target_profile_path
            )
            db = WardrobeDB(db_path)
            summary = merge_phone_backup(
                db=db,
                backup_path=args.backup.resolve(),
                target_profile_path=target_profile_path,
                media_webp_dir=media_webp_dir,
            )
            if args.remove_bg or config.remove_bg_enabled:
                bg_report = _run_remove_bg_pass(
                    db=db,
                    media_webp_dir=media_webp_dir,
                    originals_dir=originals_dir,
                    model_name=config.remove_bg_model,
                    force=False,
                    strict_missing_rembg=False,
                )
                logger.info("Post-merge background removal summary: %s", asdict(bg_report))
            print(
                json.dumps(
                    {
                        "backup_path": str(summary.backup_path),
                        "bundle_sha256": summary.bundle_sha256,
                        "imported_media_count": summary.imported_media_count,
                        "inserted_count": summary.inserted_count,
                        "target_profile_path": (
                            str(summary.target_profile_path)
                            if summary.target_profile_path is not None
                            else None
                        ),
                        "target_profile_updated": summary.target_profile_updated,
                        "total_count": summary.total_count,
                        "updated_count": summary.updated_count,
                    },
                    indent=2,
                    sort_keys=True,
                )
            )
            return 0

        if args.command == "stats":
            db = WardrobeDB(db_path)
            report = db.get_stats()
            print(json.dumps(report, indent=2, sort_keys=True))
            return 0

        if args.command == "remove-bg":
            db = WardrobeDB(db_path)
            bg_report = _run_remove_bg_pass(
                db=db,
                media_webp_dir=media_webp_dir,
                originals_dir=originals_dir,
                model_name=config.remove_bg_model,
                force=bool(args.force),
                garment_id=args.garment_id,
                strict_missing_rembg=True,
            )
            print(json.dumps(asdict(bg_report), indent=2, sort_keys=True))
            return 0

    except (
        BgRemoveError,
        ConfigError,
        VisionProviderError,
        BundleError,
        sqlite3.Error,
        OSError,
    ) as exc:
        logger.error("Command '%s' failed: %s", args.command, exc)
        return 1

    return 2


if __name__ == "__main__":
    raise SystemExit(main())
