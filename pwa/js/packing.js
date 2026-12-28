/**
 * Pure Carry-On Packing Generator (zero DOM dependencies).
 *
 * Builds a minimal, color-cohesive carry-on backpack capsule from `status === "active"`
 * garments while reporting missing slots and unavailable (`repair` / `declutter`) items.
 *
 * Fail-closed guarantees:
 *   - Strict validation of days (integer 1..14), climate, trip_type, include_rain_layer.
 *   - Zero duplicate garment IDs in the generated capsule.
 *   - Zero NaN or Infinity values.
 */

import { getColorGroup, normalizeColor, scoreColorPair } from "./color_harmony.js";
import { isGarmentInLaundry, normalizeLaundryState } from "./laundry.js";
import { SchemaValidationError } from "./schema.js";

export const PACKING_META_KEY = "active_packing_list";

export const VALID_CLIMATES = Object.freeze(["cold", "mild", "warm"]);
export const VALID_TRIP_TYPES = Object.freeze(["city", "business", "active"]);

/**
 * Fail-closed normalization of persisted carry-on packing state from IndexedDB or Master backups.
 */
export function normalizePackingListState(saved) {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
    return null;
  }
  const opts = saved.options && typeof saved.options === "object" ? saved.options : {};
  const days =
    Number.isInteger(opts.days) && opts.days >= 1 && opts.days <= 14 ? opts.days : 5;
  const climate = VALID_CLIMATES.includes(opts.climate) ? opts.climate : "mild";
  const tripType = VALID_TRIP_TYPES.includes(opts.trip_type) ? opts.trip_type : "city";
  const includeRainLayer = Boolean(opts.include_rain_layer);
  const includeLaundry = Boolean(opts.include_laundry);

  const items = Array.isArray(saved.items)
    ? saved.items.filter((entry) => entry && typeof entry.garment_id === "string")
    : [];
  const checkedIds = Array.isArray(saved.checked_ids)
    ? saved.checked_ids.filter((id) => typeof id === "string")
    : [];

  return {
    options: {
      days,
      climate,
      trip_type: tripType,
      include_rain_layer: includeRainLayer,
      include_laundry: includeLaundry,
    },
    items,
    checked_ids: checkedIds,
    cohesion_score_pct:
      typeof saved.cohesion_score_pct === "number" && Number.isFinite(saved.cohesion_score_pct)
        ? saved.cohesion_score_pct
        : null,
    missing_slots: Array.isArray(saved.missing_slots) ? saved.missing_slots : [],
    excluded_unavailable: Array.isArray(saved.excluded_unavailable)
      ? saved.excluded_unavailable
      : [],
    excluded_laundry: Array.isArray(saved.excluded_laundry) ? saved.excluded_laundry : [],
    generated_at: typeof saved.generated_at === "string" ? saved.generated_at : null,
  };
}

export const CLIMATE_LABELS = Object.freeze({
  cold: "Студено",
  mild: "Преходно",
  warm: "Топло",
});

export const TRIP_TYPE_LABELS = Object.freeze({
  city: "Градски",
  business: "Бизнес",
  active: "Активен",
});

const TOP_CATEGORIES = new Set(["tshirt", "shirt_polo", "sweater_hoodie", "activewear"]);
const BOTTOM_CATEGORIES = new Set(["jeans_pants", "shorts"]);

