import assert from "node:assert/strict";
import test from "node:test";

import { calculateWardrobeEconomics } from "../js/economics.js";
import { calculateWardrobeHealthScore } from "../js/health_score.js";
import { cloneDefaultTargetProfile, validateGarment } from "../js/schema.js";

const NOW_ISO = "2026-12-27T12:00:00Z";

function makeGarment(idx, overrides = {}) {
  const hexIdx = Number(idx).toString(16).padStart(4, "0");
  const sha = `a10000000000${hexIdx}${"0".repeat(48)}`;
  const id = sha.slice(0, 16);
  return validateGarment({
    id,
    file_sha256: sha,
    image_rel_path: `media_webp/${id}.webp`,
    category: "tshirt",
    season: "all_season",
    color_primary: "black",
    style: "casual",
    status: "active",
    review_state: "ok",
    review_reason: null,
    ai_confidence: 0.95,
    notes: "",
    purchase_price_eur: 25.0,
    purchase_date: "2026-06-01",
    wear_count: 5,
    last_worn_at: "2026-12-20T10:00:00Z",
    created_at: "2026-01-01T10:00:00Z",
    updated_at: NOW_ISO,
    ...overrides,
  });
}

function makeSimpleProfile() {
  return {
    schema_version: "1.0",
    profile_name: "Test Capsule (EUR)",
    currency: "EUR",
    targets: [
      {
        category: "tshirt",
        season: "all_season",
        min_qty: 2,
        ideal_qty: 3,
        max_qty: 4,
        est_unit_price_eur: 20.0,
      },
      {
        category: "jeans_pants",
        season: "all_season",
        min_qty: 2,
        ideal_qty: 2,
        max_qty: 3,
        est_unit_price_eur: 70.0,
      },
    ],
  };
}

test("calculateWardrobeHealthScore returns 0 and is_empty=true for empty or non-active-only wardrobe", () => {
  const profile = cloneDefaultTargetProfile();
  const emptyResult = calculateWardrobeHealthScore([], profile, null, NOW_ISO);

  assert.equal(emptyResult.score, 0);
  assert.equal(emptyResult.grade, "Празен гардероб");
  assert.equal(emptyResult.is_empty, true);
  assert.deepEqual(emptyResult.breakdown, {
    balance: { score: 0, max: 40 },
    rotation: { score: 0, max: 35 },
    efficiency: { score: 0, max: 25 },
  });
  assert.deepEqual(emptyResult.deductions, []);

  // Only non-active garments should also evaluate as empty
  const nonActiveOnly = [
    makeGarment(1, { status: "declutter" }),
    makeGarment(2, { status: "repair" }),
    makeGarment(3, { status: "archive" }),
  ];
  const nonActiveResult = calculateWardrobeHealthScore(nonActiveOnly, profile, null, NOW_ISO);
  assert.equal(nonActiveResult.score, 0);
  assert.equal(nonActiveResult.is_empty, true);
  assert.equal(nonActiveResult.grade, "Празен гардероб");
});

test("calculateWardrobeHealthScore returns 100 (Отличен) for perfectly balanced and actively worn wardrobe", () => {
  const profile = makeSimpleProfile();
  const garments = [
    makeGarment(1, { category: "tshirt", season: "all_season", wear_count: 10 }),
    makeGarment(2, { category: "tshirt", season: "all_season", wear_count: 8 }),
    makeGarment(3, { category: "jeans_pants", season: "all_season", wear_count: 12 }),
    makeGarment(4, { category: "jeans_pants", season: "all_season", wear_count: 6 }),
  ];
  const econ = calculateWardrobeEconomics(garments, NOW_ISO);
  const result = calculateWardrobeHealthScore(garments, profile, econ, NOW_ISO);

  assert.equal(result.is_empty, false);
  assert.equal(result.score, 100);
  assert.equal(result.grade, "Отличен");
  assert.deepEqual(result.breakdown, {
    balance: { score: 40, max: 40 },
    rotation: { score: 35, max: 35 },
    efficiency: { score: 25, max: 25 },
  });
  assert.deepEqual(result.deductions, []);
});

