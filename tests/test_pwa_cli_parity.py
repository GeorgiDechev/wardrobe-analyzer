"""Cross-language parity tests between PR #1 Python CLI and PR #2 PWA ES modules.

Verifies:
  1) Python `export_wardrobe_bundle` -> Node `pwa/js/crypto.js` verifies `bundle_sha256`
     (and fails closed on 1-byte tampering).
  2) Node `pwa/js/crypto.js` Master backup -> Python `merge_phone_backup` & CLI `merge-backup`
     verifies `bundle_sha256` and upserts edits + new phone garments into SQLite.
"""

from __future__ import annotations

import base64
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from cli.db import WardrobeDB
from cli.exporter import export_wardrobe_bundle, merge_phone_backup
from cli.main import main as cli_main
from cli.schemas import Garment, utc_now_iso

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_TARGET_PROFILE = REPO_ROOT / "config" / "target_profile.json"
PWA_CRYPTO_JS = REPO_ROOT / "pwa" / "js" / "crypto.js"
PWA_SCHEMA_JS = REPO_ROOT / "pwa" / "js" / "schema.js"
PWA_ECONOMICS_JS = REPO_ROOT / "pwa" / "js" / "economics.js"
PWA_TARGET_EDITOR_JS = REPO_ROOT / "pwa" / "js" / "target_editor.js"
PWA_ZIP_READER_JS = REPO_ROOT / "pwa" / "js" / "zip_reader.js"
PWA_ZIP_WRITER_JS = REPO_ROOT / "pwa" / "js" / "zip_writer.js"


def _require_node_exe() -> str:
    """Locate Node.js executable on PATH for cross-language parity execution."""
    node_exe = shutil.which("node")
    if not node_exe:
        pytest.fail(
            "Node.js (`node`) was not found on PATH. Install Node 20/22 to run PWA parity tests."
        )
    return node_exe


def _run_node_esm(
    tmp_path: Path,
    script_name: str,
    script: str,
    args: list[str] | None = None,
) -> subprocess.CompletedProcess[str]:
    """Write a temporary ES module script and execute it under Node.js with UTF-8 I/O."""
    node_exe = _require_node_exe()
    script_path = tmp_path / script_name
    script_path.write_text(script, encoding="utf-8")
    cmd = [node_exe, str(script_path), *(args or [])]
    return subprocess.run(
        cmd,
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )


def _seed_sample_garments(db: WardrobeDB, media_dir: Path) -> tuple[Garment, Garment]:
    """Seed two representative garments covering floats, ints, v2 fields, and Cyrillic text."""
    now = utc_now_iso()
    sha1 = "a1" * 32
    g1 = Garment(
        id=sha1[:16],
        file_sha256=sha1,
        image_rel_path=f"media_webp/{sha1[:16]}.webp",
        category="tshirt",
        season="all_season",
        color_primary="white",
        style="casual",
        status="active",
        review_state="needs_review",
        review_reason="low_confidence",
        ai_confidence=1.0,
        notes="Бяла памучна тениска (€20)",
        purchase_price_eur=20.0,
        purchase_date="2026-05-10",
        wear_count=3,
        last_worn_at="2026-12-20T09:00:00Z",
        created_at=now,
        updated_at=now,
    )
    sha2 = "b2" * 32
    g2 = Garment(
        id=sha2[:16],
        file_sha256=sha2,
        image_rel_path=f"media_webp/{sha2[:16]}.webp",
        category="shoes",
        season="winter",
        color_primary="brown",
        style="smart_casual",
        status="active",
        review_state="ok",
        review_reason=None,
        ai_confidence=0.87,
        notes="Зимни боти",
        purchase_price_eur=129.95,
        purchase_date="2026-11-02",
        wear_count=8,
        last_worn_at="2026-12-26T18:30:00Z",
        created_at=now,
        updated_at=now,
    )
    db.insert_garment_idempotent(g1)
    db.insert_garment_idempotent(g2)
    media_dir.mkdir(parents=True, exist_ok=True)
    for g in (g1, g2):
        (media_dir / f"{g.id}.webp").write_bytes(b"RIFF\x00\x00\x00\x00WEBP")
    return g1, g2


