import assert from "node:assert/strict";
import test from "node:test";

import {
  BackupError,
  importPcBundleText,
  restoreMasterBackupText,
} from "../js/backup.js";
import {
  ChecksumMismatchError,
  buildSignedBundle,
  canonicalStringify,
  computeBundleSha256,
  serializeBundleForExport,
  verifyBundleIntegrity,
} from "../js/crypto.js";
import {
  DEFAULT_TARGET_PROFILE,
  SchemaValidationError,
  cloneDefaultTargetProfile,
  createPhoneGarment,
  validateGarment,
} from "../js/schema.js";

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
