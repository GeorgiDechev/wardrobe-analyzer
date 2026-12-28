import assert from "node:assert/strict";
import test from "node:test";

import {
  BackupError,
  checkUnsyncedLocalChanges,
  importPcBundleText,
  restoreMasterBackupText,
} from "../js/backup.js";
import {
  ChecksumMismatchError,
  buildSignedBundle,
  canonicalStringify,
  computeBundleSha256,
  formatNumberForJson,
  serializeBundleForExport,
  verifyBundleIntegrity,
} from "../js/crypto.js";
import {
  DEFAULT_TARGET_PROFILE,
  MAX_PRICE_EUR,
  SchemaValidationError,
  cloneDefaultTargetProfile,
  createPhoneGarment,
  formatLocalIsoDate,
  isValidIsoDateOnly,
  validateClientState,
  validateGarment,
  validateTargetProfileEntry,
} from "../js/schema.js";
import { sortInventoryGarments } from "../js/ui/inventory_view.js";

function sampleGarment(overrides = {}) {
  const sha = "a".repeat(64);
  return {
    id: sha.slice(0, 16),
    file_sha256: sha,
    image_rel_path: `media_webp/${sha.slice(0, 16)}.webp`,
    category: "tshirt",
    season: "all_season",
    color_primary: "navy",
    style: "casual",
    status: "active",
    review_state: "ok",
    review_reason: null,
    ai_confidence: 1.0,
    notes: "Тениска памук €20",
    purchase_price_eur: 25.0,
    purchase_date: "2026-06-15",
    wear_count: 12,
    last_worn_at: "2026-12-20T08:00:00Z",
    created_at: "2026-06-15T10:00:00Z",
    updated_at: "2026-12-20T08:00:00Z",
    ...overrides,
  };
}

test("canonicalStringify sorts keys recursively, preserves UTF-8, and formats Python floats", () => {
  const input = {
    z_key: 1,
    est_unit_price_eur: 20,
    ai_confidence: 1,
    purchase_price_eur: 49.5,
    wear_count: 5,
    a_nested: {
      b: "България €",
      a: null,
    },
  };
  const serialized = canonicalStringify(input);
  assert.equal(
    serialized,
    '{"a_nested":{"a":null,"b":"България €"},"ai_confidence":1.0,"est_unit_price_eur":20.0,"purchase_price_eur":49.5,"wear_count":5,"z_key":1}',
  );
});

test("computeBundleSha256 is invariant to object key insertion order", async () => {
  const profileA = cloneDefaultTargetProfile();
  const profileB = {
    targets: profileA.targets.map((t) => ({
      season: t.season,
      max_qty: t.max_qty,
      min_qty: t.min_qty,
      ideal_qty: t.ideal_qty,
      est_unit_price_eur: t.est_unit_price_eur,
      category: t.category,
    })),
    currency: profileA.currency,
    profile_name: profileA.profile_name,
    schema_version: profileA.schema_version,
  };

  const itemA = sampleGarment();
  const itemB = {
    updated_at: itemA.updated_at,
    created_at: itemA.created_at,
    last_worn_at: itemA.last_worn_at,
    wear_count: itemA.wear_count,
    purchase_date: itemA.purchase_date,
    purchase_price_eur: itemA.purchase_price_eur,
    notes: itemA.notes,
    ai_confidence: itemA.ai_confidence,
    review_reason: itemA.review_reason,
    review_state: itemA.review_state,
    status: itemA.status,
    style: itemA.style,
    color_primary: itemA.color_primary,
    season: itemA.season,
    category: itemA.category,
    image_rel_path: itemA.image_rel_path,
    file_sha256: itemA.file_sha256,
    id: itemA.id,
  };

  const hashA = await computeBundleSha256(profileA, [itemA]);
  const hashB = await computeBundleSha256(profileB, [itemB]);
  assert.equal(hashA.length, 64);
  assert.equal(hashA, hashB);
});

test("buildSignedBundle + verifyBundleIntegrity round-trip preserves all 4 v2 fields", async () => {
  const item = sampleGarment();
  const bundle = await buildSignedBundle({
    targetProfile: DEFAULT_TARGET_PROFILE,
    items: [item],
    exportedAt: "2026-12-27T12:00:00Z",
  });

  const exportedText = serializeBundleForExport(bundle);
  assert.match(exportedText, /"est_unit_price_eur": 20\.0/);
  assert.match(exportedText, /"purchase_price_eur": 25\.0/);
  assert.match(exportedText, /"ai_confidence": 1\.0/);

  const reparsed = JSON.parse(exportedText);
  const { bundle: verified, computedSha256 } = await verifyBundleIntegrity(reparsed);
  assert.equal(computedSha256, bundle.bundle_sha256);
  assert.equal(verified.items[0].purchase_price_eur, 25);
  assert.equal(verified.items[0].purchase_date, "2026-06-15");
  assert.equal(verified.items[0].wear_count, 12);
  assert.equal(verified.items[0].last_worn_at, "2026-12-20T08:00:00Z");
});

