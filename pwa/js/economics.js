/**
 * Pure v2 Wardrobe Economics engine (zero DOM dependencies):
 *   - Cost-Per-Wear (CPW) in EUR (€)
 *   - 1-Tap Wear Tracking (`logWear`) & Undo protection (`decrementWear`)
 *   - Dust Detector (forgotten active garments unused >= thresholdDays)
 *   - Aggregate Wardrobe Economics KPIs & Best/Worst Value rankings
 *
 * Fail-closed guarantees:
 *   - All mutations validate garments through `schema.js` before returning.
 *   - Zero NaN or Infinity values can ever be emitted.
 *   - Strictly EUR currency; only `status === "active"` participates in capital/CPW metrics.
 */

import { utcNowIso, validateGarment } from "./schema.js";

export const DEFAULT_DUST_THRESHOLD_DAYS = 180;
const MS_PER_DAY = 86_400_000;
const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Round a finite number deterministically to 2 decimal places (EUR cents).
 * Throws RangeError on non-finite values so NaN/Infinity never propagate.
 */
export function round2(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    throw new RangeError(`Expected finite number for EUR rounding, got: ${String(value)}`);
  }
  const rounded = Math.round((num + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function resolveNowIso(nowIso) {
  if (nowIso === undefined || nowIso === null) {
    return utcNowIso();
  }
  if (typeof nowIso !== "string" || !nowIso.trim()) {
    throw new RangeError("nowIso must be a non-empty ISO-8601 timestamp string.");
  }
  return nowIso.trim();
}

/**
 * Parse an ISO-8601 date (`YYYY-MM-DD`) or timestamp string into UTC epoch milliseconds.
 * Returns null if the string is missing or unparseable.
 */
function parseTimestampMs(raw) {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const normalized = DATE_ONLY_REGEX.test(trimmed) ? `${trimmed}T00:00:00Z` : trimmed;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

function getSafeWearCount(garment) {
  if (garment && Number.isInteger(garment.wear_count) && garment.wear_count >= 0) {
    return garment.wear_count;
  }
  return 0;
}

function getValidPriceEur(garment) {
  if (!garment || garment.purchase_price_eur === null || garment.purchase_price_eur === undefined) {
    return null;
  }
  const price = garment.purchase_price_eur;
  if (typeof price !== "number" || !Number.isFinite(price) || price < 0) {
    return null;
  }
  return price;
}

function compareLex(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Calculate Cost-Per-Wear (EUR) for a single garment.
 *
 * - If `purchase_price_eur` is null/undefined (or invalid):
 *     `{ cpw_eur: null, is_unworn: wearCount === 0, has_price: false }`
 * - If `purchase_price_eur` is a valid number >= 0:
 *     `cpw_eur = round2(purchase_price_eur / Math.max(wearCount, 1))`
 *     `{ cpw_eur, is_unworn: wearCount === 0, has_price: true }`
 */
export function calculateCostPerWear(garment) {
  const wearCount = getSafeWearCount(garment);
  const priceEur = getValidPriceEur(garment);

  if (priceEur === null) {
    return {
      cpw_eur: null,
      is_unworn: wearCount === 0,
      has_price: false,
    };
  }

  const cpwEur = round2(priceEur / Math.max(wearCount, 1));
  return {
    cpw_eur: cpwEur,
    is_unworn: wearCount === 0,
    has_price: true,
  };
}

/**
 * Pure 1-tap wear increment:
 *   - wear_count + 1
 *   - last_worn_at = nowIso
 *   - updated_at = nowIso
 * Validates the resulting Garment via `schema.js` before returning.
 */
export function logWear(garment, nowIso = utcNowIso()) {
  const validated = validateGarment(garment, "LogWearGarment");
  const timestamp = resolveNowIso(nowIso);

  return validateGarment(
    {
      ...validated,
      wear_count: validated.wear_count + 1,
      last_worn_at: timestamp,
      updated_at: timestamp,
    },
    "LogWearGarment",
  );
}

/**
 * Pure Undo helper for accidental wear taps:
 *   - Decrements wear_count by 1 (floor at 0)
 *   - Restores previousLastWornAt (or null if resulting wear_count === 0)
 *   - Updates updated_at = nowIso
 * Validates the resulting Garment via `schema.js` before returning.
 */
export function decrementWear(garment, previousLastWornAt = null, nowIso = utcNowIso()) {
  const validated = validateGarment(garment, "DecrementWearGarment");
  const timestamp = resolveNowIso(nowIso);
  const nextWearCount = Math.max(0, validated.wear_count - 1);
  const nextLastWornAt = nextWearCount === 0 ? null : previousLastWornAt ?? null;

  return validateGarment(
    {
      ...validated,
      wear_count: nextWearCount,
      last_worn_at: nextLastWornAt,
      updated_at: timestamp,
    },
    "DecrementWearGarment",
  );
}

/**
 * Dust Detector: find active garments unused for at least `thresholdDays` days.
 *
 * Reference timestamp precedence per active garment:
 *   1. `last_worn_at` (when valid)
 *   2. `purchase_date` (when valid)
 *   3. `created_at` (fallback)
 *
 * Sorted by `days_unused` descending, then `frozen_value_eur` descending, then `id` ascending.
 */
export function detectDustItems(
  garments,
  nowIso = utcNowIso(),
  thresholdDays = DEFAULT_DUST_THRESHOLD_DAYS,
) {
  const safeGarments = Array.isArray(garments) ? garments : [];
  const resolvedNowIso = resolveNowIso(nowIso);
  const nowMs = parseTimestampMs(resolvedNowIso);
  if (nowMs === null) {
    throw new RangeError(`Invalid nowIso timestamp for detectDustItems: "${resolvedNowIso}"`);
  }
  if (typeof thresholdDays !== "number" || !Number.isFinite(thresholdDays) || thresholdDays < 0) {
    throw new RangeError(`Invalid thresholdDays for detectDustItems: ${String(thresholdDays)}`);
  }

  const dustItems = [];

  for (const garment of safeGarments) {
    if (!garment || garment.status !== "active") {
      continue;
    }

    const lastWornMs = parseTimestampMs(garment.last_worn_at);
    const purchaseDateMs = parseTimestampMs(garment.purchase_date);
    const createdAtMs = parseTimestampMs(garment.created_at);

    const refMs = lastWornMs ?? purchaseDateMs ?? createdAtMs;
    if (refMs === null) {
      continue;
    }

    const diffMs = nowMs - refMs;
    const daysUnused = diffMs <= 0 ? 0 : Math.floor(diffMs / MS_PER_DAY);

    if (daysUnused >= thresholdDays) {
      const priceEur = getValidPriceEur(garment);
      const frozenValueEur = priceEur !== null ? round2(priceEur) : 0;
      dustItems.push({
        garment,
        days_unused: daysUnused,
        frozen_value_eur: frozenValueEur,
      });
    }
  }

  dustItems.sort((a, b) => {
    if (b.days_unused !== a.days_unused) {
      return b.days_unused - a.days_unused;
    }
    if (b.frozen_value_eur !== a.frozen_value_eur) {
      return b.frozen_value_eur - a.frozen_value_eur;
    }
    return compareLex(String(a.garment.id || ""), String(b.garment.id || ""));
  });

  return dustItems;
}

/**
 * Calculate aggregate wardrobe economics strictly over `status === "active"` garments.
 */
export function calculateWardrobeEconomics(
  garments,
  nowIso = utcNowIso(),
  thresholdDays = DEFAULT_DUST_THRESHOLD_DAYS,
) {
  const safeGarments = Array.isArray(garments) ? garments : [];
  const activeGarments = safeGarments.filter((g) => g && g.status === "active");

  let pricedActiveCount = 0;
  let totalActiveCapitalRaw = 0;
  let totalWearsActive = 0;
  let pricedWornCapitalRaw = 0;
  let pricedWornWearsTotal = 0;

  const pricedEntries = [];

  for (const garment of activeGarments) {
    const wearCount = getSafeWearCount(garment);
    totalWearsActive += wearCount;

    const cpw = calculateCostPerWear(garment);
    if (cpw.has_price) {
      const priceEur = getValidPriceEur(garment);
      pricedActiveCount += 1;
      totalActiveCapitalRaw += priceEur;

      if (wearCount > 0) {
        pricedWornCapitalRaw += priceEur;
        pricedWornWearsTotal += wearCount;
      }

      pricedEntries.push({
        garment,
        cpw_eur: cpw.cpw_eur,
        is_unworn: cpw.is_unworn,
        wear_count: wearCount,
        purchase_price_eur: round2(priceEur),
      });
    }
  }

  const activeCount = activeGarments.length;
  const unpricedActiveCount = activeCount - pricedActiveCount;
  const totalActiveCapitalEur = round2(totalActiveCapitalRaw);
  const avgCpwEur =
    pricedWornWearsTotal > 0 ? round2(pricedWornCapitalRaw / pricedWornWearsTotal) : null;

  const dustItems = detectDustItems(activeGarments, nowIso, thresholdDays);
  const frozenCapitalEur = round2(
    dustItems.reduce((sum, entry) => sum + entry.frozen_value_eur, 0),
  );

  const bestValueItems = pricedEntries
    .filter((entry) => entry.wear_count >= 1)
    .sort((a, b) => {
      if (a.cpw_eur !== b.cpw_eur) return a.cpw_eur - b.cpw_eur;
      if (b.wear_count !== a.wear_count) return b.wear_count - a.wear_count;
      return compareLex(String(a.garment.id || ""), String(b.garment.id || ""));
    })
    .slice(0, 5);

  const worstValueItems = [...pricedEntries]
    .sort((a, b) => {
      if (b.cpw_eur !== a.cpw_eur) return b.cpw_eur - a.cpw_eur;
      if (a.is_unworn !== b.is_unworn) return a.is_unworn ? -1 : 1;
      if (a.wear_count !== b.wear_count) return a.wear_count - b.wear_count;
      return compareLex(String(a.garment.id || ""), String(b.garment.id || ""));
    })
    .slice(0, 5);

  return {
    active_count: activeCount,
    priced_active_count: pricedActiveCount,
    unpriced_active_count: unpricedActiveCount,
    total_active_capital_eur: totalActiveCapitalEur,
    total_wears_active: totalWearsActive,
    avg_cpw_eur: avgCpwEur,
    dust_items: dustItems,
    frozen_capital_eur: frozenCapitalEur,
    best_value_items: bestValueItems,
    worst_value_items: worstValueItems,
  };
}
