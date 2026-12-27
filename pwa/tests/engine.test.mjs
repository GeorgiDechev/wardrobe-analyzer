import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { analyzeWardrobe, formatEur, roundEur } from "../js/engine.js";
import { DEFAULT_TARGET_PROFILE } from "../js/schema.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");

function makeGarment(overrides = {}) {
  const id = overrides.id || "a1b2c3d4e5f60001";
  return {
    id,
    file_sha256: `${id}${"0".repeat(64 - id.length)}`,
    image_rel_path: `media_webp/${id}.webp`,
    category: "tshirt",
    season: "all_season",
    color_primary: "black",
    style: "casual",
    status: "active",
    review_state: "ok",
    review_reason: null,
    ai_confidence: 0.92,
    notes: "",
    purchase_price_eur: null,
    purchase_date: null,
    wear_count: 0,
    last_worn_at: null,
    created_at: "2026-12-27T10:00:00Z",
    updated_at: "2026-12-27T10:00:00Z",
    ...overrides,
  };
}

test("DEFAULT_TARGET_PROFILE matches config/target_profile.json 1:1 (12 EUR rows)", () => {
  const configPath = path.join(REPO_ROOT, "config", "target_profile.json");
  const diskProfile = JSON.parse(fs.readFileSync(configPath, "utf8"));
  assert.equal(DEFAULT_TARGET_PROFILE.targets.length, 12);
  assert.deepEqual(DEFAULT_TARGET_PROFILE, diskProfile);
});

test("Gap, Optimal (inclusive bounds), and Surplus states compute exact deltas and EUR budgets", () => {
  const profile = {
    schema_version: "1.0",
    profile_name: "Test Capsule",
    currency: "EUR",
    targets: [
      { category: "tshirt", season: "all_season", min_qty: 3, ideal_qty: 4, max_qty: 5, est_unit_price_eur: 20.0 },
      { category: "jeans_pants", season: "all_season", min_qty: 2, ideal_qty: 3, max_qty: 4, est_unit_price_eur: 70.0 },
      { category: "shorts", season: "summer", min_qty: 1, ideal_qty: 2, max_qty: 2, est_unit_price_eur: 35.5 },
      { category: "outerwear", season: "winter", min_qty: 1, ideal_qty: 1, max_qty: 2, est_unit_price_eur: 160.0 },
    ],
  };

  const garments = [
    // tshirt: 1 active -> gap (delta 2, budget 40.00)
    makeGarment({ id: "t01", category: "tshirt", season: "all_season" }),
    // jeans_pants: 2 active (exact min_qty) -> optimal
    makeGarment({ id: "j01", category: "jeans_pants", season: "all_season" }),
    makeGarment({ id: "j02", category: "jeans_pants", season: "all_season" }),
    // shorts: 2 active (exact max_qty) -> optimal
    makeGarment({ id: "s01", category: "shorts", season: "summer" }),
    makeGarment({ id: "s02", category: "shorts", season: "summer" }),
    // outerwear: 4 active (> max_qty 2) -> surplus (delta 2, budget 0)
    makeGarment({ id: "o01", category: "outerwear", season: "winter" }),
    makeGarment({ id: "o02", category: "outerwear", season: "winter" }),
    makeGarment({ id: "o03", category: "outerwear", season: "winter" }),
    makeGarment({ id: "o04", category: "outerwear", season: "winter" }),
  ];

  const result = analyzeWardrobe(garments, profile);
  const byKey = new Map(result.matrixRows.map((r) => [`${r.category}::${r.season}`, r]));

  assert.equal(byKey.get("tshirt::all_season").state, "gap");
  assert.equal(byKey.get("tshirt::all_season").delta, 2);
  assert.equal(byKey.get("tshirt::all_season").budget_eur, 40);

  assert.equal(byKey.get("jeans_pants::all_season").state, "optimal");
  assert.equal(byKey.get("jeans_pants::all_season").delta, 0);
  assert.equal(byKey.get("jeans_pants::all_season").budget_eur, 0);

  assert.equal(byKey.get("shorts::summer").state, "optimal");
  assert.equal(byKey.get("shorts::summer").delta, 0);

  assert.equal(byKey.get("outerwear::winter").state, "surplus");
  assert.equal(byKey.get("outerwear::winter").delta, 2);
  assert.equal(byKey.get("outerwear::winter").budget_eur, 0);

  assert.equal(result.kpi.gap_categories, 1);
  assert.equal(result.kpi.optimal_categories, 2);
  assert.equal(result.kpi.surplus_categories, 1);
  assert.equal(result.kpi.total_shopping_budget_eur, 40);
});