test("calculateWardrobeHealthScore penalizes dust, surplus, gap, and unworn items and sorts top 3 deductions", () => {
  const profile = makeSimpleProfile();
  // 6 tshirts (max=4 -> surplus by +2 -> weight = 1 - 2/4 = 0.5)
  // 0 jeans_pants (min=2 -> gap by -2 -> weight = 1 - 2/2 = 0.0)
  // Balance: 40 * ((0.5 + 0.0) / 2) = 10 -> lost 30 (gap -20, surplus -10)
  // 2 dust items (>180 days), 3 unworn items (wear_count === 0)
  const garments = [
    makeGarment(1, {
      category: "tshirt",
      wear_count: 4,
      last_worn_at: "2026-01-10T10:00:00Z", // >350 days -> dust
      purchase_price_eur: 30.0,
    }),
    makeGarment(2, {
      category: "tshirt",
      wear_count: 2,
      last_worn_at: "2026-02-01T10:00:00Z", // >320 days -> dust
      purchase_price_eur: 45.5,
    }),
    makeGarment(3, { category: "tshirt", wear_count: 5, last_worn_at: "2026-12-20T10:00:00Z" }),
    makeGarment(4, { category: "tshirt", wear_count: 0, last_worn_at: null, purchase_date: "2026-12-01" }),
    makeGarment(5, { category: "tshirt", wear_count: 0, last_worn_at: null, purchase_date: "2026-12-05" }),
    makeGarment(6, { category: "tshirt", wear_count: 0, last_worn_at: null, purchase_date: "2026-12-10" }),
  ];

  const econ = calculateWardrobeEconomics(garments, NOW_ISO);
  const result = calculateWardrobeHealthScore(garments, profile, econ, NOW_ISO);

  assert.equal(result.is_empty, false);
  assert.equal(result.breakdown.balance.score, 10);
  assert.equal(result.breakdown.rotation.score, 23); // round(35 * 4 / 6) = 23 -> lost 12
  assert.equal(result.breakdown.efficiency.score, 13); // round(25 * 3 / 6) = 13 -> lost 12
  assert.equal(result.score, 46);
  assert.equal(result.grade, "Критичен");

  // Top 3 deductions sorted descending by points_lost
  assert.equal(result.deductions.length, 3);
  assert.ok(result.deductions[0].points_lost >= result.deductions[1].points_lost);
  assert.ok(result.deductions[1].points_lost >= result.deductions[2].points_lost);

  const gapDed = result.deductions.find((d) => d.code === "gap");
  assert.ok(gapDed, "Expected gap deduction");
  assert.equal(gapDed.points_lost, 20);
  assert.equal(gapDed.target_tab, "shopping");
  assert.equal(gapDed.target_subview, "list");

  const dustDed = result.deductions.find((d) => d.code === "dust");
  assert.ok(dustDed, "Expected dust deduction");
  assert.equal(dustDed.points_lost, 12);
  assert.match(dustDed.label, /75\.50 €/);
  assert.equal(dustDed.target_tab, "matrix");
  assert.equal(dustDed.target_subview, "economics");
});

test("calculateWardrobeHealthScore emits zero NaN or Infinity values on extreme edge cases", () => {
  const zeroBoundsProfile = {
    schema_version: "1.0",
    profile_name: "Zero Bounds",
    currency: "EUR",
    targets: [
      {
        category: "tshirt",
        season: "all_season",
        min_qty: 0,
        ideal_qty: 0,
        max_qty: 0,
        est_unit_price_eur: 0.0,
      },
    ],
  };

  const garments = [
    makeGarment(1, {
      category: "tshirt",
      season: "all_season",
      purchase_price_eur: null,
      wear_count: 0,
      last_worn_at: null,
    }),
  ];

  const result = calculateWardrobeHealthScore(garments, zeroBoundsProfile, null, NOW_ISO);
  assert.ok(Number.isInteger(result.score));
  assert.ok(result.score >= 0 && result.score <= 100);
  assert.ok(Number.isFinite(result.breakdown.balance.score));
  assert.ok(Number.isFinite(result.breakdown.rotation.score));
  assert.ok(Number.isFinite(result.breakdown.efficiency.score));
  for (const ded of result.deductions) {
    assert.ok(Number.isFinite(ded.points_lost));
  }
});
