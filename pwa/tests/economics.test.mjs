import assert from "node:assert/strict";
import test from "node:test";

import {
  calculateCostPerWear,
  calculateWardrobeEconomics,
  decrementWear,
  detectDustItems,
  logWear,
} from "../js/economics.js";
import { SchemaValidationError } from "../js/schema.js";

function makeGarment(overrides = {}) {
  const id = overrides.id || "grm_000000000001";
  const shaChar = overrides._shaChar || "a";
  const clean = { ...overrides };
  delete clean._shaChar;
  return {
    id,
    file_sha256: shaChar.repeat(64),
    image_rel_path: `media_webp/${id}.webp`,
    category: "tshirt",
    season: "all_season",
    color_primary: "navy",
    style: "casual",
    status: "active",
    review_state: "ok",
    review_reason: null,
    ai_confidence: 0.9,
    notes: "",
    purchase_price_eur: null,
    purchase_date: null,
    wear_count: 0,
    last_worn_at: null,
    created_at: "2026-01-01T10:00:00Z",
    updated_at: "2026-01-01T10:00:00Z",
    ...clean,
  };
}

test("calculateCostPerWear handles valid price with 0 wears, >0 wears, null, 0.00 EUR, and never emits NaN/Infinity", () => {
  // Valid price, 0 wears -> cpw = price, unworn
  const unworn = calculateCostPerWear(makeGarment({ purchase_price_eur: 49.9, wear_count: 0 }));
  assert.deepEqual(unworn, { cpw_eur: 49.9, is_unworn: true, has_price: true });

  // Valid price, >0 wears -> exact rounding to 2 decimals
  const wornExact = calculateCostPerWear(makeGarment({ purchase_price_eur: 20, wear_count: 4 }));
  assert.deepEqual(wornExact, { cpw_eur: 5, is_unworn: false, has_price: true });

  const wornRounded = calculateCostPerWear(makeGarment({ purchase_price_eur: 100, wear_count: 3 }));
  assert.deepEqual(wornRounded, { cpw_eur: 33.33, is_unworn: false, has_price: true });

  // Missing price (null / undefined)
  const missingNull = calculateCostPerWear(makeGarment({ purchase_price_eur: null, wear_count: 4 }));
  assert.deepEqual(missingNull, { cpw_eur: null, is_unworn: false, has_price: false });

  const missingUndef = calculateCostPerWear({ purchase_price_eur: undefined, wear_count: 0 });
  assert.deepEqual(missingUndef, { cpw_eur: null, is_unworn: true, has_price: false });

  // 0.00 EUR (gift / free item)
  const freeUnworn = calculateCostPerWear(makeGarment({ purchase_price_eur: 0, wear_count: 0 }));
  assert.deepEqual(freeUnworn, { cpw_eur: 0, is_unworn: true, has_price: true });

  const freeWorn = calculateCostPerWear(makeGarment({ purchase_price_eur: 0.0, wear_count: 5 }));
  assert.deepEqual(freeWorn, { cpw_eur: 0, is_unworn: false, has_price: true });

  // Edge / non-finite values never leak NaN or Infinity
  for (const weird of [
    { purchase_price_eur: Number.NaN, wear_count: 0 },
    { purchase_price_eur: Number.POSITIVE_INFINITY, wear_count: 2 },
    { purchase_price_eur: -10, wear_count: 1 },
    { purchase_price_eur: 50, wear_count: -3 },
  ]) {
    const res = calculateCostPerWear(weird);
    assert.ok(
      res.cpw_eur === null || Number.isFinite(res.cpw_eur),
      `CPW must be null or finite, got: ${res.cpw_eur}`,
    );
  }
});

