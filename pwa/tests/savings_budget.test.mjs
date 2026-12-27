import assert from "node:assert/strict";
import test from "node:test";

import {
  calculateYearFinancialSummary,
  createEmptySavingsBudgetState,
  deleteAvoidedPurchase,
  normalizeSavingsBudgetState,
  recordAvoidedPurchase,
  setAnnualBudget,
} from "../js/savings_budget.js";
import { SchemaValidationError, validateGarment } from "../js/schema.js";

function makeGarment(idx, overrides = {}) {
  const hexIdx = Number(idx).toString(16).padStart(4, "0");
  const sha = `b20000000000${hexIdx}${"0".repeat(48)}`;
  const id = sha.slice(0, 16);
  return validateGarment({
    id,
    file_sha256: sha,
    image_rel_path: `media_webp/${id}.webp`,
    category: "tshirt",
    season: "all_season",
    color_primary: "white",
    style: "casual",
    status: "active",
    review_state: "ok",
    review_reason: null,
    ai_confidence: 0.9,
    notes: "",
    purchase_price_eur: 40.0,
    purchase_date: "2026-04-10",
    wear_count: 3,
    last_worn_at: "2026-12-01T10:00:00Z",
    created_at: "2026-04-10T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    ...overrides,
  });
}

test("normalizeSavingsBudgetState safely handles null, undefined, and corrupt entries", () => {
  assert.deepEqual(normalizeSavingsBudgetState(null), createEmptySavingsBudgetState());
  assert.deepEqual(normalizeSavingsBudgetState(undefined), createEmptySavingsBudgetState());
  assert.deepEqual(normalizeSavingsBudgetState("bad"), createEmptySavingsBudgetState());

  const normalized = normalizeSavingsBudgetState({
    annual_budget_eur: -50,
    saved_events: [
      null,
      { id: "bad1", timestamp: "2026-05-01T10:00:00Z", category: "invalid", season: "summer", color_primary: "black", price_eur: 30, verdict: "STOP", note: "" },
      { id: "bad2", timestamp: "2026-05-01T10:00:00Z", category: "tshirt", season: "summer", color_primary: "black", price_eur: 0, verdict: "STOP", note: "" },
      { id: "good1", timestamp: "2026-05-01T10:00:00Z", category: "tshirt", season: "all_season", color_primary: "Navy", price_eur: 29.999, verdict: "STOP", note: "  skipped  " },
    ],
  });

  assert.equal(normalized.annual_budget_eur, null);
  assert.equal(normalized.saved_events.length, 1);
  assert.equal(normalized.saved_events[0].id, "good1");
  assert.equal(normalized.saved_events[0].color_primary, "navy");
  assert.equal(normalized.saved_events[0].price_eur, 30);
  assert.equal(normalized.saved_events[0].note, "skipped");
});

test("setAnnualBudget validates EUR limits fail-closed and supports null/zero/decimals", () => {
  const empty = createEmptySavingsBudgetState();
  const s1 = setAnnualBudget(empty, 600.126);
  assert.equal(s1.annual_budget_eur, 600.13);
  assert.equal(empty.annual_budget_eur, null); // immutable

  const sZero = setAnnualBudget(s1, 0);
  assert.equal(sZero.annual_budget_eur, 0);

  const sNull = setAnnualBudget(s1, null);
  assert.equal(sNull.annual_budget_eur, null);

  for (const badVal of [-1, -0.01, Number.NaN, Number.POSITIVE_INFINITY, "500", {}]) {
    assert.throws(() => setAnnualBudget(empty, badVal), SchemaValidationError);
  }
});

