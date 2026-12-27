import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_TARGET_PROFILE, SchemaValidationError } from "../js/schema.js";
import {
  calculateTargetProfileMinBudgetEur,
  resetTargetProfileToDefault,
  updateTargetProfileRow,
} from "../js/target_editor.js";

test("updateTargetProfileRow edits a row immutably and keeps ideal_qty within [min_qty, max_qty]", () => {
  const original = resetTargetProfileToDefault();
  const updated = updateTargetProfileRow(original, 0, {
    min_qty: 12,
    max_qty: 16,
    est_unit_price_eur: 25.555,
  });

  // Original remains untouched
  assert.equal(original.targets[0].min_qty, 7);
  assert.equal(original.targets[0].max_qty, 14);
  assert.equal(original.targets[0].est_unit_price_eur, 20.0);

  // Updated row reflects patch + rounded EUR price + clamped ideal_qty (10 -> 12)
  assert.equal(updated.targets[0].min_qty, 12);
  assert.equal(updated.targets[0].ideal_qty, 12);
  assert.equal(updated.targets[0].max_qty, 16);
  assert.equal(updated.targets[0].est_unit_price_eur, 25.56);

  // Partial patch (only est_unit_price_eur)
  const partial = updateTargetProfileRow(updated, 1, { est_unit_price_eur: 50 });
  assert.equal(partial.targets[1].est_unit_price_eur, 50);
  assert.equal(partial.targets[1].min_qty, original.targets[1].min_qty);
  assert.equal(partial.targets[1].max_qty, original.targets[1].max_qty);
});

test("updateTargetProfileRow rejects invalid bounds, negative prices, NaN, and out-of-range indices fail-closed", () => {
  const profile = resetTargetProfileToDefault();

  // min_qty > max_qty
  assert.throws(
    () => updateTargetProfileRow(profile, 0, { min_qty: 15, max_qty: 10 }),
    SchemaValidationError,
  );

  // Negative est_unit_price_eur
  assert.throws(
    () => updateTargetProfileRow(profile, 0, { est_unit_price_eur: -1 }),
    SchemaValidationError,
  );

  // NaN & Infinity
  assert.throws(
    () => updateTargetProfileRow(profile, 0, { est_unit_price_eur: Number.NaN }),
    SchemaValidationError,
  );
  assert.throws(
    () => updateTargetProfileRow(profile, 0, { est_unit_price_eur: Number.POSITIVE_INFINITY }),
    SchemaValidationError,
  );

  // Non-integer min_qty / max_qty
  assert.throws(
    () => updateTargetProfileRow(profile, 0, { min_qty: 2.5 }),
    SchemaValidationError,
  );
  assert.throws(
    () => updateTargetProfileRow(profile, 0, { max_qty: -2 }),
    SchemaValidationError,
  );

  // Out-of-bounds rowIndex
  assert.throws(
    () => updateTargetProfileRow(profile, -1, { min_qty: 1 }),
    SchemaValidationError,
  );
  assert.throws(
    () => updateTargetProfileRow(profile, 99, { min_qty: 1 }),
    SchemaValidationError,
  );

  // Unknown patch field
  assert.throws(
    () => updateTargetProfileRow(profile, 0, { category: "shoes" }),
    SchemaValidationError,
  );
});

test("calculateTargetProfileMinBudgetEur computes exact sum(min_qty * est_unit_price_eur)", () => {
  const starter = resetTargetProfileToDefault();
  const expected = starter.targets.reduce(
    (sum, row) => sum + row.min_qty * row.est_unit_price_eur,
    0,
  );
  assert.equal(calculateTargetProfileMinBudgetEur(starter), expected);
  assert.equal(calculateTargetProfileMinBudgetEur(starter.targets), expected);

  const edited = updateTargetProfileRow(starter, 0, { min_qty: 5, est_unit_price_eur: 22.5 });
  const delta = 5 * 22.5 - 7 * 20.0;
  assert.equal(calculateTargetProfileMinBudgetEur(edited), expected + delta);
});

test("resetTargetProfileToDefault returns a fresh deep clone of the 12 starter EUR rows", () => {
  const cloneA = resetTargetProfileToDefault();
  const cloneB = resetTargetProfileToDefault();

  assert.equal(cloneA.currency, "EUR");
  assert.equal(cloneA.targets.length, 12);
  assert.deepEqual(cloneA, DEFAULT_TARGET_PROFILE);

  cloneA.targets[0].min_qty = 99;
  assert.equal(cloneB.targets[0].min_qty, 7);
});