function validateOptions(options) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new SchemaValidationError("Packing options must be an object.");
  }

  const { days, climate, trip_type: tripType } = options;
  const includeRainLayer =
    options.include_rain_layer === undefined ? false : options.include_rain_layer;
  const includeLaundry =
    options.include_laundry === undefined ? false : options.include_laundry;

  if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 14) {
    throw new SchemaValidationError(
      `Packing options.days must be an integer between 1 and 14, got: ${String(days)}.`,
    );
  }

  if (typeof climate !== "string" || !VALID_CLIMATES.includes(climate)) {
    throw new SchemaValidationError(
      `Packing options.climate must be one of ${VALID_CLIMATES.join(", ")}, got: ${String(climate)}.`,
    );
  }

  if (typeof tripType !== "string" || !VALID_TRIP_TYPES.includes(tripType)) {
    throw new SchemaValidationError(
      `Packing options.trip_type must be one of ${VALID_TRIP_TYPES.join(", ")}, got: ${String(tripType)}.`,
    );
  }

  if (typeof includeRainLayer !== "boolean") {
    throw new SchemaValidationError("Packing options.include_rain_layer must be a boolean.");
  }

  if (typeof includeLaundry !== "boolean") {
    throw new SchemaValidationError("Packing options.include_laundry must be a boolean.");
  }

  return {
    days,
    climate,
    trip_type: tripType,
    include_rain_layer: includeRainLayer,
    include_laundry: includeLaundry,
  };
}

function styleBonus(style, tripType) {
  if (tripType === "business") {
    if (style === "smart_casual") return 24;
    if (style === "casual") return 8;
    if (style === "sport") return -12;
    return -20;
  }
  if (tripType === "active") {
    if (style === "sport") return 24;
    if (style === "casual") return 10;
    if (style === "smart_casual") return -6;
    return -16;
  }
  // city
  if (style === "casual") return 18;
  if (style === "smart_casual") return 16;
  if (style === "sport") return 4;
  return -18;
}

function seasonPreferenceBonus(season, preferredSeasons) {
  const idx = preferredSeasons.indexOf(season);
  if (idx === -1) return -100;
  return Math.max(0, 20 - idx * 6);
}