def test_python_export_verified_by_pwa_js_crypto(tmp_path: Path) -> None:
    """Python export_wardrobe_bundle SHA-256 must verify 1:1 in PWA JS crypto.js."""
    db = WardrobeDB(tmp_path / "wardrobe.db")
    db.init_schema()
    media_dir = tmp_path / "media_webp"
    _seed_sample_garments(db, media_dir)

    out_dir = tmp_path / "exports"
    summary = export_wardrobe_bundle(
        db=db,
        target_profile_path=DEFAULT_TARGET_PROFILE,
        media_webp_dir=media_dir,
        out_dir=out_dir,
    )

    verify_script = """
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const [cryptoPath, bundlePath] = process.argv.slice(2);
const { verifyBundleIntegrity } = await import(pathToFileURL(cryptoPath).href);
const raw = JSON.parse(fs.readFileSync(bundlePath, "utf8"));
const { computedSha256, bundle } = await verifyBundleIntegrity(raw);
console.log(JSON.stringify({ computedSha256, itemCount: bundle.items.length }));
"""
    proc = _run_node_esm(
        tmp_path,
        "verify_bundle.mjs",
        verify_script,
        [str(PWA_CRYPTO_JS), str(summary.bundle_path)],
    )
    assert proc.returncode == 0, (
        f"Node verification failed:\nSTDOUT: {proc.stdout}\nSTDERR: {proc.stderr}"
    )

    payload = json.loads(proc.stdout.strip())
    assert payload["computedSha256"] == summary.bundle_sha256
    assert payload["itemCount"] == 2

    # Tamper 1 character and confirm PWA JS rejects fail-closed with ChecksumMismatchError
    tampered_data = json.loads(summary.bundle_path.read_text(encoding="utf-8"))
    tampered_data["items"][0]["status"] = "declutter"
    tampered_path = tmp_path / "tampered_bundle.json"
    tampered_path.write_text(json.dumps(tampered_data, ensure_ascii=False), encoding="utf-8")

    tamper_proc = _run_node_esm(
        tmp_path,
        "verify_bundle.mjs",
        verify_script,
        [str(PWA_CRYPTO_JS), str(tampered_path)],
    )
    assert tamper_proc.returncode != 0
    assert "ChecksumMismatchError" in tamper_proc.stderr