test("logWear and decrementWear update wear_count, last_worn_at, updated_at, floor at 0, and validate via schema.js", () => {
  const original = makeGarment({
    purchase_price_eur: 60.0,
    wear_count: 0,
    last_worn_at: null,
  });

  // First tap: 0 -> 1
  const worn1 = logWear(original, "2026-12-27T10:00:00Z");
  assert.equal(original.wear_count, 0, "logWear must be pure and not mutate input");
  assert.equal(worn1.wear_count, 1);
  assert.equal(worn1.last_worn_at, "2026-12-27T10:00:00Z");
  assert.equal(worn1.updated_at, "2026-12-27T10:00:00Z");

  // Second tap: 1 -> 2
  const worn2 = logWear(worn1, "2026-12-27T18:00:00Z");
  assert.equal(worn2.wear_count, 2);
  assert.equal(worn2.last_worn_at, "2026-12-27T18:00:00Z");
  assert.equal(worn2.updated_at, "2026-12-27T18:00:00Z");

  // Undo second tap: 2 -> 1, restores previousLastWornAt
  const undone1 = decrementWear(worn2, worn1.last_worn_at, "2026-12-27T18:00:05Z");
  assert.equal(undone1.wear_count, 1);
  assert.equal(undone1.last_worn_at, "2026-12-27T10:00:00Z");
  assert.equal(undone1.updated_at, "2026-12-27T18:00:05Z");

  // Undo first tap: 1 -> 0, forces last_worn_at = null
  const undone0 = decrementWear(undone1, "2026-01-01T00:00:00Z", "2026-12-27T18:00:10Z");
  assert.equal(undone0.wear_count, 0);
  assert.equal(undone0.last_worn_at, null);
  assert.equal(undone0.updated_at, "2026-12-27T18:00:10Z");

  // Floor at 0: calling decrementWear at 0 never drops below 0
  const floorCheck = decrementWear(undone0, "2026-01-01T00:00:00Z", "2026-12-27T18:00:15Z");
  assert.equal(floorCheck.wear_count, 0);
  assert.equal(floorCheck.last_worn_at, null);

  // Fail-closed schema validation rejects invalid garments
  assert.throws(
    () => logWear({ ...original, status: "invalid_status" }, "2026-12-27T10:00:00Z"),
    SchemaValidationError,
  );
  assert.throws(
    () => decrementWear({ ...original, category: "invalid_cat" }, null, "2026-12-27T10:00:00Z"),
    SchemaValidationError,
  );
});

test("detectDustItems enforces exact 179 vs 180 day boundary, excludes non-active, follows fallback order, and sorts deterministically", () => {
  const nowIso = "2026-12-27T12:00:00Z";
  // Exact day math from 2026-12-27T12:00:00Z:
  //   179 days ago -> 2026-07-01T12:00:00Z
  //   180 days ago -> 2026-06-30T12:00:00Z
  //   200 days ago -> 2026-06-10T12:00:00Z
  const garments = [
    // Exactly 179 days since last_worn_at -> NOT dust
    makeGarment({
      id: "g_179",
      _shaChar: "1",
      purchase_price_eur: 80,
      wear_count: 2,
      last_worn_at: "2026-07-01T12:00:00Z",
      purchase_date: "2025-01-01",
      created_at: "2025-01-01T00:00:00Z",
    }),
    // Exactly 180 days since last_worn_at -> IN dust
    makeGarment({
      id: "g_180_low",
      _shaChar: "2",
      purchase_price_eur: 40,
      wear_count: 1,
      last_worn_at: "2026-06-30T12:00:00Z",
    }),
    // Exactly 180 days since last_worn_at, higher frozen value -> sorts before g_180_low
    makeGarment({
      id: "g_180_high",
      _shaChar: "3",
      purchase_price_eur: 150,
      wear_count: 1,
      last_worn_at: "2026-06-30T12:00:00Z",
    }),
    // Fallback to purchase_date when last_worn_at is null (wear_count === 0): 2026-06-10 -> 200 days
    makeGarment({
      id: "g_purchase_fallback",
      _shaChar: "4",
      purchase_price_eur: 95,
      wear_count: 0,
      last_worn_at: null,
      purchase_date: "2026-06-10",
      created_at: "2026-12-01T00:00:00Z",
    }),
    // Fallback to created_at when both last_worn_at and purchase_date are null: 2026-01-01 -> 360 days
    makeGarment({
      id: "g_created_fallback",
      _shaChar: "5",
      purchase_price_eur: null,
      wear_count: 0,
      last_worn_at: null,
      purchase_date: null,
      created_at: "2026-01-01T12:00:00Z",
    }),
    // Non-active items > 300 days -> MUST be excluded
    makeGarment({
      id: "g_declutter",
      _shaChar: "6",
      status: "declutter",
      purchase_price_eur: 200,
      last_worn_at: "2025-01-01T00:00:00Z",
    }),
    makeGarment({
      id: "g_repair",
      _shaChar: "7",
      status: "repair",
      purchase_price_eur: 120,
      last_worn_at: "2025-01-01T00:00:00Z",
    }),
    makeGarment({
      id: "g_archive",
      _shaChar: "8",
      status: "archive",
      purchase_price_eur: 300,
      last_worn_at: "2025-01-01T00:00:00Z",
    }),
  ];

  const dust = detectDustItems(garments, nowIso, 180);

  assert.deepEqual(
    dust.map((d) => ({
      id: d.garment.id,
      days_unused: d.days_unused,
      frozen_value_eur: d.frozen_value_eur,
    })),
    [
      { id: "g_created_fallback", days_unused: 360, frozen_value_eur: 0 },
      { id: "g_purchase_fallback", days_unused: 200, frozen_value_eur: 95 },
      { id: "g_180_high", days_unused: 180, frozen_value_eur: 150 },
      { id: "g_180_low", days_unused: 180, frozen_value_eur: 40 },
    ],
  );
});