function compareLex(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function buildSlotPlan(config) {
  const { days, climate, trip_type: tripType, include_rain_layer: includeRainLayer } = config;
  const slots = [];

  // 1. Bottoms
  if (climate === "warm") {
    if (tripType === "business") {
      slots.push({
        slot_label: "Дънки / панталони",
        role: "bottom",
        category: "jeans_pants",
        needed: Math.min(Math.ceil(days / 3), 2),
        allowedSeasons: ["summer", "all_season", "transitional"],
        transitFirst: false,
      });
    } else {
      slots.push({
        slot_label: "Къси панталони",
        role: "bottom",
        category: "shorts",
        needed: Math.min(Math.max(1, Math.ceil(days / 3)), 3),
        allowedSeasons: ["summer", "all_season", "transitional"],
        transitFirst: false,
      });
      slots.push({
        slot_label: "Дънки / панталони",
        role: "bottom",
        category: "jeans_pants",
        needed: 1,
        allowedSeasons: ["summer", "all_season", "transitional"],
        transitFirst: false,
      });
    }
  } else {
    const bottomSeasons =
      climate === "cold"
        ? ["winter", "all_season", "transitional"]
        : ["all_season", "transitional", "winter", "summer"];
    slots.push({
      slot_label: "Дънки / панталони",
      role: "bottom",
      category: "jeans_pants",
      needed: Math.min(Math.max(1, Math.ceil(days / 3)), 3),
      allowedSeasons: bottomSeasons,
      transitFirst: false,
    });
  }

  // 2. Tops (total = min(days, 6))
  const totalTops = Math.min(days, 6);
  const topSeasons =
    climate === "warm"
      ? ["summer", "all_season", "transitional"]
      : climate === "cold"
        ? ["all_season", "winter", "transitional", "summer"]
        : ["all_season", "transitional", "summer", "winter"];

  if (tripType === "business") {
    const shirtPoloNeeded = Math.ceil(totalTops / 2);
    const tshirtNeeded = totalTops - shirtPoloNeeded;
    if (shirtPoloNeeded > 0) {
      slots.push({
        slot_label: "Ризи / поло",
        role: "top",
        category: "shirt_polo",
        needed: shirtPoloNeeded,
        allowedSeasons: topSeasons,
        transitFirst: false,
      });
    }
    if (tshirtNeeded > 0) {
      slots.push({
        slot_label: "Тениски",
        role: "top",
        category: "tshirt",
        needed: tshirtNeeded,
        allowedSeasons: topSeasons,
        transitFirst: false,
      });
    }
  } else if (tripType === "active") {
    const activewearNeeded = Math.min(Math.ceil(days / 2), 3, totalTops);
    const tshirtNeeded = totalTops - activewearNeeded;
    if (activewearNeeded > 0) {
      slots.push({
        slot_label: "Спортни горнища",
        role: "top",
        category: "activewear",
        needed: activewearNeeded,
        allowedSeasons: topSeasons,
        transitFirst: false,
      });
    }
    if (tshirtNeeded > 0) {
      slots.push({
        slot_label: "Тениски",
        role: "top",
        category: "tshirt",
        needed: tshirtNeeded,
        allowedSeasons: topSeasons,
        transitFirst: false,
      });
    }
  } else {
    // city: mostly tshirt + 1-2 shirt_polo
    const shirtPoloNeeded = totalTops <= 1 ? 0 : totalTops >= 5 ? 2 : 1;
    const tshirtNeeded = totalTops - shirtPoloNeeded;
    if (tshirtNeeded > 0) {
      slots.push({
        slot_label: "Тениски",
        role: "top",
        category: "tshirt",
        needed: tshirtNeeded,
        allowedSeasons: topSeasons,
        transitFirst: false,
      });
    }
    if (shirtPoloNeeded > 0) {
      slots.push({
        slot_label: "Ризи / поло",
        role: "top",
        category: "shirt_polo",
        needed: shirtPoloNeeded,
        allowedSeasons: topSeasons,
        transitFirst: false,
      });
    }
  }

  // 3. Mid layer (sweater_hoodie)
  const midNeeded =
    climate === "cold"
      ? Math.min(Math.ceil(days / 2), 3)
      : climate === "mild"
        ? days >= 4
          ? 2
          : 1
        : days >= 5
          ? 1
          : 0;
  if (midNeeded > 0) {
    const midSeasons =
      climate === "cold"
        ? ["winter", "transitional", "all_season"]
        : climate === "mild"
          ? ["transitional", "winter", "all_season"]
          : ["transitional", "all_season"];
    slots.push({
      slot_label: "Среден слой (пуловер / суичър)",
      role: "mid",
      category: "sweater_hoodie",
      needed: midNeeded,
      allowedSeasons: midSeasons,
      transitFirst: false,
    });
  }

  // 4. Outerwear
  const outerwearNeeded =
    climate === "cold" || climate === "mild" ? 1 : includeRainLayer ? 1 : 0;
  if (outerwearNeeded > 0) {
    const outerwearSeasons =
      climate === "cold"
        ? ["winter", "transitional", "all_season"]
        : climate === "mild"
          ? ["transitional", "winter", "all_season"]
          : ["transitional", "all_season"];
    slots.push({
      slot_label: climate === "warm" ? "Слой за дъжд / вятър" : "Връхна дреха (яке / палто)",
      role: "outerwear",
      category: "outerwear",
      needed: outerwearNeeded,
      allowedSeasons: outerwearSeasons,
      transitFirst: true,
    });
  }

  // 5. Shoes (1 transit + 1 extra when days >= 4 or active; max 2)
  const shoesNeeded = days >= 4 || tripType === "active" ? 2 : 1;
  const shoeSeasons =
    climate === "cold"
      ? ["winter", "transitional", "all_season"]
      : climate === "mild"
        ? ["transitional", "all_season", "winter", "summer"]
        : ["summer", "transitional", "all_season"];
  slots.push({
    slot_label: "Обувки",
    role: "shoes",
    category: "shoes",
    needed: shoesNeeded,
    allowedSeasons: shoeSeasons,
    transitFirst: true,
  });

  return slots;
}

function isComplementaryPackedPair(gA, gB) {
  const catA = gA.category;
  const catB = gB.category;
  if (BOTTOM_CATEGORIES.has(catA) && !BOTTOM_CATEGORIES.has(catB)) return true;
  if (BOTTOM_CATEGORIES.has(catB) && !BOTTOM_CATEGORIES.has(catA)) return true;
  if (TOP_CATEGORIES.has(catA) && (catB === "outerwear" || catB === "shoes")) return true;
  if (TOP_CATEGORIES.has(catB) && (catA === "outerwear" || catA === "shoes")) return true;
  return false;
}

function computeCapsuleCohesionPct(items) {
  if (items.length < 2) {
    return null;
  }

  let compSum = 0;
  let compCount = 0;
  let allSum = 0;
  let allCount = 0;

  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const gA = items[i].garment;
      const gB = items[j].garment;
      const score = scoreColorPair(gA.color_primary, gB.color_primary);
      allSum += score;
      allCount += 1;
      if (isComplementaryPackedPair(gA, gB)) {
        compSum += score;
        compCount += 1;
      }
    }
  }

  if (compCount > 0) {
    return Math.round(compSum / compCount);
  }
  return allCount > 0 ? Math.round(allSum / allCount) : null;
}