def test_pwa_js_master_backup_merged_by_python_cli(tmp_path: Path) -> None:
    """Master backup generated by PWA JS crypto.js must pass Python merge-backup cleanly."""
    data_dir = tmp_path / "data"
    db = WardrobeDB(data_dir / "wardrobe.db")
    db.init_schema()
    media_dir = data_dir / "media_webp"
    g1, _ = _seed_sample_garments(db, media_dir)

    exports_dir = data_dir / "exports"
    export_summary = export_wardrobe_bundle(
        db=db,
        target_profile_path=DEFAULT_TARGET_PROFILE,
        media_webp_dir=media_dir,
        out_dir=exports_dir,
    )

    phone_backup_path = tmp_path / "wardrobe_backup_20261227_180000.json"
    generate_backup_script = """
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const [cryptoPath, schemaPath, srcBundlePath, dstBackupPath] = process.argv.slice(2);
const { buildSignedBundle, serializeBundleForExport } = await import(
  pathToFileURL(cryptoPath).href
);
const { createPhoneGarment } = await import(pathToFileURL(schemaPath).href);

const src = JSON.parse(fs.readFileSync(srcBundlePath, "utf8"));

// Phone Master edits existing garment #1 (status + review ok + Cyrillic note + v2 fields)
const editedItems = src.items.map((item, idx) => {
  if (idx !== 0) return item;
  return {
    ...item,
    status: "repair",
    review_state: "ok",
    review_reason: null,
    notes: "Сменено копче в PWA",
    purchase_price_eur: 22.0,
    wear_count: 6,
    updated_at: "2026-12-27T17:30:00Z",
  };
});

// Phone Master adds a brand new garment via 4-tap camera
const newSha = "7".repeat(64);
const newId = newSha.slice(0, 16);
const phoneItem = createPhoneGarment({
  id: newId,
  file_sha256: newSha,
  image_rel_path: `media_webp/${newId}.webp`,
  category: "outerwear",
  season: "transitional",
  color_primary: "Olive",
  style: "casual",
  notes: "Ново яке от магазина",
  purchase_price_eur: 110.0,
  purchase_date: "2026-12-27",
  now: "2026-12-27T17:45:00Z",
});

const signed = await buildSignedBundle({
  targetProfile: src.target_profile,
  items: [...editedItems, phoneItem],
  exportedAt: "2026-12-27T18:00:00Z",
});
fs.writeFileSync(dstBackupPath, serializeBundleForExport(signed), "utf8");
console.log(JSON.stringify({ bundle_sha256: signed.bundle_sha256, newId }));
"""
    proc = _run_node_esm(
        tmp_path,
        "generate_backup.mjs",
        generate_backup_script,
        [
            str(PWA_CRYPTO_JS),
            str(PWA_SCHEMA_JS),
            str(export_summary.bundle_path),
            str(phone_backup_path),
        ],
    )
    assert proc.returncode == 0, (
        f"Node backup generation failed:\nSTDOUT: {proc.stdout}\nSTDERR: {proc.stderr}"
    )
    js_result = json.loads(proc.stdout.strip())

    # 1) Direct Python API merge_phone_backup
    merge_summary = merge_phone_backup(db=db, backup_path=phone_backup_path)
    assert merge_summary.bundle_sha256 == js_result["bundle_sha256"]
    assert merge_summary.updated_count == 2
    assert merge_summary.inserted_count == 1
    assert merge_summary.total_count == 3

    updated_g1 = db.get_by_id(g1.id)
    assert updated_g1 is not None
    assert updated_g1.status == "repair"
    assert updated_g1.review_state == "ok"
    assert updated_g1.review_reason is None
    assert updated_g1.notes == "Сменено копче в PWA"
    assert updated_g1.purchase_price_eur == pytest.approx(22.0)
    assert updated_g1.wear_count == 6

    inserted_phone = db.get_by_id(js_result["newId"])
    assert inserted_phone is not None
    assert inserted_phone.category == "outerwear"
    assert inserted_phone.season == "transitional"
    assert inserted_phone.color_primary == "olive"
    assert inserted_phone.purchase_price_eur == pytest.approx(110.0)
    assert inserted_phone.notes == "Ново яке от магазина"

    # 2) Full CLI invocation: `python -m cli.main merge-backup --backup ...`
    profile_copy = tmp_path / "target_profile.json"
    exit_code = cli_main(
        [
            "merge-backup",
            "--backup",
            str(phone_backup_path),
            "--data-dir",
            str(data_dir),
            "--target-profile",
            str(profile_copy),
        ]
    )
    assert exit_code == 0


