/**
 * Pure In-App Target Profile Editor module (EUR, zero DOM dependencies).
 *
 * Allows fail-closed editing of `target_profile` directly on the phone while
 * preserving 100% schema.js + Python CLI (`cli/schemas.py`) SHA-256 parity.
 */

import { round2 } from "./economics.js";
import {
  MAX_PRICE_EUR,
  SchemaValidationError,
  cloneDefaultTargetProfile,
  validateTargetProfile,
} from "./schema.js";

const ALLOWED_PATCH_KEYS = new Set([
  "min_qty",
  "ideal_qty",
  "max_qty",
  "est_unit_price_eur",
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Immutably update a single target profile row by index with strict fail-closed validation.
 *
 * - Validates `rowIndex` bounds.
 * - Accepts partial patch `{ min_qty?, max_qty?, est_unit_price_eur?, ideal_qty? }`.
 * - Enforces:
 *     - `min_qty`: integer >= 0
 *     - `max_qty`: integer >= min_qty
 *     - `est_unit_price_eur`: finite number >= 0 (rounded to 2 decimals)
 *     - When `ideal_qty` is omitted, automatically clamps existing `ideal_qty` into `[min_qty, max_qty]`
 *       so canonical `min_qty <= ideal_qty <= max_qty` invariant always holds.
 * - Validates the entire updated TargetProfile via `validateTargetProfile` before returning.
 */
export function updateTargetProfileRow(targetProfile, rowIndex, patch) {
  const validatedProfile = validateTargetProfile(targetProfile, "TargetProfile");

  if (!Number.isInteger(rowIndex) || rowIndex < 0 || rowIndex >= validatedProfile.targets.length) {
    throw new SchemaValidationError(
      `Target profile rowIndex ${String(rowIndex)} is out of bounds (0..${validatedProfile.targets.length - 1}).`,
    );
  }

  if (!isPlainObject(patch)) {
    throw new SchemaValidationError("Target profile row patch must be a plain object.");
  }

  for (const key of Object.keys(patch)) {
    if (!ALLOWED_PATCH_KEYS.has(key)) {
      throw new SchemaValidationError(
        `Unexpected target profile row patch field "${key}". Allowed: min_qty, ideal_qty, max_qty, est_unit_price_eur.`,
      );
    }
  }

  const existingRow = validatedProfile.targets[rowIndex];

  let nextMinQty = existingRow.min_qty;
  if (patch.min_qty !== undefined) {
    if (typeof patch.min_qty !== "number" || !Number.isInteger(patch.min_qty) || patch.min_qty < 0) {
      throw new SchemaValidationError(
        `min_qty must be an integer >= 0, got: ${String(patch.min_qty)}.`,
      );
    }
    nextMinQty = patch.min_qty;
  }

  let nextMaxQty = existingRow.max_qty;
  if (patch.max_qty !== undefined) {
    if (typeof patch.max_qty !== "number" || !Number.isInteger(patch.max_qty) || patch.max_qty < 0) {
      throw new SchemaValidationError(
        `max_qty must be an integer >= 0, got: ${String(patch.max_qty)}.`,
      );
    }
    nextMaxQty = patch.max_qty;
  }

  if (nextMaxQty < nextMinQty) {
    throw new SchemaValidationError(
      `max_qty (${nextMaxQty}) cannot be smaller than min_qty (${nextMinQty}) for ${existingRow.category}/${existingRow.season}.`,
    );
  }

  let nextIdealQty = existingRow.ideal_qty;
  if (patch.ideal_qty !== undefined) {
    if (
      typeof patch.ideal_qty !== "number" ||
      !Number.isInteger(patch.ideal_qty) ||
      patch.ideal_qty < nextMinQty ||
      patch.ideal_qty > nextMaxQty
    ) {
      throw new SchemaValidationError(
        `ideal_qty (${String(patch.ideal_qty)}) must be an integer between min_qty (${nextMinQty}) and max_qty (${nextMaxQty}).`,
      );
    }
    nextIdealQty = patch.ideal_qty;
  } else {
    nextIdealQty = Math.min(nextMaxQty, Math.max(nextMinQty, existingRow.ideal_qty));
  }

  let nextUnitPriceEur = existingRow.est_unit_price_eur;
  if (patch.est_unit_price_eur !== undefined) {
    if (
      typeof patch.est_unit_price_eur !== "number" ||
      !Number.isFinite(patch.est_unit_price_eur) ||
      patch.est_unit_price_eur < 0 ||
      patch.est_unit_price_eur > MAX_PRICE_EUR
    ) {
      throw new SchemaValidationError(
        `est_unit_price_eur must be a finite number between 0 and ${MAX_PRICE_EUR}, got: ${String(patch.est_unit_price_eur)}.`,
      );
    }
    nextUnitPriceEur = round2(patch.est_unit_price_eur);
  }

  const nextTargets = validatedProfile.targets.map((row, idx) =>
    idx === rowIndex
      ? {
          ...row,
          min_qty: nextMinQty,
          ideal_qty: nextIdealQty,
          max_qty: nextMaxQty,
          est_unit_price_eur: nextUnitPriceEur,
        }
      : { ...row },
  );

  return validateTargetProfile(
    {
      schema_version: validatedProfile.schema_version,
      profile_name: validatedProfile.profile_name,
      currency: validatedProfile.currency,
      targets: nextTargets,
    },
    "UpdatedTargetProfile",
  );
}

/**
 * Calculate the baseline minimum capsule budget in EUR: sum(min_qty * est_unit_price_eur).
 * Accepts either a canonical TargetProfile object or a targets array.
 */
export function calculateTargetProfileMinBudgetEur(targetProfile) {
  const rows = Array.isArray(targetProfile)
    ? targetProfile
    : targetProfile && Array.isArray(targetProfile.targets)
      ? targetProfile.targets
      : null;

  if (!rows) {
    throw new SchemaValidationError(
      "calculateTargetProfileMinBudgetEur requires a TargetProfile object or targets array.",
    );
  }

  let totalRaw = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (
      !row ||
      typeof row.min_qty !== "number" ||
      !Number.isFinite(row.min_qty) ||
      row.min_qty < 0 ||
      typeof row.est_unit_price_eur !== "number" ||
      !Number.isFinite(row.est_unit_price_eur) ||
      row.est_unit_price_eur < 0
    ) {
      throw new SchemaValidationError(
        `Invalid target row at index ${i} for minimum budget calculation.`,
      );
    }
    totalRaw += row.min_qty * row.est_unit_price_eur;
  }

  return round2(totalRaw);
}

/**
 * Return a deep mutable clone of the starter 12-row EUR DEFAULT_TARGET_PROFILE.
 */
export function resetTargetProfileToDefault() {
  return cloneDefaultTargetProfile();
}