test("recordAvoidedPurchase and deleteAvoidedPurchase are deterministic, immutable, and fail-closed", () => {
  const base = createEmptySavingsBudgetState();
  const s1 = recordAvoidedPurchase(
    base,
    { category: "outerwear", season: "winter", color_primary: "Black", price_eur: 85.5, note: "Mall" },
    "STOP",
    "2026-11-15T14:00:00Z",
  );
  assert.equal(base.saved_events.length, 0);
  assert.equal(s1.saved_events.length, 1);
  assert.equal(s1.saved_events[0].price_eur, 85.5);
  assert.equal(s1.saved_events[0].color_primary, "black");

  // Recording an identical event at the exact same timestamp produces a distinct deterministic ID
  const s2 = recordAvoidedPurchase(
    s1,
    { category: "outerwear", season: "winter", color_primary: "Black", price_eur: 85.5 },
    "THINK",
    "2026-11-15T14:00:00Z",
  );
  assert.equal(s2.saved_events.length, 2);
  assert.notEqual(s2.saved_events[0].id, s2.saved_events[1].id);

  // Deleting removes only the matching event
  const s3 = deleteAvoidedPurchase(s2, s1.saved_events[0].id);
  assert.equal(s3.saved_events.length, 1);
  assert.equal(s3.saved_events[0].id, s2.saved_events[1].id);

  // Fail-closed rejections
  assert.throws(
    () =>
      recordAvoidedPurchase(
        base,
        { category: "tshirt", season: "all_season", color_primary: "white", price_eur: 0 },
        "STOP",
        "2026-11-15T14:00:00Z",
      ),
    SchemaValidationError,
  );
  assert.throws(
    () =>
      recordAvoidedPurchase(
        base,
        { category: "tshirt", season: "all_season", color_primary: "white", price_eur: -10 },
        "STOP",
        "2026-11-15T14:00:00Z",
      ),
    SchemaValidationError,
  );
  assert.throws(
    () =>
      recordAvoidedPurchase(
        base,
        { category: "bad_cat", season: "all_season", color_primary: "white", price_eur: 25 },
        "STOP",
        "2026-11-15T14:00:00Z",
      ),
    SchemaValidationError,
  );
  assert.throws(
    () =>
      recordAvoidedPurchase(
        base,
        { category: "tshirt", season: "bad_season", color_primary: "white", price_eur: 25 },
        "STOP",
        "2026-11-15T14:00:00Z",
      ),
    SchemaValidationError,
  );
  assert.throws(
    () =>
      recordAvoidedPurchase(
        base,
        { category: "tshirt", season: "all_season", color_primary: "white", price_eur: 25 },
        "INVALID",
        "2026-11-15T14:00:00Z",
      ),
    SchemaValidationError,
  );
});

test("calculateYearFinancialSummary isolates spent/saved EUR strictly by year and detects over-budget", () => {
  const garments = [
    makeGarment(1, { status: "active", purchase_price_eur: 120.0, purchase_date: "2026-03-10" }),
    makeGarment(2, { status: "declutter", purchase_price_eur: 80.5, purchase_date: "2026-08-22" }),
    makeGarment(3, { status: "repair", purchase_price_eur: 150.0, purchase_date: "2026-10-05" }),
    makeGarment(4, { status: "active", purchase_price_eur: 500.0, purchase_date: "2025-11-12" }), // previous year
    makeGarment(5, { status: "active", purchase_price_eur: null, purchase_date: "2026-05-01" }),
  ];

  let state = setAnnualBudget(createEmptySavingsBudgetState(), 500);
  state = recordAvoidedPurchase(
    state,
    { category: "shoes", season: "winter", color_primary: "black", price_eur: 110 },
    "STOP",
    "2026-09-10T10:00:00Z",
  );
  state = recordAvoidedPurchase(
    state,
    { category: "tshirt", season: "all_season", color_primary: "grey", price_eur: 35.5 },
    "THINK",
    "2026-10-01T12:00:00Z",
  );
  state = recordAvoidedPurchase(
    state,
    { category: "outerwear", season: "winter", color_primary: "navy", price_eur: 200 },
    "STOP",
    "2025-12-20T12:00:00Z", // previous year -> excluded from 2026
  );

  const summary2026 = calculateYearFinancialSummary(garments, state, "2026-12-27T12:00:00Z");
  assert.equal(summary2026.year, "2026");
  assert.equal(summary2026.spent_eur, 350.5); // 120 + 80.5 + 150
  assert.equal(summary2026.saved_eur, 145.5); // 110 + 35.5
  assert.equal(summary2026.avoided_count, 2);
  assert.equal(summary2026.annual_budget_eur, 500);
  assert.equal(summary2026.remaining_budget_eur, 149.5);
  assert.equal(summary2026.budget_used_pct, 70.1);
  assert.equal(summary2026.over_budget, false);

  // Over-budget check
  const tightState = setAnnualBudget(state, 300);
  const tightSummary = calculateYearFinancialSummary(garments, tightState, "2026-12-27T12:00:00Z");
  assert.equal(tightSummary.remaining_budget_eur, -50.5);
  assert.equal(tightSummary.over_budget, true);

  // Year 2025 isolation
  const summary2025 = calculateYearFinancialSummary(garments, state, "2025-12-31T23:59:59Z");
  assert.equal(summary2025.spent_eur, 500);
  assert.equal(summary2025.saved_eur, 200);
  assert.equal(summary2025.avoided_count, 1);

  // Zero annual budget should return budget_used_pct = null (no division by zero)
  const zeroState = setAnnualBudget(state, 0);
  const zeroSummary = calculateYearFinancialSummary(garments, zeroState, "2026-12-27T12:00:00Z");
  assert.equal(zeroSummary.budget_used_pct, null);
  assert.equal(zeroSummary.over_budget, true);
});
