import assert from "node:assert/strict";
import test from "node:test";

import {
  DEMO_MODE_META_KEY,
  buildDemoDataset,
  canLoadDemoSafely,
  clearDemoData,
  loadDemoMode,
} from "../js/demo_mode.js";
import { detectDustItems } from "../js/economics.js";
import { LAUNDRY_META_KEY, getLaundryIds } from "../js/laundry.js";
import {
  SAVINGS_BUDGET_META_KEY,
  calculateYearFinancialSummary,
} from "../js/savings_budget.js";
import {
  SchemaValidationError,
  cloneDefaultTargetProfile,
  validateGarment,
} from "../js/schema.js";

const NOW_ISO = "2026-12-27T12:00:00Z";

function createInMemoryStorage(initialGarments = [], initialMeta = {}) {
  let garments = [...initialGarments];
  let media = new Map();
  let meta = new Map(Object.entries(initialMeta));
  if (!meta.has("target_profile")) {
    meta.set("target_profile", cloneDefaultTargetProfile());
  }

  return {
    async getAllGarments() {
      return [...garments];
    },
    async getTargetProfile() {
      return meta.get("target_profile");
    },
    async getMeta(key) {
      return meta.has(key) ? meta.get(key) : null;
    },
    async setMeta(key, value) {
      meta.set(key, value);
    },
    async deleteMeta(key) {
      meta.delete(key);
    },
    async clearGarments() {
      garments = [];
    },
    async clearMedia() {
      media.clear();
    },
    async replaceAllFromBundle({ targetProfile, items }) {
      garments = [...items];
      meta.set("target_profile", targetProfile);
      return { itemCount: items.length, targetCount: targetProfile.targets.length };
    },
    async putMediaBatch(records) {
      for (const rec of records) {
        media.set(rec.image_rel_path, rec);
      }
      return records.length;
    },
    _dump() {
      return { garments, mediaCount: media.size, meta: Object.fromEntries(meta.entries()) };
    },
  };
}

test("buildDemoDataset produces 16 schema-valid garments with dust, needs_review, repair, laundry, and savings data", () => {
  const dataset = buildDemoDataset(NOW_ISO);
  assert.equal(dataset.garments.length, 16);

  const shaRegex = /^[0-9a-f]{64}$/;
  const ids = new Set();
  const categories = new Set();
  const colors = new Set();

  for (const garment of dataset.garments) {
    const validated = validateGarment(garment);
    assert.equal(validated.id.length, 16);
    assert.match(validated.file_sha256, shaRegex);
    assert.equal(validated.id, validated.file_sha256.slice(0, 16));
    ids.add(validated.id);
    categories.add(validated.category);
    colors.add(validated.color_primary);
  }
  assert.equal(ids.size, 16, "All 16 demo garment IDs must be unique");

  // Main categories coverage
  for (const cat of [
    "tshirt",
    "shirt_polo",
    "sweater_hoodie",
    "jeans_pants",
    "shorts",
    "outerwear",
    "shoes",
    "activewear",
  ]) {
    assert.ok(categories.has(cat), `Demo dataset missing category: ${cat}`);
  }

  // Diverse color coverage
  for (const color of ["black", "white", "navy", "grey", "beige", "olive", "burgundy", "denim"]) {
    assert.ok(colors.has(color), `Demo dataset missing color: ${color}`);
  }

  // Dust Detector (>200 days)
  const dustItems = detectDustItems(dataset.garments, NOW_ISO, 180);
  assert.ok(dustItems.length >= 2, `Expected >= 2 dust items, got ${dustItems.length}`);
  for (const dust of dustItems) {
    assert.ok(dust.days_unused > 200, `Expected dust item > 200 days, got ${dust.days_unused}`);
  }

  // Needs review (>= 2) and repair (>= 1)
  const needsReview = dataset.garments.filter((g) => g.review_state === "needs_review");
  const repairItems = dataset.garments.filter((g) => g.status === "repair");
  assert.ok(needsReview.length >= 2, "Expected >= 2 needs_review demo garments");
  assert.equal(repairItems.length, 1, "Expected 1 repair demo garment");

  // Laundry state has 2 active garments
  const laundryIds = getLaundryIds(dataset.laundryState, dataset.garments);
  assert.equal(laundryIds.size, 2, "Expected 2 active demo garments in laundry basket");

  // Savings & annual budget state
  assert.equal(dataset.savingsBudgetState.annual_budget_eur, 600);
  const yearSummary = calculateYearFinancialSummary(
    dataset.garments,
    dataset.savingsBudgetState,
    NOW_ISO,
  );
  assert.equal(yearSummary.avoided_count, 2);
  assert.equal(yearSummary.saved_eur, 140);
  assert.ok(yearSummary.spent_eur > 0, "Expected current-year purchases in demo dataset");
});

test("canLoadDemoSafely requires confirmation for non-empty real wardrobe and allows empty or active demo", () => {
  const dataset = buildDemoDataset(NOW_ISO);

  const emptyGuard = canLoadDemoSafely([], false);
  assert.equal(emptyGuard.allowed, true);
  assert.equal(emptyGuard.requiresConfirmation, false);

  const realWardrobeGuard = canLoadDemoSafely([dataset.garments[0]], false);
  assert.equal(realWardrobeGuard.allowed, false);
  assert.equal(realWardrobeGuard.requiresConfirmation, true);
  assert.ok(realWardrobeGuard.reason.length > 0);

  const alreadyDemoGuard = canLoadDemoSafely(dataset.garments, true);
  assert.equal(alreadyDemoGuard.allowed, true);
  assert.equal(alreadyDemoGuard.requiresConfirmation, false);
});

test("loadDemoMode enforces fail-closed guard and clearDemoData leaves a clean database", async () => {
  const sample = buildDemoDataset(NOW_ISO).garments[0];
  const populatedStorage = createInMemoryStorage([sample], { [DEMO_MODE_META_KEY]: false });

  // Refuses silent overwrite when real data exists and force=false
  await assert.rejects(
    () => loadDemoMode(populatedStorage, { force: false, nowIso: NOW_ISO }),
    SchemaValidationError,
  );

  // Succeeds when force=true
  const loaded = await loadDemoMode(populatedStorage, { force: true, nowIso: NOW_ISO });
  assert.equal(loaded.garmentCount, 16);
  assert.equal(loaded.demoActive, true);

  const afterLoad = populatedStorage._dump();
  assert.equal(afterLoad.garments.length, 16);
  assert.equal(afterLoad.meta[DEMO_MODE_META_KEY], true);
  assert.ok(afterLoad.meta[LAUNDRY_META_KEY]);
  assert.ok(afterLoad.meta[SAVINGS_BUDGET_META_KEY]);

  // clearDemoData wipes all demo records and marks demo_mode_active = false
  const cleared = await clearDemoData(populatedStorage);
  assert.equal(cleared.cleared, true);
  assert.equal(cleared.demoActive, false);

  const afterClear = populatedStorage._dump();
  assert.equal(afterClear.garments.length, 0);
  assert.equal(afterClear.mediaCount, 0);
  assert.equal(afterClear.meta[DEMO_MODE_META_KEY], false);
  assert.equal(afterClear.meta[LAUNDRY_META_KEY], undefined);
  assert.equal(afterClear.meta[SAVINGS_BUDGET_META_KEY], undefined);
  assert.equal(afterClear.meta.active_packing_list, undefined);
  assert.equal(afterClear.meta.saved_outfits, undefined);
});