test("Active-only rule: declutter, repair, and archive items NEVER count toward active inventory", () => {
  const profile = {
    schema_version: "1.0",
    profile_name: "Active Only Test",
    currency: "EUR",
    targets: [
      { category: "shoes", season: "winter", min_qty: 2, ideal_qty: 2, max_qty: 3, est_unit_price_eur: 130.0 },
    ],
  };

  const garments = [
    makeGarment({ id: "sh1", category: "shoes", season: "winter", status: "active" }),
    makeGarment({ id: "sh2", category: "shoes", season: "winter", status: "declutter" }),
    makeGarment({ id: "sh3", category: "shoes", season: "winter", status: "repair", review_state: "needs_review" }),
    makeGarment({ id: "sh4", category: "shoes", season: "winter", status: "archive" }),
  ];

  const result = analyzeWardrobe(garments, profile);
  assert.equal(result.matrixRows[0].active, 1);
  assert.equal(result.matrixRows[0].state, "gap");
  assert.equal(result.matrixRows[0].delta, 1);
  assert.equal(result.matrixRows[0].budget_eur, 130);
  assert.equal(result.kpi.active_items, 1);
  assert.equal(result.kpi.excluded_items, 3);
  assert.equal(result.kpi.needs_review_count, 1);
});

test("Shopping List in EUR sorts by largest budget first and computes exact total", () => {
  const profile = {
    schema_version: "1.0",
    profile_name: "Shopping Sort Test",
    currency: "EUR",
    targets: [
      { category: "tshirt", season: "all_season", min_qty: 3, ideal_qty: 4, max_qty: 5, est_unit_price_eur: 19.99 },
      { category: "outerwear", season: "winter", min_qty: 1, ideal_qty: 2, max_qty: 3, est_unit_price_eur: 160.0 },
      { category: "shoes", season: "summer", min_qty: 2, ideal_qty: 2, max_qty: 3, est_unit_price_eur: 89.95 },
    ],
  };

  const result = analyzeWardrobe([], profile);
  assert.equal(result.shoppingList.length, 3);

  // shoes: 2 * 89.95 = 179.90 (1st)
  // outerwear: 1 * 160.00 = 160.00 (2nd)
  // tshirt: 3 * 19.99 = 59.97 (3rd)
  assert.equal(result.shoppingList[0].category, "shoes");
  assert.equal(result.shoppingList[0].line_total_eur, 179.9);
  assert.equal(result.shoppingList[1].category, "outerwear");
  assert.equal(result.shoppingList[1].line_total_eur, 160);
  assert.equal(result.shoppingList[2].category, "tshirt");
  assert.equal(result.shoppingList[2].line_total_eur, 59.97);

  assert.equal(result.kpi.total_shopping_budget_eur, roundEur(179.9 + 160 + 59.97));
  assert.equal(formatEur(result.kpi.total_shopping_budget_eur), "€399.87");
});

test("Active garments outside target_profile appear fail-visible in outOfProfile", () => {
  const profile = {
    schema_version: "1.0",
    profile_name: "Narrow Profile",
    currency: "EUR",
    targets: [
      { category: "tshirt", season: "all_season", min_qty: 1, ideal_qty: 2, max_qty: 3, est_unit_price_eur: 20.0 },
    ],
  };

  const garments = [
    makeGarment({ id: "ok1", category: "tshirt", season: "all_season", status: "active" }),
    makeGarment({ id: "ex1", category: "other", season: "summer", status: "active" }),
    makeGarment({ id: "ex2", category: "other", season: "summer", status: "active" }),
    makeGarment({ id: "ex3", category: "shoes", season: "all_season", status: "active" }),
    // Non-active out-of-profile garment must NOT inflate outOfProfile active counts
    makeGarment({ id: "ex4", category: "shorts", season: "winter", status: "archive" }),
  ];

  const result = analyzeWardrobe(garments, profile);
  assert.equal(result.kpi.out_of_profile_items, 3);
  assert.equal(result.outOfProfile.length, 2);
  assert.equal(result.outOfProfile[0].category, "other");
  assert.equal(result.outOfProfile[0].season, "summer");
  assert.equal(result.outOfProfile[0].active, 2);
  assert.equal(result.outOfProfile[1].category, "shoes");
  assert.equal(result.outOfProfile[1].season, "all_season");
  assert.equal(result.outOfProfile[1].active, 1);
});
