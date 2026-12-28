import assert from "node:assert/strict";
import test from "node:test";

import {
  buildMasterBackupZipFilename,
  exportMasterBackupZip,
  importPcBundleText,
  importPhonePackZip,
  restoreMasterBackupFile,
} from "../js/backup.js";
import { buildSignedBundle, serializeBundleForExport } from "../js/crypto.js";
import { LAUNDRY_META_KEY } from "../js/laundry.js";
import { SAVED_OUTFITS_META_KEY } from "../js/outfit_advisor.js";
import { PACKING_META_KEY } from "../js/packing.js";
import { SAVINGS_BUDGET_META_KEY } from "../js/savings_budget.js";
import { cloneDefaultTargetProfile, createPhoneGarment } from "../js/schema.js";
import { extractPhonePackZip, parseZipArchive } from "../js/zip_reader.js";
import { ZipWriteError, buildStoredZip } from "../js/zip_writer.js";

function makeFakeWebp(payloadTag = "TEST") {
  const tagBytes = new TextEncoder().encode(payloadTag);
  const bytes = new Uint8Array(12 + tagBytes.byteLength);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  bytes.set([0x10, 0x00, 0x00, 0x00], 4);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  bytes.set(tagBytes, 12);
  return bytes;
}

function createMockStorage({ garments = [], media = {}, meta = {} } = {}) {
  let storedGarments = [...garments];
  const storedMedia = new Map(Object.entries(media));
  const storedMeta = new Map(Object.entries(meta));
  if (!storedMeta.has("target_profile")) {
    storedMeta.set("target_profile", cloneDefaultTargetProfile());
  }

  return {
    async getAllGarments() {
      return [...storedGarments];
    },
    async getTargetProfile() {
      return storedMeta.get("target_profile");
    },
    async getMeta(key) {
      return storedMeta.has(key) ? storedMeta.get(key) : null;
    },
    async setMeta(key, value) {
      storedMeta.set(key, value);
    },
    async deleteMeta(key) {
      storedMeta.delete(key);
    },
    async getMediaBlob(relPath) {
      return storedMedia.get(relPath) || null;
    },
    async replaceAllFromBundle({ targetProfile, items, importTimestamp }) {
      storedGarments = [...items];
      storedMeta.set("target_profile", targetProfile);
      if (importTimestamp) {
        storedMeta.set("last_import_at", importTimestamp);
      }
      return { itemCount: items.length, targetCount: targetProfile.targets.length };
    },
    async putMediaBatch(records) {
      for (const rec of records) {
        storedMedia.set(rec.image_rel_path, rec.blob);
      }
      return records.length;
    },
    _dump() {
      return {
        garments: storedGarments,
        mediaKeys: Array.from(storedMedia.keys()).sort(),
        meta: Object.fromEntries(storedMeta.entries()),
      };
    },
  };
}

test("buildStoredZip round-trips 1:1 with extractPhonePackZip including WebP and client_state", async () => {
  const sha1 = "11".repeat(32);
  const id1 = sha1.slice(0, 16);
  const item = createPhoneGarment({
    id: id1,
    file_sha256: sha1,
    image_rel_path: `media_webp/${id1}.webp`,
    category: "outerwear",
    season: "transitional",
    color_primary: "olive",
    style: "casual",
    notes: "Яке тест ZIP writer",
    purchase_price_eur: 99.5,
    now: "2026-12-28T12:00:00Z",
  });
  const clientState = {
    laundry_state: { items: { [id1]: { wears_since_wash: 2, in_laundry: true, marked_at: "2026-12-28T12:00:00Z" } } },
    saved_outfits: [
      {
        id: "outfit_1",
        name: "Офис тест",
        occasion: "office",
        garment_ids: [id1],
        signature: id1,
        created_at: "2026-12-28T12:00:00Z",
      },
    ],
    savings_budget_state: { annual_budget_eur: 500, saved_events: [] },
    active_packing_list: {
      options: { days: 3, climate: "mild", trip_type: "city", include_rain_layer: false, include_laundry: false },
      items: [{ garment_id: id1, slot_label: "Връхна дреха", transit_wear: true }],
      checked_ids: [id1],
      cohesion_score_pct: 90,
      missing_slots: [],
      excluded_unavailable: [],
      excluded_laundry: [],
      generated_at: "2026-12-28T12:00:00Z",
    },
  };

  const bundle = await buildSignedBundle({
    targetProfile: cloneDefaultTargetProfile(),
    items: [item],
    exportedAt: "2026-12-28T12:05:00Z",
    clientState,
  });
  const webpBytes = makeFakeWebp("WRITER_WEBP_1");
  const zipBytes = buildStoredZip([
    { name: "wardrobe_bundle.json", bytes: new TextEncoder().encode(serializeBundleForExport(bundle)) },
    { name: `media_webp/${id1}.webp`, bytes: webpBytes },
  ]);

  const extracted = await extractPhonePackZip(zipBytes);
  assert.equal(extracted.computedSha256, bundle.bundle_sha256);
  assert.deepEqual(extracted.missingMediaIds, []);
  assert.deepEqual(extracted.orphanMediaFiles, []);
  assert.deepEqual(extracted.mediaEntries[0].bytes, webpBytes);
  assert.deepEqual(extracted.bundle.client_state, clientState);
});