test("Fail-closed: 1-character tamper in payload is rejected with ChecksumMismatchError", async () => {
  const bundle = await buildSignedBundle({
    targetProfile: DEFAULT_TARGET_PROFILE,
    items: [sampleGarment()],
  });
  const tampered = structuredClone(bundle);
  tampered.items[0].notes = `${tampered.items[0].notes}!`;

  await assert.rejects(() => verifyBundleIntegrity(tampered), ChecksumMismatchError);
});

test("Fail-closed: invalid status, category, unknown extra keys, or non-EUR currency are rejected", async () => {
  assert.throws(
    () => validateGarment(sampleGarment({ status: "sold" })),
    SchemaValidationError,
  );
  assert.throws(
    () => validateGarment(sampleGarment({ category: "hat" })),
    SchemaValidationError,
  );
  assert.throws(
    () => validateGarment({ ...sampleGarment(), unexpected_extra_field: true }),
    SchemaValidationError,
  );

  const bundle = await buildSignedBundle({
    targetProfile: DEFAULT_TARGET_PROFILE,
    items: [createPhoneGarment({
      id: "1234567890abcdef",
      file_sha256: "1234567890abcdef".repeat(4),
      image_rel_path: "media_webp/1234567890abcdef.webp",
      category: "shoes",
      season: "winter",
      color_primary: "Brown",
      style: "smart_casual",
    })],
  });
  assert.equal(bundle.items[0].color_primary, "brown");

  const usdBundle = structuredClone(bundle);
  usdBundle.currency = "USD";
  await assert.rejects(() => verifyBundleIntegrity(usdBundle), SchemaValidationError);
});

test("Fail-closed import/restore never mutates storage when JSON or SHA-256 is invalid", async () => {
  let replaceCalled = false;
  const mockStorage = {
    async replaceAllFromBundle() {
      replaceCalled = true;
      return { itemCount: 0, targetCount: 0 };
    },
  };

  // 1) Corrupted JSON syntax
  await assert.rejects(() => importPcBundleText("{broken json", mockStorage), BackupError);
  assert.equal(replaceCalled, false);

  // 2) Tampered checksum
  const validBundle = await buildSignedBundle({
    targetProfile: DEFAULT_TARGET_PROFILE,
    items: [sampleGarment()],
  });
  validBundle.items[0].status = "declutter";
  await assert.rejects(
    () => restoreMasterBackupText(JSON.stringify(validBundle), mockStorage),
    ChecksumMismatchError,
  );
  assert.equal(replaceCalled, false);
});

test("formatNumberForJson matches Python json.dumps(float) across edge cases without invalid '1e+21.0'", () => {
  assert.equal(formatNumberForJson(0.0, true), "0.0");
  assert.equal(formatNumberForJson(-0.0, true), "-0.0");
  assert.equal(formatNumberForJson(1e-5, true), "1e-05");
  assert.equal(formatNumberForJson(1e-6, true), "1e-06");
  assert.equal(formatNumberForJson(1e16, true), "1e+16");
  assert.equal(formatNumberForJson(1e21, true), "1e+21");
  assert.equal(formatNumberForJson(12.5, true), "12.5");
  assert.equal(formatNumberForJson(1000000.0, true), "1000000.0");

  const payload = canonicalStringify({
    purchase_price_eur: 1e21,
    est_unit_price_eur: 1000000,
    ai_confidence: 1e-5,
  });
  assert.equal(
    payload,
    '{"ai_confidence":1e-05,"est_unit_price_eur":1000000.0,"purchase_price_eur":1e+21}',
  );
  assert.doesNotThrow(() => JSON.parse(payload));
});

test("MAX_PRICE_EUR cap rejects prices above 1,000,000 EUR and validateClientState forbids unknown keys", async () => {
  assert.equal(MAX_PRICE_EUR, 1_000_000.0);
  assert.doesNotThrow(() => validateGarment(sampleGarment({ purchase_price_eur: MAX_PRICE_EUR })));
  assert.throws(
    () => validateGarment(sampleGarment({ purchase_price_eur: MAX_PRICE_EUR + 0.01 })),
    SchemaValidationError,
  );
  assert.throws(
    () =>
      validateTargetProfileEntry({
        category: "outerwear",
        season: "winter",
        min_qty: 1,
        ideal_qty: 2,
        max_qty: 3,
        est_unit_price_eur: MAX_PRICE_EUR + 1,
      }),
    SchemaValidationError,
  );

  // client_state rejects unknown keys and non-finite values, and does NOT change bundle_sha256
  assert.throws(
    () => validateClientState({ laundry_state: { items: {} }, rogue_key: 1 }),
    SchemaValidationError,
  );
  assert.throws(
    () => validateClientState({ savings_budget_state: { annual_budget_eur: Number.NaN } }),
    SchemaValidationError,
  );

  const item = sampleGarment();
  const baseBundle = await buildSignedBundle({
    targetProfile: DEFAULT_TARGET_PROFILE,
    items: [item],
    exportedAt: "2026-12-28T12:00:00Z",
  });
  const withClientState = await buildSignedBundle({
    targetProfile: DEFAULT_TARGET_PROFILE,
    items: [item],
    exportedAt: "2026-12-28T12:00:00Z",
    clientState: { laundry_state: { items: {} }, saved_outfits: [] },
  });
  assert.equal(withClientState.bundle_sha256, baseBundle.bundle_sha256);
});