/**
 * Generate a minimal, color-cohesive carry-on backpack capsule.
 *
 * @param {{ days: number, climate: "cold" | "mild" | "warm", trip_type: "city" | "business" | "active", include_rain_layer?: boolean, include_laundry?: boolean }} options
 * @param {Array<object>} garments
 * @param {object | null} [laundryState=null]
 * @returns {{
 *   config: { days: number, climate: string, trip_type: string, include_rain_layer: boolean, include_laundry: boolean },
 *   items: Array<{ slot_label: string, garment: object, transit_wear: boolean }>,
 *   total_items: number,
 *   cohesion_score_pct: number | null,
 *   missing_slots: Array<{ slot_label: string, needed: number, found: number }>,
 *   excluded_unavailable: Array<{ slot_label: string, garment: object }>,
 *   excluded_laundry: Array<{ slot_label: string, garment: object }>,
 * }}
 */
export function generateCarryOnCapsule(options, garments, laundryState = null) {
  const config = validateOptions(options);
  const safeGarments = Array.isArray(garments) ? garments : [];
  const normLaundry = laundryState ? normalizeLaundryState(laundryState) : null;
  const filterLaundry = Boolean(normLaundry && !config.include_laundry);

  const allActiveGarments = safeGarments.filter((g) => g && g.status === "active");
  const activeGarments = filterLaundry
    ? allActiveGarments.filter((g) => !isGarmentInLaundry(normLaundry, g.id))
    : allActiveGarments;
  const laundryActiveGarments = filterLaundry
    ? allActiveGarments.filter((g) => isGarmentInLaundry(normLaundry, g.id))
    : [];
  const unavailableGarments = safeGarments.filter(
    (g) => g && (g.status === "repair" || g.status === "declutter"),
  );

  const slotPlan = buildSlotPlan(config);
  const usedIds = new Set();
  const excludedIds = new Set();
  const excludedLaundryIds = new Set();

  const items = [];
  const selectedBottoms = [];
  const missingSlots = [];
  const excludedUnavailable = [];
  const excludedLaundry = [];

  for (const slot of slotPlan) {
    const allowedSeasonSet = new Set(slot.allowedSeasons);

    // Collect repair/declutter warnings for items that would otherwise fit this slot
    for (const unavailable of unavailableGarments) {
      if (
        !excludedIds.has(unavailable.id) &&
        unavailable.category === slot.category &&
        allowedSeasonSet.has(unavailable.season)
      ) {
        excludedIds.add(unavailable.id);
        excludedUnavailable.push({
          slot_label: slot.slot_label,
          garment: unavailable,
        });
      }
    }

    // Collect laundry warnings for active items in the laundry basket that fit this slot
    for (const dirty of laundryActiveGarments) {
      if (
        !excludedLaundryIds.has(dirty.id) &&
        dirty.category === slot.category &&
        allowedSeasonSet.has(dirty.season)
      ) {
        excludedLaundryIds.add(dirty.id);
        excludedLaundry.push({
          slot_label: slot.slot_label,
          garment: dirty,
        });
      }
    }

    const pickedForSlot = [];
    const pickedColorsInSlot = new Set();

    for (let pickIdx = 0; pickIdx < slot.needed; pickIdx += 1) {
      const candidates = activeGarments.filter(
        (g) =>
          !usedIds.has(g.id) &&
          g.category === slot.category &&
          allowedSeasonSet.has(g.season),
      );

      if (candidates.length === 0) {
        break;
      }

      candidates.sort((a, b) => {
        const scoreA = scoreCandidateForSlot(a, {
          slot,
          tripType: config.trip_type,
          selectedBottoms,
          pickedItems: items,
          pickedColorsInSlot,
        });
        const scoreB = scoreCandidateForSlot(b, {
          slot,
          tripType: config.trip_type,
          selectedBottoms,
          pickedItems: items,
          pickedColorsInSlot,
        });
        if (scoreB !== scoreA) {
          return scoreB - scoreA;
        }
        return compareLex(String(a.id || ""), String(b.id || ""));
      });

      const chosen = candidates[0];
      usedIds.add(chosen.id);
      pickedColorsInSlot.add(normalizeColor(chosen.color_primary));
      pickedForSlot.push(chosen);

      if (slot.role === "bottom") {
        selectedBottoms.push(chosen);
      }

      items.push({
        slot_label: slot.slot_label,
        garment: chosen,
        transit_wear: Boolean(slot.transitFirst && pickIdx === 0),
      });
    }

    if (pickedForSlot.length < slot.needed) {
      missingSlots.push({
        slot_label: slot.slot_label,
        needed: slot.needed,
        found: pickedForSlot.length,
      });
    }
  }

  return {
    config,
    items,
    total_items: items.length,
    cohesion_score_pct: computeCapsuleCohesionPct(items),
    missing_slots: missingSlots,
    excluded_unavailable: excludedUnavailable,
    excluded_laundry: excludedLaundry,
  };
}