test("buildStoredZip supports UTF-8 entry filenames and sets UTF-8 bit 11 (0x0800)", async () => {
  const payload = new TextEncoder().encode("Здравей свят €");
  const zipBytes = buildStoredZip([{ name: "папка/гардероб_описание.txt", bytes: payload }]);

  const lfhFlags = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength).getUint16(6, true);
  assert.equal(lfhFlags & 0x0800, 0x0800);

  const parsed = await parseZipArchive(zipBytes);
  const entry = parsed.get("папка/гардероб_описание.txt");
  assert.ok(entry);
  assert.deepEqual(entry.bytes, payload);
});

test("buildStoredZip rejects empty input, duplicate names, and zip-slip paths fail-closed", () => {
  const data = new Uint8Array([1, 2, 3]);

  assert.throws(() => buildStoredZip([]), ZipWriteError);
  assert.throws(() => buildStoredZip(null), ZipWriteError);
  assert.throws(
    () =>
      buildStoredZip([
        { name: "wardrobe_bundle.json", bytes: data },
        { name: "wardrobe_bundle.json", bytes: data },
      ]),
    ZipWriteError,
  );

  for (const evilPath of [
    "",
    "../secret.txt",
    "media_webp/../../evil.webp",
    "/etc/passwd",
    "media_webp\\windows.webp",
    "C:/evil.webp",
    "dir/",
    "a\x00b.txt",
    "a//b.txt",
    "./relative.txt",
  ]) {
    assert.throws(
      () => buildStoredZip([{ name: evilPath, bytes: data }]),
      ZipWriteError,
      `Expected ZipWriteError for path: ${JSON.stringify(evilPath)}`,
    );
  }
});