test("checkUnsyncedLocalChanges handles demo mode, clean state, modified items, and local-only camera items", () => {
  const g1 = sampleGarment({ id: "aaaaaaaaaaaaaaaa", updated_at: "2026-12-28T10:00:00Z" });
  const g2 = sampleGarment({
    id: "bbbbbbbbbbbbbbbb",
    file_sha256: "b".repeat(64),
    updated_at: "2026-12-28T12:30:00Z",
  });

  // Demo mode always safe
  assert.deepEqual(
    checkUnsyncedLocalChanges([g1, g2], [], "2026-12-20T00:00:00Z", true),
    { hasUnsynced: false, modifiedCount: 0, localOnlyCount: 0 },
  );

  // Empty wardrobe always safe
  assert.deepEqual(
    checkUnsyncedLocalChanges([], [g1], null, false),
    { hasUnsynced: false, modifiedCount: 0, localOnlyCount: 0 },
  );

  // Clean synced state
  assert.deepEqual(
    checkUnsyncedLocalChanges([g1], [g1], "2026-12-28T11:00:00Z", false),
    { hasUnsynced: false, modifiedCount: 0, localOnlyCount: 0 },
  );

  // Modified item after lastBackupAt
  assert.deepEqual(
    checkUnsyncedLocalChanges([g1, g2], [g1, g2], "2026-12-28T11:00:00Z", false),
    { hasUnsynced: true, modifiedCount: 1, localOnlyCount: 0 },
  );

  // Local-only camera item + never backed up
  assert.deepEqual(
    checkUnsyncedLocalChanges([g1, g2], [g1], null, false),
    { hasUnsynced: true, modifiedCount: 2, localOnlyCount: 1 },
  );
});

test("isValidIsoDateOnly and validateGarment enforce strict calendar dates including leap years", () => {
  assert.equal(isValidIsoDateOnly("2026-12-28"), true);
  assert.equal(isValidIsoDateOnly("2024-02-29"), true);
  assert.equal(isValidIsoDateOnly("2026-02-29"), false);
  assert.equal(isValidIsoDateOnly("2026-04-31"), false);
  assert.equal(isValidIsoDateOnly("2026-13-01"), false);
  assert.equal(isValidIsoDateOnly("not-a-date"), false);
  assert.equal(isValidIsoDateOnly("2026-12-28T10:00:00Z"), false);
  assert.equal(isValidIsoDateOnly(""), false);

  assert.throws(
    () => validateGarment(sampleGarment({ purchase_date: "2026-02-29" })),
    SchemaValidationError,
  );
  assert.equal(validateGarment(sampleGarment({ purchase_date: "2024-02-29" })).purchase_date, "2024-02-29");
  assert.equal(validateGarment(sampleGarment({ purchase_date: "" })).purchase_date, null);
  assert.equal(formatLocalIsoDate("2026-05-10"), "2026-05-10");
  assert.match(formatLocalIsoDate(new Date("2026-12-28T12:00:00Z")), /^\d{4}-\d{2}-\d{2}$/);
  assert.throws(() => formatLocalIsoDate("bad-timestamp"), SchemaValidationError);
});

test("sortInventoryGarments sorts deterministically by recent, cpw_desc, and wears_asc", () => {
  const gCheap = sampleGarment({
    id: "aaaaaaaaaaaaaaaa",
    updated_at: "2026-12-01T10:00:00Z",
    purchase_price_eur: 20,
    wear_count: 10, // CPW 2.00
    last_worn_at: "2026-12-10T10:00:00Z",
  });
  const gExpensive = sampleGarment({
    id: "bbbbbbbbbbbbbbbb",
    file_sha256: "b".repeat(64),
    updated_at: "2026-12-15T10:00:00Z",
    purchase_price_eur: 100,
    wear_count: 2, // CPW 50.00
    last_worn_at: "2026-12-05T10:00:00Z",
  });
  const gUnpriced = sampleGarment({
    id: "cccccccccccccccc",
    file_sha256: "c".repeat(64),
    updated_at: "2026-12-20T10:00:00Z",
    purchase_price_eur: null,
    wear_count: 0,
    last_worn_at: null,
  });

  const list = [gCheap, gExpensive, gUnpriced];
  assert.deepEqual(
    sortInventoryGarments(list, "recent").map((g) => g.id),
    [gUnpriced.id, gExpensive.id, gCheap.id],
  );
  assert.deepEqual(
    sortInventoryGarments(list, "cpw_desc").map((g) => g.id),
    [gExpensive.id, gCheap.id, gUnpriced.id],
  );
  assert.deepEqual(
    sortInventoryGarments(list, "wears_asc").map((g) => g.id),
    [gUnpriced.id, gExpensive.id, gCheap.id],
  );
});
