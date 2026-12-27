/**
 * Pure Smart Laundry Buffer module (zero DOM dependencies).
 *
 * Persisted locally in IndexedDB `meta` under key `"laundry_state"` so it
 * never alters the canonical `wardrobe_bundle.json` SHA-256 parity with Python CLI.
 *
 * Fail-closed guarantees:
 *   - All functions are pure and immutable (never mutate input state).
 *   - `normalizeLaundryState` safely handles null/undefined/corrupt data and filters invalid entries.
 *   - Zero NaN or Infinity values.
 */

import { SchemaValidationError, utcNowIso } from "./schema.js";

export const LAUNDRY_META_KEY = "laundry_state";

/**
 * Default number of wears before a garment automatically moves into the laundry basket.
 * `null` means the category never auto-enters the laundry basket (manual toggle only).
 */
export const DEFAULT_LAUNDRY_THRESHOLDS = Object.freeze({
  tshirt: 1,
  shirt_polo: 1,
  activewear: 1,
  sweater_hoodie: 3,
  jeans_pants: 4,
  shorts: 4,
  outerwear: null,
  shoes: null,
  other: null,
});

function resolveTimestamp(nowIso) {
  if (nowIso === undefined || nowIso === null) {
    return utcNowIso();
  }
  if (typeof nowIso !== "string" || !nowIso.trim()) {
    throw new SchemaValidationError("Laundry timestamp nowIso must be a non-empty string.");
  }
  return nowIso.trim();
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Return a fresh empty laundry state.
 */
export function createEmptyLaundryState() {
  return { items: {} };
}

/**
 * Fail-closed normalization of raw laundry state loaded from IndexedDB or caller input.
 * Never throws for null/undefined/malformed top-level values; filters out invalid item entries.
 */
export function normalizeLaundryState(rawState) {
  if (!isPlainObject(rawState) || !isPlainObject(rawState.items)) {
    return createEmptyLaundryState();
  }

  const normalizedItems = {};
  for (const [rawId, rawEntry] of Object.entries(rawState.items)) {
    if (typeof rawId !== "string") {
      continue;
    }
    const garmentId = rawId.trim();
    if (!garmentId || !isPlainObject(rawEntry)) {
      continue;
    }

    const wears = rawEntry.wears_since_wash;
    const inLaundry = rawEntry.in_laundry;
    if (typeof wears !== "number" || !Number.isInteger(wears) || wears < 0) {
      continue;
    }
    if (typeof inLaundry !== "boolean") {
      continue;
    }

    let markedAt = null;
    if (typeof rawEntry.marked_at === "string" && rawEntry.marked_at.trim()) {
      markedAt = rawEntry.marked_at.trim();
    } else if (rawEntry.marked_at !== null && rawEntry.marked_at !== undefined) {
      continue;
    }

    normalizedItems[garmentId] = {
      wears_since_wash: wears,
      in_laundry: inLaundry,
      marked_at: inLaundry ? markedAt : null,
    };
  }

  return { items: normalizedItems };
}

/**
 * Return the auto-laundry wear threshold integer for a category, or `null` if never auto-laundered.
 */
export function getLaundryThreshold(category) {
  if (typeof category !== "string") {
    return null;
  }
  if (Object.prototype.hasOwnProperty.call(DEFAULT_LAUNDRY_THRESHOLDS, category)) {
    return DEFAULT_LAUNDRY_THRESHOLDS[category];
  }
  return null;
}

/**
 * Check whether a garment ID is currently marked as in the laundry basket.
 */
export function isGarmentInLaundry(laundryState, garmentId) {
  if (typeof garmentId !== "string" || !garmentId.trim()) {
    return false;
  }
  if (!isPlainObject(laundryState) || !isPlainObject(laundryState.items)) {
    return false;
  }
  const entry = laundryState.items[garmentId.trim()];
  return Boolean(entry && typeof entry === "object" && entry.in_laundry === true);
}

/**
 * Return a Set of IDs of active garments that are currently in the laundry basket.
 * When `activeGarments` is provided, restricts the Set strictly to `status === "active"` garments.
 */
export function getLaundryIds(laundryState, activeGarments) {
  const normalized = normalizeLaundryState(laundryState);
  const result = new Set();

  if (Array.isArray(activeGarments)) {
    for (const garment of activeGarments) {
      if (
        garment &&
        typeof garment.id === "string" &&
        garment.status === "active" &&
        isGarmentInLaundry(normalized, garment.id)
      ) {
        result.add(garment.id);
      }
    }
    return result;
  }

  for (const [id, entry] of Object.entries(normalized.items)) {
    if (entry.in_laundry === true) {
      result.add(id);
    }
  }
  return result;
}

/**
 * Record 1 wear for a garment in the laundry tracker.
 * Automatically marks `in_laundry = true` once `wears_since_wash >= threshold` (when threshold !== null).
 *
 * Returns `{ nextState, movedToLaundry, previousEntry }` for atomic 1-tap Undo support.
 */
export function recordWearInLaundry(laundryState, garment, nowIso = utcNowIso()) {
  if (!isPlainObject(garment) || typeof garment.id !== "string" || !garment.id.trim()) {
    throw new SchemaValidationError("recordWearInLaundry requires a garment with a valid id.");
  }

  const timestamp = resolveTimestamp(nowIso);
  const normalized = normalizeLaundryState(laundryState);
  const garmentId = garment.id.trim();
  const existing = normalized.items[garmentId] || null;
  const previousEntry = existing ? { ...existing } : null;

  const nextWears = (existing ? existing.wears_since_wash : 0) + 1;
  const threshold = getLaundryThreshold(garment.category);
  const wasInLaundry = Boolean(existing && existing.in_laundry);
  const reachedThreshold = threshold !== null && nextWears >= threshold;
  const nextInLaundry = wasInLaundry || reachedThreshold;
  const movedToLaundry = !wasInLaundry && nextInLaundry;
  const nextMarkedAt = nextInLaundry
    ? wasInLaundry && existing && existing.marked_at
      ? existing.marked_at
      : timestamp
    : null;

  const nextItems = {
    ...normalized.items,
    [garmentId]: {
      wears_since_wash: nextWears,
      in_laundry: nextInLaundry,
      marked_at: nextMarkedAt,
    },
  };

  return {
    nextState: { items: nextItems },
    movedToLaundry,
    previousEntry,
  };
}

/**
 * Pure 1-tap Undo helper: restores the exact previous laundry entry for `garmentId`,
 * or removes the key entirely when `previousEntry` is null/undefined.
 */
export function revertWearInLaundry(laundryState, garmentId, previousEntry) {
  const normalized = normalizeLaundryState(laundryState);
  if (typeof garmentId !== "string" || !garmentId.trim()) {
    return normalized;
  }

  const key = garmentId.trim();
  const nextItems = { ...normalized.items };

  if (previousEntry === null || previousEntry === undefined) {
    delete nextItems[key];
    return { items: nextItems };
  }

  const tempNormalized = normalizeLaundryState({ items: { [key]: previousEntry } });
  if (tempNormalized.items[key]) {
    nextItems[key] = tempNormalized.items[key];
  } else {
    delete nextItems[key];
  }

  return { items: nextItems };
}

/**
 * Manually move any garment (including outerwear/shoes) into or out of the laundry basket.
 * Moving out of laundry resets `wears_since_wash = 0` and clears `marked_at`.
 */
export function toggleLaundryManual(
  laundryState,
  garmentId,
  forceInLaundry = undefined,
  nowIso = utcNowIso(),
) {
  if (typeof garmentId !== "string" || !garmentId.trim()) {
    throw new SchemaValidationError("toggleLaundryManual requires a non-empty garmentId.");
  }
  if (forceInLaundry !== undefined && typeof forceInLaundry !== "boolean") {
    throw new SchemaValidationError("toggleLaundryManual forceInLaundry must be a boolean.");
  }

  const timestamp = resolveTimestamp(nowIso);
  const normalized = normalizeLaundryState(laundryState);
  const key = garmentId.trim();
  const existing = normalized.items[key] || null;
  const currentInLaundry = Boolean(existing && existing.in_laundry);
  const nextInLaundry =
    forceInLaundry === undefined ? !currentInLaundry : forceInLaundry;

  const nextEntry = nextInLaundry
    ? {
        wears_since_wash: existing ? existing.wears_since_wash : 0,
        in_laundry: true,
        marked_at: timestamp,
      }
    : {
        wears_since_wash: 0,
        in_laundry: false,
        marked_at: null,
      };

  return {
    items: {
      ...normalized.items,
      [key]: nextEntry,
    },
  };
}

/**
 * 1-tap "Пуснах пералня": resets `wears_since_wash = 0`, `in_laundry = false`, `marked_at = null`
 * for every garment currently in the laundry basket.
 * Garments not in the basket retain their partial wear count.
 */
export function washAllLaundry(laundryState) {
  const normalized = normalizeLaundryState(laundryState);
  const nextItems = {};

  for (const [id, entry] of Object.entries(normalized.items)) {
    if (entry.in_laundry) {
      nextItems[id] = {
        wears_since_wash: 0,
        in_laundry: false,
        marked_at: null,
      };
    } else {
      nextItems[id] = { ...entry };
    }
  }

  return { items: nextItems };
}

/**
 * Mark only the specified garment IDs as washed/clean (`wears_since_wash = 0, in_laundry = false`).
 */
export function washSelectedItems(laundryState, garmentIds) {
  const normalized = normalizeLaundryState(laundryState);
  const idSet = new Set();
  if (garmentIds instanceof Set || Array.isArray(garmentIds)) {
    for (const id of garmentIds) {
      if (typeof id === "string" && id.trim()) {
        idSet.add(id.trim());
      }
    }
  }

  if (idSet.size === 0) {
    return normalized;
  }

  const nextItems = {};
  for (const [id, entry] of Object.entries(normalized.items)) {
    if (idSet.has(id)) {
      nextItems[id] = {
        wears_since_wash: 0,
        in_laundry: false,
        marked_at: null,
      };
    } else {
      nextItems[id] = { ...entry };
    }
  }

  return { items: nextItems };
}

/**
 * Remove laundry entries belonging to deleted or non-active (`status !== "active"`) garments.
 */
export function pruneLaundryState(laundryState, garments) {
  const normalized = normalizeLaundryState(laundryState);
  const activeIds = new Set();
  if (Array.isArray(garments)) {
    for (const garment of garments) {
      if (garment && typeof garment.id === "string" && garment.status === "active") {
        activeIds.add(garment.id);
      }
    }
  }

  const nextItems = {};
  for (const [id, entry] of Object.entries(normalized.items)) {
    if (activeIds.has(id)) {
      nextItems[id] = { ...entry };
    }
  }

  return { items: nextItems };
}
