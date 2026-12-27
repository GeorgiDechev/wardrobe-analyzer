import assert from "node:assert/strict";
import test from "node:test";

import { evaluatePurchaseCandidate } from "../js/anti_impulse.js";
import { DEFAULT_TARGET_PROFILE, SchemaValidationError } from "../js/schema.js";

function makeGarment(overrides) {
  return {
    id: overrides.id || "g_default",
    file_sha256: "a".repeat(64),
    image_rel_path: "media/sample.webp",
    category: "tshirt",
    season: "all_season",
    color_primary: "white",
    style: "casual",
    status: "active",
    review_state: "ok",
    review_reason: null,
    ai_confidence: null,
    notes: "",
    purchase_price_eur: 25,
    purchase_date: "2026-01-10",
    wear_count: 5,
    last_worn_at: "2026-06-01T10:00:00Z",
    created_at: "2026-01-10T10:00:00Z",
    updated_at: "2026-06-01T10:00:00Z",
    ...overrides,
  };
}

test("BUY verdict: gap slot, 0 color duplicates, good compatibility, within 1.35x EUR budget", () => {
  const garments = [
    makeGarment({ id: "p1", category: "jeans_pants", season: "all_season", color_primary: "navy" }),
    makeGarment({ id: "s1", category: "shoes", season: "transitional", color_primary: "white" }),
  ];

  // tshirt/all_season target: min=7, max=14, est_unit_price_eur=20.0 (1.35x = 27.0)
  const res = evaluatePurchaseCandidate(
    {
      category: "tshirt",
      season: "all_season",
      color_primary: "olive",
      style: "casual",
      price_eur: 25,
    },
    garments,
    DEFAULT_TARGET_PROFILE,
  );

  assert.equal(res.verdict, "BUY");
  assert.equal(res.slot_status.state, "gap");
  assert.equal(res.exact_color_matches.length, 0);
  assert.equal(res.compatibility.score_pct, 88);
  assert.deepEqual(res.projected_cpw, {
    price_eur: 25,
    cpw_10_eur: 2.5,
    cpw_30_eur: 0.83,
    cpw_60_eur: 0.42,
  });
  assert.equal(res.budget_delta_eur, 5);
  assert.ok(res.reasons.length >= 3);
});

test("STOP verdict: triggered on surplus slot or non-gap slot with >= 2 duplicate colors", () => {
  // outerwear/winter target: min=1, ideal=2, max=3 -> 4 active items = surplus
  const surplusGarments = [
    makeGarment({ id: "o1", category: "outerwear", season: "winter", color_primary: "black" }),
    makeGarment({ id: "o2", category: "outerwear", season: "winter", color_primary: "navy" }),
    makeGarment({ id: "o3", category: "outerwear", season: "winter", color_primary: "grey" }),
    makeGarment({ id: "o4", category: "outerwear", season: "winter", color_primary: "olive" }),
  ];

  const surplusRes = evaluatePurchaseCandidate(
    {
      category: "outerwear",
      season: "winter",
      color_primary: "beige",
      style: "casual",
      price_eur: 120,
    },
    surplusGarments,
    DEFAULT_TARGET_PROFILE,
  );
  assert.equal(surplusRes.verdict, "STOP");
  assert.equal(surplusRes.slot_status.state, "surplus");

  // Optimal slot (jeans_pants/all_season: min=3, max=6) with 2 normalized black duplicates ("black" + "charcoal")
  const duplicateGarments = [
    makeGarment({ id: "j1", category: "jeans_pants", season: "all_season", color_primary: "black" }),
    makeGarment({ id: "j2", category: "jeans_pants", season: "all_season", color_primary: "charcoal" }),
    makeGarment({ id: "j3", category: "jeans_pants", season: "all_season", color_primary: "navy" }),
  ];
  const dupRes = evaluatePurchaseCandidate(
    {
      category: "jeans_pants",
      season: "all_season",
      color_primary: "черен",
      style: "casual",
      price_eur: 60,
    },
    duplicateGarments,
    DEFAULT_TARGET_PROFILE,
  );
  assert.equal(dupRes.slot_status.state, "optimal");
  assert.equal(dupRes.exact_color_matches.length, 2);
  assert.equal(dupRes.verdict, "STOP");
});