function scoreCandidateForSlot(
  garment,
  { slot, tripType, selectedBottoms, pickedItems, pickedColorsInSlot },
) {
  const normColor = normalizeColor(garment.color_primary);
  const isNeutral = getColorGroup(normColor) === "neutral";
  const seasonScore = seasonPreferenceBonus(garment.season, slot.allowedSeasons);
  const styleScore = styleBonus(garment.style, tripType);
  const varietyBonus = pickedColorsInSlot.has(normColor) ? 0 : 6;

  if (slot.role === "bottom") {
    const neutralityScore = isNeutral ? 45 : 15;
    return neutralityScore + seasonScore + styleScore + varietyBonus;
  }

  // Primary driver for non-bottoms: highest color harmony with selected bottoms
  let bottomHarmonyScore = isNeutral ? 85 : 70;
  if (selectedBottoms.length > 0) {
    let sum = 0;
    for (const bottom of selectedBottoms) {
      sum += scoreColorPair(garment.color_primary, bottom.color_primary);
    }
    bottomHarmonyScore = sum / selectedBottoms.length;
  }

  // Secondary capsule cohesion bonus across already selected items
  let capsuleHarmonyBonus = 0;
  if (pickedItems.length > 0) {
    let sum = 0;
    for (const entry of pickedItems) {
      sum += scoreColorPair(garment.color_primary, entry.garment.color_primary);
    }
    capsuleHarmonyBonus = (sum / pickedItems.length) * 0.15;
  }

  return bottomHarmonyScore + capsuleHarmonyBonus + seasonScore + styleScore + varietyBonus;
}