test("exportMasterBackupZip + restoreMasterBackupFile preserve media and v2 client_state; legacy import preserves local v2 keys", async () => {
  const sha1 = "22".repeat(32);
  const id1 = sha1.slice(0, 16);
  const g1 = createPhoneGarment({
    id: id1,
    file_sha256: sha1,
    image_rel_path: `media_webp/${id1}.webp`,
    category: "tshirt",
    season: "all_season",
    color_primary: "black",
    style: "casual",
    purchase_price_eur: 25.0,
    now: "2026-12-28T10:00:00Z",
  });
  const webpBytes = makeFakeWebp("MASTER_ZIP_PHOTO");
  const laundryState = {
    items: { [id1]: { wears_since_wash: 1, in_laundry: true, marked_at: "2026-12-28T10:00:00Z" } },
  };
  const savedOutfits = [
    {
      id: "outfit_20261228",
      name: "Ежедневна визия",
      occasion: "casual",
      garment_ids: [id1],
      signature: id1,
      created_at: "2026-12-28T10:00:00Z",
    },
  ];
  const savingsState = {
    annual_budget_eur: 700,
    saved_events: [
      {
        id: "save_1",
        timestamp: "2026-12-28T10:00:00Z",
        category: "tshirt",
        season: "all_season",
        color_primary: "black",
        price_eur: 30,
        verdict: "STOP",
        note: "Излишна дублираща тениска",
      },
    ],
  };
  const packingState = {
    options: { days: 4, climate: "warm", trip_type: "city", include_rain_layer: false, include_laundry: false },
    items: [{ garment_id: id1, slot_label: "Тениски", transit_wear: false }],
    checked_ids: [id1],
    cohesion_score_pct: 88,
    missing_slots: [],
    excluded_unavailable: [],
    excluded_laundry: [],
    generated_at: "2026-12-28T10:00:00Z",
  };

  const sourceDb = createMockStorage({
    garments: [g1],
    media: { [`media_webp/${id1}.webp`]: new Blob([webpBytes], { type: "image/webp" }) },
    meta: {
      [LAUNDRY_META_KEY]: laundryState,
      [SAVED_OUTFITS_META_KEY]: savedOutfits,
      [SAVINGS_BUDGET_META_KEY]: savingsState,
      [PACKING_META_KEY]: packingState,
    },
  });

  const nowDate = new Date("2026-12-28T15:30:00Z");
  const backup = await exportMasterBackupZip(sourceDb, nowDate);
  assert.equal(backup.filename, buildMasterBackupZipFilename(nowDate));
  assert.equal(backup.filename, "wardrobe_master_backup_20261228.zip");
  assert.equal(backup.itemCount, 1);
  assert.equal(backup.mediaCount, 1);
  assert.equal(sourceDb._dump().meta.last_backup_at, "2026-12-28T15:30:00Z");

  // Restore into a fresh empty DB
  const targetDb = createMockStorage();
  const restoreResult = await restoreMasterBackupFile(targetDb, backup.blob);
  assert.equal(restoreResult.format, "zip");
  assert.equal(restoreResult.itemCount, 1);
  assert.equal(restoreResult.mediaLoadedCount, 1);
  assert.equal(restoreResult.clientStateRestored, true);

  const restoredDump = targetDb._dump();
  assert.deepEqual(restoredDump.mediaKeys, [`media_webp/${id1}.webp`]);
  assert.deepEqual(restoredDump.meta[LAUNDRY_META_KEY], laundryState);
  assert.deepEqual(restoredDump.meta[SAVED_OUTFITS_META_KEY], savedOutfits);
  assert.deepEqual(restoredDump.meta[SAVINGS_BUDGET_META_KEY], savingsState);
  assert.deepEqual(restoredDump.meta[PACKING_META_KEY], packingState);

  // Import a LEGACY PC export (without client_state) -> local v2 keys MUST be preserved
  const legacyBundle = await buildSignedBundle({
    targetProfile: cloneDefaultTargetProfile(),
    items: [g1],
    exportedAt: "2026-12-28T16:00:00Z",
  });
  assert.equal("client_state" in legacyBundle, false);
  const legacyJson = serializeBundleForExport(legacyBundle);
  const legacyResult = await importPcBundleText(legacyJson, targetDb);
  assert.equal(legacyResult.clientStateRestored, false);

  const afterLegacyDump = targetDb._dump();
  assert.deepEqual(afterLegacyDump.meta[LAUNDRY_META_KEY], laundryState);
  assert.deepEqual(afterLegacyDump.meta[SAVED_OUTFITS_META_KEY], savedOutfits);
  assert.deepEqual(afterLegacyDump.meta[SAVINGS_BUDGET_META_KEY], savingsState);
  assert.deepEqual(afterLegacyDump.meta[PACKING_META_KEY], packingState);

  // Same guarantee for importPhonePackZip on a legacy ZIP without client_state
  const legacyZip = buildStoredZip([
    { name: "wardrobe_bundle.json", bytes: new TextEncoder().encode(legacyJson) },
    { name: `media_webp/${id1}.webp`, bytes: webpBytes },
  ]);
  const legacyZipResult = await importPhonePackZip(targetDb, legacyZip);
  assert.equal(legacyZipResult.clientStateRestored, false);
  assert.deepEqual(targetDb._dump().meta[SAVINGS_BUDGET_META_KEY], savingsState);
});