test("THINK verdict: gap with overpriced item (>1.35x), low compatibility, duplicate color, or optimal without >=2 duplicates", () => {
  const baseGarments = [
    makeGarment({ id: "p1", category: "jeans_pants", season: "all_season", color_primary: "navy" }),
  ];

  // 1. Overpriced > 1.35x (tshirt target = 20 -> 1.35x = 27; price = 35)
  const overpriced = evaluatePurchaseCandidate(
    { category: "tshirt", season: "all_season", color_primary: "white", style: "casual", price_eur: 35 },
    baseGarments,
    DEFAULT_TARGET_PROFILE,
  );
  assert.equal(overpriced.verdict, "THINK");
  assert.equal(overpriced.budget_delta_eur, 15);

  // 2. Low color compatibility (< 65): red tshirt against green jeans
  const lowCompat = evaluatePurchaseCandidate(
    { category: "tshirt", season: "all_season", color_primary: "red", style: "casual", price_eur: 18 },
    [makeGarment({ id: "g1", category: "jeans_pants", season: "all_season", color_primary: "green" })],
    DEFAULT_TARGET_PROFILE,
  );
  assert.equal(lowCompat.compatibility.score_pct, 35);
  assert.equal(lowCompat.verdict, "THINK");

  // 3. Gap with 1 existing exact color match
  const hasOneDup = evaluatePurchaseCandidate(
    { category: "tshirt", season: "all_season", color_primary: "white", style: "casual", price_eur: 18 },
    [
      ...baseGarments,
      makeGarment({ id: "t1", category: "tshirt", season: "all_season", color_primary: "бял" }),
    ],
    DEFAULT_TARGET_PROFILE,
  );
  assert.equal(hasOneDup.exact_color_matches.length, 1);
  assert.equal(hasOneDup.verdict, "THINK");

  // 4. Optimal slot with 0 duplicates -> THINK (not STOP, not BUY)
  const optimalGarments = [
    makeGarment({ id: "o1", category: "outerwear", season: "winter", color_primary: "black" }),
    makeGarment({ id: "o2", category: "outerwear", season: "winter", color_primary: "navy" }),
  ];
  const optimalRes = evaluatePurchaseCandidate(
    { category: "outerwear", season: "winter", color_primary: "olive", style: "casual", price_eur: null },
    optimalGarments,
    DEFAULT_TARGET_PROFILE,
  );
  assert.equal(optimalRes.slot_status.state, "optimal");
  assert.equal(optimalRes.projected_cpw, null);
  assert.equal(optimalRes.budget_delta_eur, null);
  assert.equal(optimalRes.verdict, "THINK");
});

test("Strictly excludes non-active garments (declutter, repair, archive) from counts and duplicates", () => {
  const garments = [
    makeGarment({ id: "d1", category: "outerwear", season: "winter", color_primary: "black", status: "declutter" }),
    makeGarment({ id: "r1", category: "outerwear", season: "winter", color_primary: "black", status: "repair" }),
    makeGarment({ id: "a1", category: "outerwear", season: "winter", color_primary: "black", status: "archive" }),
    makeGarment({ id: "a2", category: "outerwear", season: "winter", color_primary: "black", status: "archive" }),
  ];

  // Because all 4 are non-active, outerwear/winter has active=0 (< min 1 = gap) and 0 active duplicates -> BUY
  const res = evaluatePurchaseCandidate(
    { category: "outerwear", season: "winter", color_primary: "black", style: "casual", price_eur: 150 },
    garments,
    DEFAULT_TARGET_PROFILE,
  );

  assert.equal(res.slot_status.state, "gap");
  assert.equal(res.slot_status.active, 0);
  assert.equal(res.exact_color_matches.length, 0);
  assert.equal(res.same_slot_items.length, 0);
  assert.equal(res.verdict, "BUY");
});

test("Fail-closed validation rejects invalid category, season, style, or non-finite/negative price", () => {
  assert.throws(
    () =>
      evaluatePurchaseCandidate(
        { category: "invalid_cat", season: "all_season", color_primary: "black", style: "casual", price_eur: 20 },
        [],
        DEFAULT_TARGET_PROFILE,
      ),
    SchemaValidationError,
  );
  assert.throws(
    () =>
      evaluatePurchaseCandidate(
        { category: "tshirt", season: "monsoon", color_primary: "black", style: "casual", price_eur: 20 },
        [],
        DEFAULT_TARGET_PROFILE,
      ),
    SchemaValidationError,
  );
  assert.throws(
    () =>
      evaluatePurchaseCandidate(
        { category: "tshirt", season: "all_season", color_primary: "black", style: "formal", price_eur: 20 },
        [],
        DEFAULT_TARGET_PROFILE,
      ),
    SchemaValidationError,
  );
  assert.throws(
    () =>
      evaluatePurchaseCandidate(
        { category: "tshirt", season: "all_season", color_primary: "black", style: "casual", price_eur: -10 },
        [],
        DEFAULT_TARGET_PROFILE,
      ),
    SchemaValidationError,
  );
  assert.throws(
    () =>
      evaluatePurchaseCandidate(
        { category: "tshirt", season: "all_season", color_primary: "black", style: "casual", price_eur: Number.NaN },
        [],
        DEFAULT_TARGET_PROFILE,
      ),
    SchemaValidationError,
  );
});