def test_pwa_v2_economics_updates_parity_and_cli_stats(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """Updated v2 fields from PWA economics.js survive merge-backup 1:1 and update cli stats."""
    data_dir = tmp_path / "data"
    db = WardrobeDB(data_dir / "wardrobe.db")
    db.init_schema()
    media_dir = data_dir / "media_webp"
    g1, g2 = _seed_sample_garments(db, media_dir)

    exports_dir = data_dir / "exports"
    export_summary = export_wardrobe_bundle(
        db=db,
        target_profile_path=DEFAULT_TARGET_PROFILE,
        media_webp_dir=media_dir,
        out_dir=exports_dir,
    )

    phone_backup_path = tmp_path / "wardrobe_backup_v2_econ.json"
    v2_backup_script = """
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const [cryptoPath, schemaPath, econPath, srcBundlePath, dstBackupPath] = process.argv.slice(2);
const { buildSignedBundle, serializeBundleForExport } = await import(
  pathToFileURL(cryptoPath).href
);
const { createPhoneGarment } = await import(pathToFileURL(schemaPath).href);
const { logWear } = await import(pathToFileURL(econPath).href);

const src = JSON.parse(fs.readFileSync(srcBundlePath, "utf8"));

// Item 0: update integer EUR price (25.0 -> Python float parity), purchase_date, and logWear (+1)
const updated0 = logWear(
  {
    ...src.items[0],
    purchase_price_eur: 25,
    purchase_date: "2026-06-15",
  },
  "2026-12-27T19:15:00Z",
);

// Item 1: update decimal EUR price (145.55), logWear (+1)
const updated1 = logWear(
  {
    ...src.items[1],
    purchase_price_eur: 145.55,
    purchase_date: "2026-11-10",
  },
  "2026-12-27T19:20:00Z",
);

// Item 2: new unworn phone garment with 0.0 EUR price and purchase_date
const newSha = "9".repeat(64);
const newId = newSha.slice(0, 16);
const newUnworn = createPhoneGarment({
  id: newId,
  file_sha256: newSha,
  image_rel_path: `media_webp/${newId}.webp`,
  category: "shirt_polo",
  season: "summer",
  color_primary: "white",
  style: "smart_casual",
  notes: "Подарък риза",
  purchase_price_eur: 0,
  purchase_date: "2026-12-27",
  now: "2026-12-27T19:25:00Z",
});

const signed = await buildSignedBundle({
  targetProfile: src.target_profile,
  items: [updated0, updated1, newUnworn],
  exportedAt: "2026-12-27T19:30:00Z",
});
fs.writeFileSync(dstBackupPath, serializeBundleForExport(signed), "utf8");
console.log(JSON.stringify({ bundle_sha256: signed.bundle_sha256, newId }));
"""
    proc = _run_node_esm(
        tmp_path,
        "generate_v2_econ_backup.mjs",
        v2_backup_script,
        [
            str(PWA_CRYPTO_JS),
            str(PWA_SCHEMA_JS),
            str(PWA_ECONOMICS_JS),
            str(export_summary.bundle_path),
            str(phone_backup_path),
        ],
    )
    assert proc.returncode == 0, (
        f"Node v2 backup generation failed:\nSTDOUT: {proc.stdout}\nSTDERR: {proc.stderr}"
    )
    js_result = json.loads(proc.stdout.strip())

    profile_copy = tmp_path / "target_profile.json"
    merge_code = cli_main(
        [
            "merge-backup",
            "--backup",
            str(phone_backup_path),
            "--data-dir",
            str(data_dir),
            "--target-profile",
            str(profile_copy),
        ]
    )
    assert merge_code == 0
    merge_out = json.loads(capsys.readouterr().out)
    assert merge_out["bundle_sha256"] == js_result["bundle_sha256"]
    assert merge_out["updated_count"] == 2
    assert merge_out["inserted_count"] == 1

    # Confirm exact v2 fields stored in SQLite
    reloaded_g1 = db.get_by_id(g1.id)
    assert reloaded_g1 is not None
    assert reloaded_g1.wear_count == 4
    assert reloaded_g1.last_worn_at == "2026-12-27T19:15:00Z"
    assert reloaded_g1.purchase_price_eur == pytest.approx(25.0)
    assert reloaded_g1.purchase_date == "2026-06-15"

    reloaded_g2 = db.get_by_id(g2.id)
    assert reloaded_g2 is not None
    assert reloaded_g2.wear_count == 9
    assert reloaded_g2.last_worn_at == "2026-12-27T19:20:00Z"
    assert reloaded_g2.purchase_price_eur == pytest.approx(145.55)
    assert reloaded_g2.purchase_date == "2026-11-10"

    reloaded_new = db.get_by_id(js_result["newId"])
    assert reloaded_new is not None
    assert reloaded_new.wear_count == 0
    assert reloaded_new.last_worn_at is None
    assert reloaded_new.purchase_price_eur == pytest.approx(0.0)
    assert reloaded_new.purchase_date == "2026-12-27"

    # Confirm `python -m cli.main stats` reflects all merged v2 economics values
    stats_code = cli_main(["stats", "--data-dir", str(data_dir)])
    assert stats_code == 0
    stats_payload = json.loads(capsys.readouterr().out)
    assert stats_payload["economics"] == {
        "priced_active_count": 3,
        "total_active_capital_eur": 170.55,
        "total_wears_active": 13,
        "unworn_active_count": 1,
    }


def test_pwa_target_editor_modified_profile_passes_python_merge_backup(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """Edited target_profile from target_editor.js keeps 1:1 Python SHA-256 float parity."""
    data_dir = tmp_path / "data"
    db = WardrobeDB(data_dir / "wardrobe.db")
    db.init_schema()
    media_dir = data_dir / "media_webp"
    _seed_sample_garments(db, media_dir)

    exports_dir = data_dir / "exports"
    export_summary = export_wardrobe_bundle(
        db=db,
        target_profile_path=DEFAULT_TARGET_PROFILE,
        media_webp_dir=media_dir,
        out_dir=exports_dir,
    )

    edited_backup_path = tmp_path / "wardrobe_backup_edited_profile.json"
    edit_profile_script = """
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const [cryptoPath, editorPath, srcBundlePath, dstBackupPath] = process.argv.slice(2);
const { buildSignedBundle, serializeBundleForExport } = await import(
  pathToFileURL(cryptoPath).href
);
const { updateTargetProfileRow, calculateTargetProfileMinBudgetEur } = await import(
  pathToFileURL(editorPath).href
);

const src = JSON.parse(fs.readFileSync(srcBundlePath, "utf8"));

// Edit row 0 with integer float price (25.0) and changed min/max
let editedProfile = updateTargetProfileRow(src.target_profile, 0, {
  min_qty: 8,
  max_qty: 16,
  est_unit_price_eur: 25.0,
});

// Edit row 7 (transitional outerwear) with decimal EUR price (115.5) and shifted bounds
editedProfile = updateTargetProfileRow(editedProfile, 7, {
  min_qty: 2,
  max_qty: 4,
  est_unit_price_eur: 115.5,
});

const signed = await buildSignedBundle({
  targetProfile: editedProfile,
  items: src.items,
  exportedAt: "2026-12-27T21:15:00Z",
});
fs.writeFileSync(dstBackupPath, serializeBundleForExport(signed), "utf8");
console.log(
  JSON.stringify({
    bundle_sha256: signed.bundle_sha256,
    min_budget_eur: calculateTargetProfileMinBudgetEur(editedProfile),
  }),
);
"""
    proc = _run_node_esm(
        tmp_path,
        "edit_profile_backup.mjs",
        edit_profile_script,
        [
            str(PWA_CRYPTO_JS),
            str(PWA_TARGET_EDITOR_JS),
            str(export_summary.bundle_path),
            str(edited_backup_path),
        ],
    )
    assert proc.returncode == 0, (
        "Node target_editor backup generation failed:\n"
        f"STDOUT: {proc.stdout}\nSTDERR: {proc.stderr}"
    )
    js_result = json.loads(proc.stdout.strip())

    # Direct Python API verification
    merge_summary = merge_phone_backup(db=db, backup_path=edited_backup_path)
    assert merge_summary.bundle_sha256 == js_result["bundle_sha256"]
    assert merge_summary.updated_count == 2
    assert merge_summary.inserted_count == 0

    # Full CLI merge-backup verification
    profile_copy = tmp_path / "target_profile.json"
    merge_code = cli_main(
        [
            "merge-backup",
            "--backup",
            str(edited_backup_path),
            "--data-dir",
            str(data_dir),
            "--target-profile",
            str(profile_copy),
        ]
    )
    assert merge_code == 0
    merge_out = json.loads(capsys.readouterr().out)
    assert merge_out["bundle_sha256"] == js_result["bundle_sha256"]

    # Confirm serialized JSON preserved both 25.0 and 115.5 in target_profile
    parsed_backup = json.loads(edited_backup_path.read_text(encoding="utf-8"))
    assert parsed_backup["target_profile"]["targets"][0]["min_qty"] == 8
    assert parsed_backup["target_profile"]["targets"][0]["max_qty"] == 16
    assert parsed_backup["target_profile"]["targets"][0]["est_unit_price_eur"] == pytest.approx(
        25.0
    )
    assert parsed_backup["target_profile"]["targets"][7]["min_qty"] == 2
    assert parsed_backup["target_profile"]["targets"][7]["max_qty"] == 4
    assert parsed_backup["target_profile"]["targets"][7]["est_unit_price_eur"] == pytest.approx(
        115.5
    )


def test_python_export_phone_pack_zip_unpacked_by_pwa_zip_reader(tmp_path: Path) -> None:
    """Python wardrobe_phone_pack.zip must unpack 1:1 in PWA zip_reader.js under Node 22."""
    db = WardrobeDB(tmp_path / "wardrobe.db")
    db.init_schema()
    media_dir = tmp_path / "media_webp"
    g1, g2 = _seed_sample_garments(db, media_dir)

    # Give each garment distinct realistic RIFF...WEBP bytes to confirm exact byte parity.
    webp1_bytes = b"RIFF\x1c\x00\x00\x00WEBPVP8 \x10\x00\x00\x00GARMENT_ONE_DATA"
    webp2_bytes = b"RIFF\x1c\x00\x00\x00WEBPVP8 \x10\x00\x00\x00GARMENT_TWO_DATA"
    (media_dir / f"{g1.id}.webp").write_bytes(webp1_bytes)
    (media_dir / f"{g2.id}.webp").write_bytes(webp2_bytes)

    out_dir = tmp_path / "exports"
    summary = export_wardrobe_bundle(
        db=db,
        target_profile_path=DEFAULT_TARGET_PROFILE,
        media_webp_dir=media_dir,
        out_dir=out_dir,
    )
    assert summary.pack_zip_path.is_file()

    unpack_script = """
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const [zipReaderPath, zipPath] = process.argv.slice(2);
const { extractPhonePackZip } = await import(pathToFileURL(zipReaderPath).href);
const rawBuffer = fs.readFileSync(zipPath);
const arrayBuffer = rawBuffer.buffer.slice(
  rawBuffer.byteOffset,
  rawBuffer.byteOffset + rawBuffer.byteLength,
);
const extracted = await extractPhonePackZip(arrayBuffer);
const mediaBase64 = {};
for (const entry of extracted.mediaEntries) {
  mediaBase64[entry.id] = Buffer.from(entry.bytes).toString("base64");
}
console.log(
  JSON.stringify({
    computedSha256: extracted.computedSha256,
    itemCount: extracted.bundle.items.length,
    missingMediaIds: extracted.missingMediaIds,
    orphanMediaFiles: extracted.orphanMediaFiles,
    mediaBase64,
  }),
);
"""
    proc = _run_node_esm(
        tmp_path,
        "unpack_phone_pack.mjs",
        unpack_script,
        [str(PWA_ZIP_READER_JS), str(summary.pack_zip_path)],
    )
    assert proc.returncode == 0, (
        "Node zip_reader.js extraction failed:\n"
        f"STDOUT: {proc.stdout}\nSTDERR: {proc.stderr}"
    )

    result = json.loads(proc.stdout.strip())
    assert result["computedSha256"] == summary.bundle_sha256
    assert result["itemCount"] == 2
    assert result["missingMediaIds"] == []
    assert result["orphanMediaFiles"] == []

    assert base64.b64decode(result["mediaBase64"][g1.id]) == webp1_bytes
    assert base64.b64decode(result["mediaBase64"][g2.id]) == webp2_bytes


def test_e2e_multi_batch_zip_round_trip_preserves_profile_client_state_media_and_float_parity(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """Full E2E multi-batch sync: Batch 1 ZIP -> Phone edits + v2 + WebP -> merge -> Batch 2 ZIP."""
    data_dir = tmp_path / "data"
    media_dir = data_dir / "media_webp"
    profile_path = tmp_path / "target_profile.json"
    profile_path.write_bytes(DEFAULT_TARGET_PROFILE.read_bytes())

    db = WardrobeDB(data_dir / "wardrobe.db")
    db.init_schema()
    media_dir.mkdir(parents=True, exist_ok=True)

    # Batch 1: seed item with edge-case Python floats (ai_confidence=1e-5, price=1_000_000.0)
    sha1 = "a1" * 32
    g1 = Garment(
        id=sha1[:16],
        file_sha256=sha1,
        image_rel_path=f"media_webp/{sha1[:16]}.webp",
        category="outerwear",
        season="winter",
        color_primary="black",
        style="smart_casual",
        status="active",
        review_state="needs_review",
        review_reason="low_confidence",
        ai_confidence=1e-5,
        notes="Batch 1 екстремни float стойности",
        purchase_price_eur=1_000_000.0,
        purchase_date="2026-01-15",
        wear_count=2,
        last_worn_at="2026-12-20T09:00:00Z",
        created_at="2026-01-15T09:00:00Z",
        updated_at="2026-12-20T09:00:00Z",
    )
    g1_webp = b"RIFF\x18\x00\x00\x00WEBPVP8 \x0c\x00\x00\x00BATCH1_ITEM1"
    db.insert_garment_idempotent(g1)
    (media_dir / f"{g1.id}.webp").write_bytes(g1_webp)

    batch1_export = export_wardrobe_bundle(
        db=db,
        target_profile_path=profile_path,
        media_webp_dir=media_dir,
        out_dir=data_dir / "exports_batch1",
    )

    # Phone unpacks Batch 1 ZIP, edits target_profile, adds v2 client_state + new phone camera WebP
    phone_sha = "c3" * 32
    phone_id = phone_sha[:16]
    phone_webp = b"RIFF\x1a\x00\x00\x00WEBPVP8 \x0e\x00\x00\x00PHONE_NEW_SHOT"
    master_backup_zip = tmp_path / "wardrobe_master_backup_20261228.zip"

    phone_script = """
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const [
  zipReaderPath,
  zipWriterPath,
  cryptoPath,
  schemaPath,
  editorPath,
  b1ZipPath,
  outZipPath,
  phoneSha,
  phoneWebpB64,
] = process.argv.slice(2);
const { extractPhonePackZip } = await import(pathToFileURL(zipReaderPath).href);
const { buildStoredZip } = await import(pathToFileURL(zipWriterPath).href);
const { buildSignedBundle, serializeBundleForExport } = await import(
  pathToFileURL(cryptoPath).href
);
const { createPhoneGarment } = await import(pathToFileURL(schemaPath).href);
const { updateTargetProfileRow } = await import(pathToFileURL(editorPath).href);

const raw = fs.readFileSync(b1ZipPath);
const extracted = await extractPhonePackZip(raw);

// Edit target_profile on phone
const editedProfile = updateTargetProfileRow(extracted.bundle.target_profile, 0, {
  min_qty: 9,
  max_qty: 15,
  est_unit_price_eur: 27.5,
});

// Add new garment captured on phone camera
const phoneId = phoneSha.slice(0, 16);
const phoneItem = createPhoneGarment({
  id: phoneId,
  file_sha256: phoneSha,
  image_rel_path: `media_webp/${phoneId}.webp`,
  category: "tshirt",
  season: "all_season",
  color_primary: "white",
  style: "casual",
  notes: "Заснета на телефон (E2E)",
  purchase_price_eur: 24.0,
  purchase_date: "2026-12-28",
  now: "2026-12-28T11:00:00Z",
});

// Populate all 4 v2 client_state keys
const clientState = {
  laundry_state: {
    items: {
      [phoneId]: { wears_since_wash: 1, in_laundry: true, marked_at: "2026-12-28T11:05:00Z" },
    },
  },
  saved_outfits: [
    {
      id: "outfit_e2e_1",
      name: "Капсула E2E",
      occasion: "casual",
      garment_ids: [extracted.bundle.items[0].id, phoneId],
      signature: [extracted.bundle.items[0].id, phoneId].sort().join("|"),
      created_at: "2026-12-28T11:06:00Z",
    },
  ],
  savings_budget_state: {
    annual_budget_eur: 850.0,
    saved_events: [
      {
        id: "save_e2e_1",
        timestamp: "2026-12-28T11:07:00Z",
        category: "shoes",
        season: "winter",
        color_primary: "brown",
        price_eur: 110.0,
        verdict: "STOP",
        note: "Спестена импулсивна покупка",
      },
    ],
  },
  active_packing_list: {
    options: {
      days: 5,
      climate: "cold",
      trip_type: "business",
      include_rain_layer: true,
      include_laundry: false,
    },
    items: [
      {
        garment_id: extracted.bundle.items[0].id,
        slot_label: "Връхна дреха",
        transit_wear: true,
      },
    ],
    checked_ids: [extracted.bundle.items[0].id],
    cohesion_score_pct: 92,
    missing_slots: [],
    excluded_unavailable: [],
    excluded_laundry: [],
    generated_at: "2026-12-28T11:08:00Z",
  },
};

const signed = await buildSignedBundle({
  targetProfile: editedProfile,
  items: [...extracted.bundle.items, phoneItem],
  exportedAt: "2026-12-28T11:10:00Z",
  clientState,
});

const phoneWebpBytes = new Uint8Array(Buffer.from(phoneWebpB64, "base64"));
const zipBytes = buildStoredZip([
  {
    name: "wardrobe_bundle.json",
    bytes: new TextEncoder().encode(serializeBundleForExport(signed)),
  },
  { name: `media_webp/${phoneId}.webp`, bytes: phoneWebpBytes },
]);
fs.writeFileSync(outZipPath, zipBytes);
console.log(
  JSON.stringify({
    sha256: signed.bundle_sha256,
    b1Sha256: extracted.computedSha256,
    clientState,
  }),
);
"""
    p1 = _run_node_esm(
        tmp_path,
        "e2e_phone_step.mjs",
        phone_script,
        [
            str(PWA_ZIP_READER_JS),
            str(PWA_ZIP_WRITER_JS),
            str(PWA_CRYPTO_JS),
            str(PWA_SCHEMA_JS),
            str(PWA_TARGET_EDITOR_JS),
            str(batch1_export.pack_zip_path),
            str(master_backup_zip),
            phone_sha,
            base64.b64encode(phone_webp).decode("ascii"),
        ],
    )
    assert p1.returncode == 0, f"Phone E2E step failed:\n{p1.stdout}\n{p1.stderr}"
    p1_out = json.loads(p1.stdout.strip())
    assert p1_out["b1Sha256"] == batch1_export.bundle_sha256

    # PC merges phone Master Backup ZIP
    merge_rc = cli_main(
        [
            "merge-backup",
            "--backup",
            str(master_backup_zip),
            "--data-dir",
            str(data_dir),
            "--target-profile",
            str(profile_path),
        ]
    )
    assert merge_rc == 0
    merge_report = json.loads(capsys.readouterr().out)
    assert merge_report["bundle_sha256"] == p1_out["sha256"]
    assert merge_report["target_profile_updated"] is True
    assert merge_report["imported_media_count"] == 1

    # Batch 2: add another PC photo & export fresh wardrobe_phone_pack.zip
    sha2 = "d4" * 32
    g2 = Garment(
        id=sha2[:16],
        file_sha256=sha2,
        image_rel_path=f"media_webp/{sha2[:16]}.webp",
        category="jeans_pants",
        season="all_season",
        color_primary="denim",
        style="casual",
        status="active",
        review_state="ok",
        review_reason=None,
        ai_confidence=0.96,
        notes="Batch 2 нова PC снимка",
        purchase_price_eur=75.0,
        purchase_date="2026-12-28",
        wear_count=0,
        last_worn_at=None,
        created_at="2026-12-28T12:00:00Z",
        updated_at="2026-12-28T12:00:00Z",
    )
    g2_webp = b"RIFF\x18\x00\x00\x00WEBPVP8 \x0c\x00\x00\x00BATCH2_ITEM2"
    db.insert_garment_idempotent(g2)
    (media_dir / f"{g2.id}.webp").write_bytes(g2_webp)

    batch2_export = export_wardrobe_bundle(
        db=db,
        target_profile_path=profile_path,
        media_webp_dir=media_dir,
        out_dir=data_dir / "exports_batch2",
    )

    # Phone unpacks Batch 2 ZIP and verifies everything survived end-to-end
    verify_script = """
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const [zipReaderPath, b2ZipPath] = process.argv.slice(2);
const { extractPhonePackZip } = await import(pathToFileURL(zipReaderPath).href);
const raw = fs.readFileSync(b2ZipPath);
const extracted = await extractPhonePackZip(raw);
const media = {};
for (const m of extracted.mediaEntries) {
  media[m.id] = Buffer.from(m.bytes).toString("base64");
}
console.log(JSON.stringify({
  computedSha256: extracted.computedSha256,
  targetRow0: extracted.bundle.target_profile.targets[0],
  clientState: extracted.bundle.client_state,
  itemIds: extracted.bundle.items.map((i) => i.id).sort(),
  missingMediaIds: extracted.missingMediaIds,
  media,
}));
"""
    p2 = _run_node_esm(
        tmp_path,
        "e2e_verify_batch2.mjs",
        verify_script,
        [str(PWA_ZIP_READER_JS), str(batch2_export.pack_zip_path)],
    )
    assert p2.returncode == 0, f"Batch 2 verify failed:\n{p2.stdout}\n{p2.stderr}"
    p2_out = json.loads(p2.stdout.strip())

    # 1) Edited target_profile preserved
    assert p2_out["targetRow0"]["min_qty"] == 9
    assert p2_out["targetRow0"]["max_qty"] == 15
    assert p2_out["targetRow0"]["est_unit_price_eur"] == pytest.approx(27.5)

    # 2) All 4 v2 client_state fields preserved
    assert p2_out["clientState"] == p1_out["clientState"]

    # 3) Phone WebP photo + both PC WebP photos present byte-for-byte
    assert p2_out["missingMediaIds"] == []
    assert p2_out["itemIds"] == sorted([g1.id, phone_id, g2.id])
    assert base64.b64decode(p2_out["media"][g1.id]) == g1_webp
    assert base64.b64decode(p2_out["media"][phone_id]) == phone_webp
    assert base64.b64decode(p2_out["media"][g2.id]) == g2_webp

    # 4) SHA-256 parity valid with 1e-5 and 1_000_000.0 EUR
    assert p2_out["computedSha256"] == batch2_export.bundle_sha256