test("calculateWardrobeEconomics computes exact EUR sums, avg_cpw_eur, frozen capital, and top-5 best/worst rankings", () => {
  const nowIso = "2026-12-27T12:00:00Z";
  const garments = [
    // Active, priced, worn heavily -> best value (20 / 10 = 2.00)
    makeGarment({
      id: "g1",
      _shaChar: "1",
      purchase_price_eur: 20.0,
      wear_count: 10,
      last_worn_at: "2026-12-20T10:00:00Z",
    }),
    // Active, priced, worn (60 / 6 = 10.00)
    makeGarment({
      id: "g2",
      _shaChar: "2",
      purchase_price_eur: 60.0,
      wear_count: 6,
      last_worn_at: "2026-12-10T10:00:00Z",
    }),
    // Active, priced, worn once (100 / 1 = 100.00) -> ties CPW with unworn g4!
    makeGarment({
      id: "g3",
      _shaChar: "3",
      purchase_price_eur: 100.0,
      wear_count: 1,
      last_worn_at: "2026-11-01T10:00:00Z",
    }),
    // Active, priced, unworn (100 / 1 = 100.00) + dust (200 days) -> must rank ahead of g3 in worst_value_items
    makeGarment({
      id: "g4",
      _shaChar: "4",
      purchase_price_eur: 100.0,
      wear_count: 0,
      last_worn_at: null,
      purchase_date: "2026-06-10",
    }),
    // Active, priced, unworn (150 / 1 = 150.00) + dust (250 days)
    makeGarment({
      id: "g5",
      _shaChar: "5",
      purchase_price_eur: 150.0,
      wear_count: 0,
      last_worn_at: null,
      purchase_date: "2026-04-21",
    }),
    // Active, priced, worn (30 / 10 = 3.00)
    makeGarment({
      id: "g6",
      _shaChar: "6",
      purchase_price_eur: 30.0,
      wear_count: 10,
      last_worn_at: "2026-12-25T10:00:00Z",
    }),
    // Active, priced, worn (40 / 8 = 5.00)
    makeGarment({
      id: "g7",
      _shaChar: "7",
      purchase_price_eur: 40.0,
      wear_count: 8,
      last_worn_at: "2026-12-22T10:00:00Z",
    }),
    // Active, priced, worn (50 / 5 = 10.00)
    makeGarment({
      id: "g8",
      _shaChar: "8",
      purchase_price_eur: 50.0,
      wear_count: 5,
      last_worn_at: "2026-12-18T10:00:00Z",
    }),
    // Active, UNPRICED, worn 4 times -> included in active_count, unpriced_active_count, total_wears_active, NOT in avg_cpw_eur
    makeGarment({
      id: "g9",
      _shaChar: "9",
      purchase_price_eur: null,
      wear_count: 4,
      last_worn_at: "2026-12-26T10:00:00Z",
    }),
    // Decluttered item with huge price & wears -> MUST be ignored everywhere
    makeGarment({
      id: "g10",
      _shaChar: "a",
      status: "declutter",
      purchase_price_eur: 999.99,
      wear_count: 50,
      last_worn_at: "2024-01-01T10:00:00Z",
    }),
  ];

  const econ = calculateWardrobeEconomics(garments, nowIso, 180);

  assert.equal(econ.active_count, 9);
  assert.equal(econ.priced_active_count, 8);
  assert.equal(econ.unpriced_active_count, 1);
  // Active capital: 20 + 60 + 100 + 100 + 150 + 30 + 40 + 50 = 550.00
  assert.equal(econ.total_active_capital_eur, 550);
  // Active wears: 10 + 6 + 1 + 0 + 0 + 10 + 8 + 5 + 4 = 44
  assert.equal(econ.total_wears_active, 44);
  // Portfolio CPW: total_active_capital_eur / pricedWornWearsTotal = 550 / 40 = 13.75
  assert.equal(econ.avg_cpw_eur, 13.75);
  // Dust items: g5 (150) + g4 (100) = 250.00
  assert.equal(econ.dust_items.length, 2);
  assert.equal(econ.frozen_capital_eur, 250);

  // Best value: up to 5 active priced with wear_count >= 1, sorted lowest cpw_eur first
  assert.equal(econ.best_value_items.length, 5);
  assert.deepEqual(
    econ.best_value_items.map((item) => [item.garment.id, item.cpw_eur]),
    [
      ["g1", 2],
      ["g6", 3],
      ["g7", 5],
      ["g2", 10], // 6 wears beats g8's 5 wears on tie
      ["g8", 10],
    ],
  );

  // Worst value: up to 5 active priced, sorted highest cpw_eur first, unworn prioritized on ties
  assert.equal(econ.worst_value_items.length, 5);
  assert.deepEqual(
    econ.worst_value_items.map((item) => [item.garment.id, item.cpw_eur, item.is_unworn]),
    [
      ["g5", 150, true],
      ["g4", 100, true], // unworn prioritized ahead of g3 (also 100 EUR)
      ["g3", 100, false],
      ["g8", 10, false], // fewer wears (5) before g2 (6) on tie
      ["g2", 10, false],
    ],
  );
});

