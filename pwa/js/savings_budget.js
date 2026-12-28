/**
 * Pure Saved EUR & Annual Wardrobe Budget module (zero DOM dependencies).
 *
 * Persisted locally in IndexedDB `meta` under key `"savings_budget_state"` so it
 * never alters the canonical `wardrobe_bundle.json` SHA-256 parity with Python CLI.
 *
 * Fail-closed guarantees:
 *   - All functions are pure and immutable (never mutate input state).
 *   - `normalizeSavingsBudgetState` safely handles null/undefined/corrupt inputs and filters invalid events.
 *   - `setAnnualBudget` and `recordAvoidedPurchase` strictly validate numeric bounds (no NaN/Infinity/negatives).
 */

import { round2 } from "./economics.js";
import {
  SchemaValidationError,
  VALID_CATEGORIES,
  VALID_SEASONS,
  formatLocalIsoDate,
  utcNowIso,
} from "./schema.js";

export const SAVINGS_BUDGET_META_KEY = "savings_budget_state";
export const VALID_SAVED_VERDICTS = Object.freeze(["STOP", "THINK", "BUY"]);

const YEAR_PREFIX_REGEX = /^(\d{4})/;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function round1(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    throw new RangeError(`Expected finite number for percentage rounding, got: ${String(value)}`);
  }
  const rounded = Math.round((num + Number.EPSILON) * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function resolveNowIso(nowIso) {
  if (nowIso === undefined || nowIso === null) {
    return utcNowIso();
  }
  if (typeof nowIso !== "string" || !nowIso.trim()) {
    throw new SchemaValidationError("Timestamp nowIso must be a non-empty ISO-8601 string.");
  }
  return nowIso.trim();
}

function extractYearFromIso(isoString) {
  const match = YEAR_PREFIX_REGEX.exec(isoString);
  if (!match) {
    throw new SchemaValidationError(`Cannot extract YYYY year from timestamp "${isoString}".`);
  }
  return match[1];
}

function normalizeEvent(raw) {
  if (!isPlainObject(raw)) {
    return null;
  }
  if (typeof raw.id !== "string" || !raw.id.trim()) {
    return null;
  }
  if (typeof raw.timestamp !== "string" || !raw.timestamp.trim()) {
    return null;
  }
  if (typeof raw.category !== "string" || !VALID_CATEGORIES.includes(raw.category)) {
    return null;
  }
  if (typeof raw.season !== "string" || !VALID_SEASONS.includes(raw.season)) {
    return null;
  }
  if (typeof raw.color_primary !== "string" || !raw.color_primary.trim()) {
    return null;
  }
  if (typeof raw.price_eur !== "number" || !Number.isFinite(raw.price_eur) || raw.price_eur <= 0) {
    return null;
  }
  if (typeof raw.verdict !== "string" || !VALID_SAVED_VERDICTS.includes(raw.verdict)) {
    return null;
  }

  let note = "";
  if (raw.note !== undefined && raw.note !== null) {
    if (typeof raw.note !== "string") {
      return null;
    }
    note = raw.note.trim();
  }

  return {
    id: raw.id.trim(),
    timestamp: raw.timestamp.trim(),
    category: raw.category,
    season: raw.season,
    color_primary: raw.color_primary.trim().toLowerCase(),
    price_eur: round2(raw.price_eur),
    verdict: raw.verdict,
    note,
  };
}

/**
 * Return a clean empty savings & annual budget state.
 */
export function createEmptySavingsBudgetState() {
  return {
    annual_budget_eur: null,
    saved_events: [],
  };
}

/**
 * Fail-closed normalization of raw savings/budget state loaded from IndexedDB.
 * Never throws for null/undefined/malformed data; filters out invalid event entries.
 */
export function normalizeSavingsBudgetState(raw) {
  if (!isPlainObject(raw)) {
    return createEmptySavingsBudgetState();
  }

  let annualBudgetEur = null;
  if (
    typeof raw.annual_budget_eur === "number" &&
    Number.isFinite(raw.annual_budget_eur) &&
    raw.annual_budget_eur >= 0
  ) {
    annualBudgetEur = round2(raw.annual_budget_eur);
  }

  const savedEvents = [];
  const seenIds = new Set();
  if (Array.isArray(raw.saved_events)) {
    for (const entry of raw.saved_events) {
      const normalized = normalizeEvent(entry);
      if (normalized && !seenIds.has(normalized.id)) {
        seenIds.add(normalized.id);
        savedEvents.push(normalized);
      }
    }
  }

  return {
    annual_budget_eur: annualBudgetEur,
    saved_events: savedEvents,
  };
}

/**
 * Set or clear the annual wardrobe spending limit in EUR.
 * Accepts `null` or a valid finite number >= 0 (rounded to 2 decimals).
 * Throws SchemaValidationError on negative, NaN, Infinity, or non-numeric values.
 */
export function setAnnualBudget(state, amountEur) {
  const normalized = normalizeSavingsBudgetState(state);

  if (amountEur === null) {
    return {
      annual_budget_eur: null,
      saved_events: normalized.saved_events.map((e) => ({ ...e })),
    };
  }

  if (typeof amountEur !== "number" || !Number.isFinite(amountEur) || amountEur < 0) {
    throw new SchemaValidationError(
      `Annual budget must be null or a finite number >= 0, got: ${String(amountEur)}.`,
    );
  }

  return {
    annual_budget_eur: round2(amountEur),
    saved_events: normalized.saved_events.map((e) => ({ ...e })),
  };
}

function buildDeterministicEventId(existingEvents, timestamp, category, season, priceEur) {
  const compactTs = timestamp.replace(/[^0-9]/g, "").slice(0, 14) || "00000000000000";
  const cents = Math.round(priceEur * 100);
  const baseId = `save_${compactTs}_${category}_${season}_${cents}`;
  const existingIds = new Set(existingEvents.map((e) => e.id));
  if (!existingIds.has(baseId)) {
    return baseId;
  }
  let suffix = 2;
  while (existingIds.has(`${baseId}_${suffix}`)) {
    suffix += 1;
  }
  return `${baseId}_${suffix}`;
}

/**
 * Record an avoided impulse purchase event in EUR (fail-closed, immutable).
 */
export function recordAvoidedPurchase(state, candidate, verdict, nowIso = utcNowIso()) {
  if (!isPlainObject(candidate)) {
    throw new SchemaValidationError("Avoided purchase candidate must be an object.");
  }

  if (typeof candidate.category !== "string" || !VALID_CATEGORIES.includes(candidate.category)) {
    throw new SchemaValidationError(
      `Invalid candidate category "${String(candidate.category)}". Allowed: ${VALID_CATEGORIES.join(", ")}.`,
    );
  }

  if (typeof candidate.season !== "string" || !VALID_SEASONS.includes(candidate.season)) {
    throw new SchemaValidationError(
      `Invalid candidate season "${String(candidate.season)}". Allowed: ${VALID_SEASONS.join(", ")}.`,
    );
  }

  if (
    typeof candidate.price_eur !== "number" ||
    !Number.isFinite(candidate.price_eur) ||
    candidate.price_eur <= 0
  ) {
    throw new SchemaValidationError(
      `Avoided purchase price_eur must be a finite number > 0, got: ${String(candidate.price_eur)}.`,
    );
  }

  const rawColor =
    candidate.color_primary === undefined || candidate.color_primary === null
      ? "other"
      : candidate.color_primary;
  if (typeof rawColor !== "string" || !rawColor.trim()) {
    throw new SchemaValidationError("Avoided purchase color_primary must be a non-empty string.");
  }

  if (typeof verdict !== "string" || !VALID_SAVED_VERDICTS.includes(verdict)) {
    throw new SchemaValidationError(
      `Invalid verdict "${String(verdict)}". Allowed: ${VALID_SAVED_VERDICTS.join(", ")}.`,
    );
  }

  let note = "";
  if (candidate.note !== undefined && candidate.note !== null) {
    if (typeof candidate.note !== "string") {
      throw new SchemaValidationError("Avoided purchase note must be a string.");
    }
    note = candidate.note.trim();
  }

  const timestamp = resolveNowIso(nowIso);
  // Ensure timestamp has valid YYYY prefix
  extractYearFromIso(timestamp);

  const normalized = normalizeSavingsBudgetState(state);
  const roundedPrice = round2(candidate.price_eur);
  const id = buildDeterministicEventId(
    normalized.saved_events,
    timestamp,
    candidate.category,
    candidate.season,
    roundedPrice,
  );

  const newEvent = {
    id,
    timestamp,
    category: candidate.category,
    season: candidate.season,
    color_primary: rawColor.trim().toLowerCase(),
    price_eur: roundedPrice,
    verdict,
    note,
  };

  return {
    annual_budget_eur: normalized.annual_budget_eur,
    saved_events: [...normalized.saved_events.map((e) => ({ ...e })), newEvent],
  };
}

/**
 * Remove a recorded avoided purchase event by `id` (pure, immutable).
 */
export function deleteAvoidedPurchase(state, eventId) {
  const normalized = normalizeSavingsBudgetState(state);
  const targetId = typeof eventId === "string" ? eventId.trim() : "";

  return {
    annual_budget_eur: normalized.annual_budget_eur,
    saved_events: normalized.saved_events
      .filter((event) => event.id !== targetId)
      .map((event) => ({ ...event })),
  };
}

/**
 * Calculate annual spent EUR, saved EUR, and budget utilization for the year of `nowIso`.
 *
 * - `spent_eur`: sum of `purchase_price_eur` (>= 0) for ALL garments (any status) whose
 *   `purchase_date` starts with `${year}-`.
 * - `saved_eur`: sum of `price_eur` for all `saved_events` whose `timestamp` starts with `${year}-`.
 */
export function calculateYearFinancialSummary(garments, savingsState, nowIso = null) {
  const year =
    nowIso === undefined || nowIso === null
      ? extractYearFromIso(formatLocalIsoDate())
      : extractYearFromIso(resolveNowIso(nowIso));
  const yearPrefix = `${year}-`;

  const safeGarments = Array.isArray(garments) ? garments : [];
  const normalizedSavings = normalizeSavingsBudgetState(savingsState);

  let spentRaw = 0;
  for (const garment of safeGarments) {
    if (!garment || typeof garment.purchase_date !== "string") {
      continue;
    }
    if (!garment.purchase_date.trim().startsWith(yearPrefix)) {
      continue;
    }
    const price = garment.purchase_price_eur;
    if (typeof price === "number" && Number.isFinite(price) && price >= 0) {
      spentRaw += price;
    }
  }

  const yearSavedEvents = normalizedSavings.saved_events.filter((event) =>
    event.timestamp.startsWith(yearPrefix),
  );
  const savedRaw = yearSavedEvents.reduce((sum, event) => sum + event.price_eur, 0);

  const spentEur = round2(spentRaw);
  const savedEur = round2(savedRaw);
  const avoidedCount = yearSavedEvents.length;
  const annualBudgetEur = normalizedSavings.annual_budget_eur;

  const remainingBudgetEur =
    annualBudgetEur !== null ? round2(annualBudgetEur - spentEur) : null;
  const budgetUsedPct =
    annualBudgetEur !== null && annualBudgetEur > 0
      ? round1((spentEur / annualBudgetEur) * 100)
      : null;
  const overBudget = annualBudgetEur !== null && spentEur > annualBudgetEur;

  return {
    year,
    spent_eur: spentEur,
    saved_eur: savedEur,
    avoided_count: avoidedCount,
    annual_budget_eur: annualBudgetEur,
    remaining_budget_eur: remainingBudgetEur,
    budget_used_pct: budgetUsedPct,
    over_budget: overBudget,
    year_saved_events: yearSavedEvents,
  };
}