test("calculateWardrobeEconomics returns avg_cpw_eur === null when no active priced garment has been worn", () => {
  const econ = calculateWardrobeEconomics(
    [
      makeGarment({ id: "u1", _shaChar: "1", purchase_price_eur: 80, wear_count: 0 }),
      makeGarment({ id: "u2", _shaChar: "2", purchase_price_eur: null, wear_count: 5 }),
    ],
    "2026-12-27T12:00:00Z",
    180,
  );

  assert.equal(econ.active_count, 2);
  assert.equal(econ.priced_active_count, 1);
  assert.equal(econ.unpriced_active_count, 1);
  assert.equal(econ.total_active_capital_eur, 80);
  assert.equal(econ.total_wears_active, 5);
  assert.equal(econ.avg_cpw_eur, null);
  assert.deepEqual(econ.best_value_items, []);
  assert.equal(econ.worst_value_items.length, 1);
  assert.equal(econ.worst_value_items[0].garment.id, "u1");
});

test("calculateWardrobeEconomics portfolio avg_cpw_eur always improves when wearing an unworn expensive garment", () => {
  const cheapWorn = makeGarment({ id: "c1", _shaChar: "1", purchase_price_eur: 20, wear_count: 10 });
  const expensiveUnworn = makeGarment({ id: "e1", _shaChar: "2", purchase_price_eur: 200, wear_count: 0 });

  const before = calculateWardrobeEconomics([cheapWorn, expensiveUnworn], "2026-12-27T12:00:00Z", 180);
  const after = calculateWardrobeEconomics(
    [cheapWorn, logWear(expensiveUnworn, "2026-12-27T12:00:00Z")],
    "2026-12-27T12:00:00Z",
    180,
  );
  // Before: 220 / 10 = 22.00; After: 220 / 11 = 20.00
  assert.equal(before.avg_cpw_eur, 22);
  assert.equal(after.avg_cpw_eur, 20);
  assert.ok(after.avg_cpw_eur < before.avg_cpw_eur);
});
