/**
 * Pure Daily Outfit Advisor + Anchor-Piece + Lookbook module (zero DOM dependencies).
 *
 * Uses `color_harmony.js` (`scoreColorPair`, `getColorGroup`) and `laundry.js`
 * (`isGarmentInLaundry`, `normalizeLaundryState`).
 *
 * Fail-closed guarantees:
 *   - Strict validation of temp, occasion, rain_wind, max_variants, include_laundry, now_iso.
 *   - Operates strictly on `status === "active"` garments.
 *   - Zero duplicate garment IDs within an outfit; zero duplicate signatures across variants.
 *   - Zero NaN or Infinity values.
 */

import { getColorGroup, scoreColorPair } from "./color_harmony.js";
import { isGarmentInLaundry, normalizeLaundryState } from "./laundry.js";
import { STATUS_LABELS, SchemaValidationError, utcNowIso } from "./schema.js";

export const SAVED_OUTFITS_META_KEY = "saved_outfits";

export const VALID_TEMPS = Object.freeze(["cold", "mild", "warm"]);
export const VALID_OCCASIONS = Object.freeze(["office", "casual", "sport", "home"]);

export const TEMP_LABELS = Object.freeze({
  cold: "Студено < 8°C",
  mild: "Преходно 8–18°C",
  warm: "Топло > 18°C",
});

export const OCCASION_LABELS = Object.freeze({
  office: "Офис",
  casual: "Ежедневен",
  sport: "Спорт",
  home: "Вкъщи",
});

export const SLOT_LABELS = Object.freeze({
  base_top: "Основно горнище",
  bottom: "Долнище",
  mid_layer: "Среден слой",
  outerwear: "Връхна дреха",
  shoes: "Обувки",
  other: "Акцент / Други",
});

const MS_PER_DAY = 86_400_000;
const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function compareLex(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.min(max, value));
}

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

function validateAdvisorOptions(options) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new SchemaValidationError("Outfit advisor options must be an object.");
  }

  const { temp, occasion } = options;
  if (typeof temp !== "string" || !VALID_TEMPS.includes(temp)) {
    throw new SchemaValidationError(
      `Outfit advisor options.temp must be one of ${VALID_TEMPS.join(", ")}, got: ${String(temp)}.`,
    );
  }
  if (typeof occasion !== "string" || !VALID_OCCASIONS.includes(occasion)) {
    throw new SchemaValidationError(
      `Outfit advisor options.occasion must be one of ${VALID_OCCASIONS.join(", ")}, got: ${String(occasion)}.`,
    );
  }

  const rainWind = options.rain_wind === undefined ? false : options.rain_wind;
  if (typeof rainWind !== "boolean") {
    throw new SchemaValidationError("Outfit advisor options.rain_wind must be a boolean.");
  }

  const includeLaundry = options.include_laundry === undefined ? false : options.include_laundry;
  if (typeof includeLaundry !== "boolean") {
    throw new SchemaValidationError("Outfit advisor options.include_laundry must be a boolean.");
  }

  const maxVariants = options.max_variants === undefined ? 3 : options.max_variants;
  if (
    typeof maxVariants !== "number" ||
    !Number.isInteger(maxVariants) ||
    maxVariants < 1 ||
    maxVariants > 5
  ) {
    throw new SchemaValidationError(
      `Outfit advisor options.max_variants must be an integer between 1 and 5, got: ${String(maxVariants)}.`,
    );
  }

  let anchorGarmentId = null;
  if (options.anchor_garment_id !== undefined && options.anchor_garment_id !== null) {
    if (typeof options.anchor_garment_id !== "string") {
      throw new SchemaValidationError(
        "Outfit advisor options.anchor_garment_id must be a string or null.",
      );
    }
    const trimmedAnchor = options.anchor_garment_id.trim();
    anchorGarmentId = trimmedAnchor.length > 0 ? trimmedAnchor : null;
  }

  const excludeSet = new Set();
  if (options.exclude_signatures !== undefined && options.exclude_signatures !== null) {
    if (options.exclude_signatures instanceof Set || Array.isArray(options.exclude_signatures)) {
      for (const sig of options.exclude_signatures) {
        if (typeof sig === "string" && sig.trim()) {
          excludeSet.add(sig.trim());
        }
      }
    } else {
      throw new SchemaValidationError(
        "Outfit advisor options.exclude_signatures must be an array or Set.",
      );
    }
  }

  const nowIso =
    options.now_iso === undefined || options.now_iso === null ? utcNowIso() : options.now_iso;
  const nowMs = parseTimestampMs(nowIso);
  if (nowMs === null) {
    throw new SchemaValidationError(
      `Outfit advisor options.now_iso must be a valid ISO timestamp, got: ${String(nowIso)}.`,
    );
  }

  return {
    temp,
    rain_wind: rainWind,
    occasion,
    anchor_garment_id: anchorGarmentId,
    exclude_signatures: excludeSet,
    max_variants: maxVariants,
    include_laundry: includeLaundry,
    now_iso: String(nowIso).trim(),
    now_ms: nowMs,
  };
}

/**
 * Build a canonical outfit signature: sorted garment IDs joined with "|".
 */
export function buildOutfitSignature(garments) {
  if (!Array.isArray(garments)) {
    return "";
  }
  const ids = [];
  for (const item of garments) {
    if (typeof item === "string" && item.trim()) {
      ids.push(item.trim());
    } else if (item && typeof item === "object") {
      if (typeof item.id === "string" && item.id.trim()) {
        ids.push(item.id.trim());
      } else if (item.garment && typeof item.garment.id === "string" && item.garment.id.trim()) {
        ids.push(item.garment.id.trim());
      }
    }
  }
  const uniqueSorted = Array.from(new Set(ids)).sort(compareLex);
  return uniqueSorted.join("|");
}

function getSlotKeyForAnchor(anchorGarment) {
  switch (anchorGarment.category) {
    case "jeans_pants":
    case "shorts":
      return "bottom";
    case "tshirt":
    case "shirt_polo":
    case "activewear":
      return "base_top";
    case "sweater_hoodie":
      return "mid_layer";
    case "outerwear":
      return "outerwear";
    case "shoes":
      return "shoes";
    default:
      return "other";
  }
}

function buildSlotSpecs(config, anchorSlotKey) {
  const { temp, rain_wind: rainWind, occasion } = config;
  const specs = [];

  // 1. Base top
  let baseTopCategories;
  let baseTopPreferred;
  if (occasion === "office") {
    baseTopCategories = ["shirt_polo", "tshirt"];
    baseTopPreferred = ["shirt_polo"];
  } else if (occasion === "sport") {
    baseTopCategories = ["activewear", "tshirt"];
    baseTopPreferred = ["activewear"];
  } else {
    baseTopCategories = ["tshirt", "shirt_polo"];
    baseTopPreferred = ["tshirt", "shirt_polo"];
  }
  const baseTopSeasons =
    temp === "warm"
      ? ["summer", "all_season", "transitional"]
      : temp === "cold"
        ? ["all_season", "winter", "transitional", "summer"]
        : ["all_season", "transitional", "summer", "winter"];

  specs.push({
    slot_key: "base_top",
    slot_label: SLOT_LABELS.base_top,
    required: true,
    categories: baseTopCategories,
    preferredCategories: baseTopPreferred,
    allowedSeasons: baseTopSeasons,
    preferredSeasons: baseTopSeasons.slice(0, 2),
  });

  // 2. Bottom
  let bottomCategories;
  let bottomPreferred;
  let bottomSeasons;
  if (occasion === "office") {
    bottomCategories = ["jeans_pants"];
    bottomPreferred = ["jeans_pants"];
    bottomSeasons =
      temp === "warm"
        ? ["summer", "all_season", "transitional"]
        : temp === "cold"
          ? ["winter", "all_season", "transitional"]
          : ["all_season", "transitional", "winter", "summer"];
  } else if (occasion === "sport") {
    if (temp === "warm") {
      bottomCategories = ["shorts", "jeans_pants"];
      bottomPreferred = ["shorts"];
      bottomSeasons = ["summer", "all_season", "transitional"];
    } else {
      bottomCategories = ["jeans_pants"];
      bottomPreferred = ["jeans_pants"];
      bottomSeasons =
        temp === "cold"
          ? ["winter", "all_season", "transitional"]
          : ["all_season", "transitional", "winter", "summer"];
    }
  } else if (occasion === "home") {
    if (temp === "warm") {
      bottomCategories = ["shorts", "jeans_pants"];
      bottomPreferred = ["shorts"];
      bottomSeasons = ["summer", "all_season", "transitional"];
    } else {
      bottomCategories = ["jeans_pants"];
      bottomPreferred = ["jeans_pants"];
      bottomSeasons =
        temp === "cold"
          ? ["winter", "all_season", "transitional"]
          : ["all_season", "transitional", "winter", "summer"];
    }
  } else {
    // casual
    if (temp === "warm") {
      bottomCategories = ["shorts", "jeans_pants"];
      bottomPreferred = ["shorts"];
      bottomSeasons = ["summer", "all_season", "transitional"];
    } else {
      bottomCategories = ["jeans_pants"];
      bottomPreferred = ["jeans_pants"];
      bottomSeasons =
        temp === "cold"
          ? ["winter", "all_season", "transitional"]
          : ["all_season", "transitional", "winter", "summer"];
    }
  }

  specs.push({
    slot_key: "bottom",
    slot_label: SLOT_LABELS.bottom,
    required: true,
    categories: bottomCategories,
    preferredCategories: bottomPreferred,
    allowedSeasons: bottomSeasons,
    preferredSeasons: bottomSeasons.slice(0, 2),
  });

  // 3. Mid layer (sweater_hoodie)
  const includeMid =
    anchorSlotKey === "mid_layer" ||
    temp === "cold" ||
    (temp === "mild" && occasion !== "sport");
  if (includeMid) {
    const midSeasons =
      temp === "cold"
        ? ["winter", "transitional", "all_season"]
        : temp === "warm" && rainWind === true
          ? ["all_season", "transitional", "summer"]
          : ["transitional", "all_season", "winter"];
    specs.push({
      slot_key: "mid_layer",
      slot_label: SLOT_LABELS.mid_layer,
      required: temp === "cold" || anchorSlotKey === "mid_layer",
      categories: ["sweater_hoodie"],
      preferredCategories: ["sweater_hoodie"],
      allowedSeasons: midSeasons,
      preferredSeasons: [midSeasons[0]],
    });
  }

  // 4. Outerwear
  const includeOuterwear =
    anchorSlotKey === "outerwear" ||
    (occasion !== "home" && (temp === "cold" || temp === "mild" || rainWind));
  if (includeOuterwear) {
    const outerSeasons =
      temp === "cold"
        ? ["winter", "transitional", "all_season"]
        : temp === "warm" && rainWind === true
          ? ["all_season", "transitional", "summer"]
          : ["transitional", "all_season", "winter"];
    specs.push({
      slot_key: "outerwear",
      slot_label: SLOT_LABELS.outerwear,
      required: temp === "cold" || rainWind || anchorSlotKey === "outerwear",
      categories: ["outerwear"],
      preferredCategories: ["outerwear"],
      allowedSeasons: outerSeasons,
      preferredSeasons: [outerSeasons[0]],
    });
  }

  // 5. Shoes (skipped for home unless anchored)
  const includeShoes = anchorSlotKey === "shoes" || occasion !== "home";
  if (includeShoes) {
    let shoeSeasons;
    let preferredShoeSeasons;
    if (temp === "cold") {
      shoeSeasons = ["winter", "transitional", "all_season"];
      preferredShoeSeasons = ["winter"];
    } else if (rainWind) {
      shoeSeasons = ["transitional", "winter", "all_season", "summer"];
      preferredShoeSeasons = ["transitional", "winter", "all_season"];
    } else if (temp === "mild") {
      shoeSeasons = ["transitional", "all_season", "winter", "summer"];
      preferredShoeSeasons = ["transitional", "all_season"];
    } else {
      // warm without rain
      shoeSeasons = ["summer", "transitional", "all_season"];
      preferredShoeSeasons = ["summer", "transitional"];
    }
    specs.push({
      slot_key: "shoes",
      slot_label: SLOT_LABELS.shoes,
      required: occasion !== "home" || anchorSlotKey === "shoes",
      categories: ["shoes"],
      preferredCategories: ["shoes"],
      allowedSeasons: shoeSeasons,
      preferredSeasons: preferredShoeSeasons,
    });
  }

  // 6. Anchor "other" slot if anchor garment has category "other"
  if (anchorSlotKey === "other") {
    specs.push({
      slot_key: "other",
      slot_label: SLOT_LABELS.other,
      required: true,
      categories: ["other"],
      preferredCategories: ["other"],
      allowedSeasons: ["summer", "winter", "transitional", "all_season"],
      preferredSeasons: ["all_season"],
    });
  }

  return specs;
}

function getGarmentDaysSinceWorn(garment, nowMs) {
  const wornMs = parseTimestampMs(garment.last_worn_at);
  if (wornMs === null) {
    return null;
  }
  const diffMs = nowMs - wornMs;
  if (diffMs < 0) {
    return 0;
  }
  return Math.floor(diffMs / MS_PER_DAY);
}

function getGarmentRotationDelta(garment, nowMs) {
  const wearCount =
    Number.isInteger(garment.wear_count) && garment.wear_count >= 0 ? garment.wear_count : 0;
  const daysSince = getGarmentDaysSinceWorn(garment, nowMs);

  if (daysSince !== null && daysSince < 7) {
    return { delta: -20, recent: true, freshBonus: false };
  }
  if (wearCount === 0 || daysSince === null || daysSince > 30) {
    return { delta: 10, recent: false, freshBonus: true };
  }
  return { delta: 0, recent: false, freshBonus: false };
}

function scoreGarmentStyleForOccasion(garment, slotSpec, config) {
  const { occasion, temp, rain_wind: rainWind } = config;
  const style = garment.style;
  let score = 60;

  if (occasion === "office") {
    if (style === "smart_casual" || style === "formal") score = 96;
    else if (style === "casual") score = 74;
    else if (style === "sport") score = 30;
    else score = 15;

    if (slotSpec.slot_key === "base_top") {
      if (garment.category === "shirt_polo") {
        score += 6;
      } else if (garment.category === "tshirt") {
        score += getColorGroup(garment.color_primary) === "neutral" ? -4 : -14;
      }
    }
  } else if (occasion === "sport") {
    if (style === "sport") score = 98;
    else if (style === "casual") score = 68;
    else if (style === "home") score = 56;
    else score = 26;

    if (garment.category === "activewear") {
      score += 6;
    }
  } else if (occasion === "home") {
    if (style === "home") score = 98;
    else if (style === "casual") score = 86;
    else if (style === "sport") score = 78;
    else score = 32;
  } else {
    // casual
    if (style === "casual") score = 96;
    else if (style === "smart_casual") score = 88;
    else if (style === "sport") score = 66;
    else score = 40;
  }

  // Category preference bonus within slot
  if (slotSpec.preferredCategories.includes(garment.category)) {
    score += 4;
  } else {
    score -= 6;
  }

  // Season & rain/wind match
  const seasonIdx = slotSpec.allowedSeasons.indexOf(garment.season);
  if (slotSpec.preferredSeasons.includes(garment.season)) {
    score += 5;
  } else if (seasonIdx === -1) {
    score -= 18;
  } else {
    score -= seasonIdx * 2;
  }

  if (rainWind && slotSpec.slot_key === "shoes" && garment.season === "summer") {
    score -= 22;
  }
  if (temp === "cold" && slotSpec.slot_key === "shoes" && garment.season === "winter") {
    score += 6;
  }

  return clamp(score, 0, 100);
}

function preRankSlotCandidates(candidates, slotSpec, config, anchorGarment, cap) {
  const scored = candidates.map((g) => {
    const styleScore = scoreGarmentStyleForOccasion(g, slotSpec, config);
    const rot = getGarmentRotationDelta(g, config.now_ms);
    const anchorColorScore = anchorGarment
      ? scoreColorPair(g.color_primary, anchorGarment.color_primary)
      : getColorGroup(g.color_primary) === "neutral"
        ? 85
        : 72;
    const preScore = styleScore * 0.45 + anchorColorScore * 0.35 + (60 + rot.delta) * 0.2;
    return { garment: g, preScore };
  });

  scored.sort((a, b) => {
    if (b.preScore !== a.preScore) {
      return b.preScore - a.preScore;
    }
    return compareLex(a.garment.id, b.garment.id);
  });

  if (cap >= 6 && !anchorGarment && scored.length > cap) {
    const topSlice = scored.slice(0, cap);
    const accentCountInTop = topSlice.filter(
      (entry) => getColorGroup(entry.garment.color_primary) === "accent",
    ).length;
    const allAccents = scored.filter(
      (entry) => getColorGroup(entry.garment.color_primary) === "accent",
    );
    const requiredAccents = Math.min(2, allAccents.length);
    if (accentCountInTop < requiredAccents) {
      const selected = [...topSlice];
      const selectedIds = new Set(selected.map((entry) => entry.garment.id));
      const missingAccents = allAccents.filter((entry) => !selectedIds.has(entry.garment.id));
      let needed = requiredAccents - accentCountInTop;
      for (let idx = selected.length - 1; idx >= 0 && needed > 0; idx -= 1) {
        if (getColorGroup(selected[idx].garment.color_primary) !== "accent") {
          const replacement = missingAccents.shift();
          if (!replacement) break;
          selected[idx] = replacement;
          selectedIds.add(replacement.garment.id);
          needed -= 1;
        }
      }
      selected.sort((a, b) => {
        if (b.preScore !== a.preScore) {
          return b.preScore - a.preScore;
        }
        return compareLex(a.garment.id, b.garment.id);
      });
      return selected.map((entry) => entry.garment);
    }
  }

  return scored.slice(0, cap).map((entry) => entry.garment);
}

function evaluateOutfitCandidate(slots, slotSpecByKey, config, hasAnchor) {
  const garments = slots.map((s) => s.garment);

  // 1. Color harmony (50% weight): average scoreColorPair across all pairs in combination
  let harmonyScore = 85;
  if (garments.length >= 2) {
    let pairSum = 0;
    let pairCount = 0;
    for (let i = 0; i < garments.length; i += 1) {
      for (let j = i + 1; j < garments.length; j += 1) {
        pairSum += scoreColorPair(garments[i].color_primary, garments[j].color_primary);
        pairCount += 1;
      }
    }
    harmonyScore = pairCount > 0 ? pairSum / pairCount : 85;
  }
  const harmonyPct = Math.round(clamp(harmonyScore, 0, 100));

  // 2. Style & occasion fit (25% weight)
  let styleSum = 0;
  for (const slot of slots) {
    const spec = slotSpecByKey.get(slot.slot_key);
    styleSum += scoreGarmentStyleForOccasion(slot.garment, spec, config);
  }
  const styleScore = slots.length > 0 ? styleSum / slots.length : 0;

  // 3. Rotation & 7-day anti-repetition protection (25% weight)
  let rotationRaw = 60;
  let recentCount = 0;
  let freshCount = 0;
  for (const g of garments) {
    const rot = getGarmentRotationDelta(g, config.now_ms);
    rotationRaw += rot.delta;
    if (rot.recent) recentCount += 1;
    if (rot.freshBonus) freshCount += 1;
  }
  const rotationScore = clamp(rotationRaw, 0, 100);

  const totalScore = Math.round(
    clamp(harmonyScore * 0.5 + styleScore * 0.25 + rotationScore * 0.25, 0, 100),
  );

  // Build concise Bulgarian explanations
  const reasons = [];
  if (harmonyPct >= 85) {
    reasons.push(`Отлична цветова хармония (${harmonyPct}%)`);
  } else if (harmonyPct >= 72) {
    reasons.push(`Добра цветова комбинация (${harmonyPct}%)`);
  } else {
    reasons.push(`Контрастна цветова комбинация (${harmonyPct}%)`);
  }

  if (hasAnchor) {
    reasons.push("Изградена около избраната котва");
  }

  if (recentCount === 0 && freshCount > 0) {
    reasons.push("Включва рядко носена дреха — сваля средния CPW");
  } else if (recentCount === 0) {
    reasons.push("Свежа ротация без повторение от последните 7 дни");
  } else {
    reasons.push(
      recentCount === 1
        ? "1 дреха е носена през последните 7 дни"
        : `${recentCount} дрехи са носени през последните 7 дни`,
    );
  }

  if (config.rain_wind && slots.some((s) => s.slot_key === "outerwear")) {
    reasons.push("Включва защита от дъжд и вятър");
  }

  if (config.occasion === "home" && !slots.some((s) => s.slot_key === "shoes")) {
    reasons.push("Удобна домашна комбинация без обувки");
  } else if (config.occasion === "office" && styleScore >= 82) {
    reasons.push("Подходящ стил за офис");
  } else if (config.occasion === "sport" && styleScore >= 80) {
    reasons.push("Подходяща за спорт и активност");
  }

  const signature = buildOutfitSignature(garments);

  return {
    signature,
    score_pct: totalScore,
    harmony_pct: harmonyPct,
    slots,
    reasons,
  };
}

function selectDiverseVariants(sortedCandidates, maxVariants, anchorSlotKey) {
  if (sortedCandidates.length <= 1 || maxVariants <= 1) {
    return sortedCandidates.slice(0, maxVariants);
  }

  const selected = [sortedCandidates[0]];
  const selectedSigs = new Set([sortedCandidates[0].signature]);

  const getCoreIds = (variant) => {
    const topSlot = variant.slots.find((s) => s.slot_key === "base_top");
    const bottomSlot = variant.slots.find((s) => s.slot_key === "bottom");
    return {
      topId: topSlot ? topSlot.garment.id : null,
      bottomId: bottomSlot ? bottomSlot.garment.id : null,
    };
  };

  const usedTopIds = new Set();
  const usedBottomIds = new Set();
  const firstCore = getCoreIds(sortedCandidates[0]);
  if (firstCore.topId) usedTopIds.add(firstCore.topId);
  if (firstCore.bottomId) usedBottomIds.add(firstCore.bottomId);

  const passes = [
    // Pass 1: both non-anchored top & bottom are fresh
    (cand) => {
      const { topId, bottomId } = getCoreIds(cand);
      const topFresh = anchorSlotKey === "base_top" || !topId || !usedTopIds.has(topId);
      const bottomFresh = anchorSlotKey === "bottom" || !bottomId || !usedBottomIds.has(bottomId);
      return topFresh && bottomFresh;
    },
    // Pass 2: at least one non-anchored core piece is fresh
    (cand) => {
      const { topId, bottomId } = getCoreIds(cand);
      const topFresh = anchorSlotKey !== "base_top" && Boolean(topId) && !usedTopIds.has(topId);
      const bottomFresh =
        anchorSlotKey !== "bottom" && Boolean(bottomId) && !usedBottomIds.has(bottomId);
      return topFresh || bottomFresh;
    },
    // Pass 3: any remaining distinct signature
    () => true,
  ];

  for (const predicate of passes) {
    if (selected.length >= maxVariants) break;
    for (const cand of sortedCandidates) {
      if (selected.length >= maxVariants) break;
      if (selectedSigs.has(cand.signature)) continue;
      if (!predicate(cand)) continue;
      selected.push(cand);
      selectedSigs.add(cand.signature);
      const { topId, bottomId } = getCoreIds(cand);
      if (topId) usedTopIds.add(topId);
      if (bottomId) usedBottomIds.add(bottomId);
    }
  }

  return selected;
}

/**
 * Generate daily outfit recommendations from active, clean garments.
 *
 * @param {{
 *   temp: "cold" | "mild" | "warm",
 *   rain_wind?: boolean,
 *   occasion: "office" | "casual" | "sport" | "home",
 *   anchor_garment_id?: string | null,
 *   exclude_signatures?: Array<string> | Set<string>,
 *   max_variants?: number,
 *   include_laundry?: boolean,
 *   now_iso?: string
 * }} options
 * @param {Array<object>} garments
 * @param {object | null} [laundryState=null]
 */
export function recommendOutfits(options, garments, laundryState = null) {
  const config = validateAdvisorOptions(options);
  const safeGarments = Array.isArray(garments) ? garments : [];
  const normLaundry = normalizeLaundryState(laundryState);
  const warnings = [];

  const activeGarments = safeGarments.filter((g) => g && g.status === "active");

  // Validate anchor garment if specified
  let anchorGarment = null;
  let anchorSlotKey = null;
  if (config.anchor_garment_id) {
    const found = safeGarments.find((g) => g && g.id === config.anchor_garment_id);
    if (!found) {
      warnings.push("Избраната дреха-котва не беше намерена в гардероба.");
      return {
        variants: [],
        has_more: false,
        total_candidates: 0,
        laundry_blocked_count: 0,
        warnings,
      };
    }
    if (found.status !== "active") {
      const statusLabel = STATUS_LABELS[found.status] || found.status;
      warnings.push(`Избраната котва не е активна (статус: ${statusLabel}).`);
      return {
        variants: [],
        has_more: false,
        total_candidates: 0,
        laundry_blocked_count: 0,
        warnings,
      };
    }
    if (!config.include_laundry && isGarmentInLaundry(normLaundry, found.id)) {
      warnings.push(
        "Избраната котва е в коша за пране. Включи дрехите от коша или избери друга котва.",
      );
      return {
        variants: [],
        has_more: false,
        total_candidates: 0,
        laundry_blocked_count: 1,
        warnings,
      };
    }
    anchorGarment = found;
    anchorSlotKey = getSlotKeyForAnchor(found);
  }

  const slotSpecs = buildSlotSpecs(config, anchorSlotKey);
  const slotSpecByKey = new Map(slotSpecs.map((spec) => [spec.slot_key, spec]));

  // Count how many suitable active garments are blocked in the laundry basket
  const blockedLaundryIds = new Set();
  if (!config.include_laundry) {
    for (const g of activeGarments) {
      if (!isGarmentInLaundry(normLaundry, g.id)) {
        continue;
      }
      const fitsAnySlot = slotSpecs.some(
        (spec) =>
          spec.categories.includes(g.category) && spec.allowedSeasons.includes(g.season),
      );
      if (fitsAnySlot) {
        blockedLaundryIds.add(g.id);
      }
    }
  }
  const laundryBlockedCount = blockedLaundryIds.size;

  const eligibleGarments = config.include_laundry
    ? activeGarments
    : activeGarments.filter((g) => !isGarmentInLaundry(normLaundry, g.id));

  // Build candidate lists per slot
  const perSlotCap = slotSpecs.length >= 5 ? 6 : slotSpecs.length === 4 ? 7 : 10;
  const activeSlotLists = [];

  for (const spec of slotSpecs) {
    if (anchorGarment && anchorSlotKey === spec.slot_key) {
      activeSlotLists.push({
        spec,
        candidates: [anchorGarment],
      });
      continue;
    }

    const allowedSeasonSet = new Set(spec.allowedSeasons);
    let matches = eligibleGarments.filter(
      (g) =>
        (!anchorGarment || g.id !== anchorGarment.id) &&
        spec.categories.includes(g.category) &&
        allowedSeasonSet.has(g.season),
    );

    // Fallback: if strict season filter returned 0 for a required slot, allow any season of allowed categories
    if (matches.length === 0 && spec.required) {
      const fallbackMatches = eligibleGarments.filter(
        (g) =>
          (!anchorGarment || g.id !== anchorGarment.id) &&
          spec.categories.includes(g.category),
      );
      if (fallbackMatches.length > 0) {
        matches = fallbackMatches;
        warnings.push(
          `Сезонен компромис за слот „${spec.slot_label}“: липсва активна дреха за подходящия сезон, използвана е налична от друг сезон.`,
        );
      }
    }

    if (matches.length === 0) {
      if (spec.required) {
        const hadInLaundry =
          !config.include_laundry &&
          activeGarments.some(
            (g) =>
              isGarmentInLaundry(normLaundry, g.id) && spec.categories.includes(g.category),
          );
        warnings.push(
          hadInLaundry
            ? `Липсва чиста дреха за слот „${spec.slot_label}“ (подходящите са в коша за пране).`
            : `Липсва активна дреха за слот „${spec.slot_label}“.`,
        );
      }
      continue;
    }

    const ranked = preRankSlotCandidates(matches, spec, config, anchorGarment, perSlotCap);
    activeSlotLists.push({
      spec,
      candidates: ranked,
    });
  }

  // Must have at least 1 core slot (base_top or bottom) or anchor to form an outfit
  const hasTop = activeSlotLists.some((s) => s.spec.slot_key === "base_top");
  const hasBottom = activeSlotLists.some((s) => s.spec.slot_key === "bottom");
  if (!hasTop || !hasBottom) {
    return {
      variants: [],
      has_more: false,
      total_candidates: 0,
      laundry_blocked_count: laundryBlockedCount,
      warnings,
    };
  }

  // Generate unique valid combinations via DFS (enforcing no duplicate garment IDs)
  const seenSignatures = new Set();
  const allCandidates = [];

  function dfs(index, currentSlots, usedIds) {
    if (index === activeSlotLists.length) {
      const sig = buildOutfitSignature(currentSlots);
      if (!sig || seenSignatures.has(sig)) {
        return;
      }
      seenSignatures.add(sig);
      allCandidates.push(
        evaluateOutfitCandidate([...currentSlots], slotSpecByKey, config, Boolean(anchorGarment)),
      );
      return;
    }

    const { spec, candidates } = activeSlotLists[index];
    for (const garment of candidates) {
      if (usedIds.has(garment.id)) {
        continue;
      }
      usedIds.add(garment.id);
      currentSlots.push({
        slot_key: spec.slot_key,
        slot_label: spec.slot_label,
        garment,
      });
      dfs(index + 1, currentSlots, usedIds);
      currentSlots.pop();
      usedIds.delete(garment.id);
    }
  }

  dfs(0, [], new Set());

  // Sort deterministically: score_pct DESC, harmony_pct DESC, signature ASC
  allCandidates.sort((a, b) => {
    if (b.score_pct !== a.score_pct) return b.score_pct - a.score_pct;
    if (b.harmony_pct !== a.harmony_pct) return b.harmony_pct - a.harmony_pct;
    return compareLex(a.signature, b.signature);
  });

  const remaining = allCandidates.filter((cand) => !config.exclude_signatures.has(cand.signature));
  const variants = selectDiverseVariants(remaining, config.max_variants, anchorSlotKey);

  return {
    variants,
    has_more: remaining.length > variants.length,
    total_candidates: allCandidates.length,
    laundry_blocked_count: laundryBlockedCount,
    warnings,
  };
}

/**
 * Fail-closed normalization of saved Lookbook outfits loaded from IndexedDB or Master backups.
 */
export function normalizeSavedOutfits(raw) {
  if (!Array.isArray(raw)) {
    return [];
  }
  const normalized = [];
  const seenIds = new Set();
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    if (typeof entry.id !== "string" || !entry.id.trim()) {
      continue;
    }
    const id = entry.id.trim();
    if (seenIds.has(id)) {
      continue;
    }
    if (typeof entry.occasion !== "string" || !VALID_OCCASIONS.includes(entry.occasion)) {
      continue;
    }
    if (!Array.isArray(entry.garment_ids)) {
      continue;
    }
    const garmentIds = [];
    const seenGids = new Set();
    for (const gid of entry.garment_ids) {
      if (typeof gid === "string" && gid.trim() && !seenGids.has(gid.trim())) {
        const cleanGid = gid.trim();
        seenGids.add(cleanGid);
        garmentIds.push(cleanGid);
      }
    }
    if (garmentIds.length === 0) {
      continue;
    }
    const name =
      typeof entry.name === "string" && entry.name.trim()
        ? entry.name.trim().slice(0, 100)
        : `Любима визия (${OCCASION_LABELS[entry.occasion]})`;
    const signature =
      typeof entry.signature === "string" && entry.signature.trim()
        ? entry.signature.trim()
        : buildOutfitSignature(garmentIds);
    const createdAt =
      typeof entry.created_at === "string" && entry.created_at.trim()
        ? entry.created_at.trim()
        : utcNowIso();
    seenIds.add(id);
    normalized.push({
      id,
      name,
      occasion: entry.occasion,
      garment_ids: garmentIds,
      signature,
      created_at: createdAt,
    });
  }
  return normalized;
}

/**
 * Create a validated Lookbook ("Любима визия") entry for IndexedDB `meta["saved_outfits"]`.
 */
export function createSavedOutfit({
  name,
  occasion,
  garmentIds,
  nowIso = utcNowIso(),
}) {
  if (typeof occasion !== "string" || !VALID_OCCASIONS.includes(occasion)) {
    throw new SchemaValidationError(
      `Saved outfit occasion must be one of ${VALID_OCCASIONS.join(", ")}, got: ${String(occasion)}.`,
    );
  }
  if (!Array.isArray(garmentIds)) {
    throw new SchemaValidationError("Saved outfit garmentIds must be an array.");
  }

  const cleanedIds = [];
  const seen = new Set();
  for (const id of garmentIds) {
    if (typeof id === "string" && id.trim() && !seen.has(id.trim())) {
      const trimmed = id.trim();
      seen.add(trimmed);
      cleanedIds.push(trimmed);
    }
  }
  if (cleanedIds.length === 0) {
    throw new SchemaValidationError("Saved outfit must contain at least 1 valid garment ID.");
  }

  const timestamp =
    typeof nowIso === "string" && parseTimestampMs(nowIso) !== null ? nowIso.trim() : utcNowIso();
  const trimmedName =
    typeof name === "string" && name.trim().length > 0
      ? name.trim().slice(0, 100)
      : `Любима визия (${OCCASION_LABELS[occasion]})`;
  const signature = buildOutfitSignature(cleanedIds);
  const compactTime = timestamp.replace(/[^0-9]/g, "").slice(0, 14);
  const sigSlug = signature.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40);
  const id = `outfit_${compactTime}_${sigSlug}`;

  return {
    id,
    name: trimmedName,
    occasion,
    garment_ids: cleanedIds,
    signature,
    created_at: timestamp,
  };
}

/**
 * Evaluate cleanliness & availability of a saved Lookbook outfit against current garments and laundry state.
 */
export function evaluateSavedOutfitAvailability(savedOutfit, garments, laundryState = null) {
  const safeGarments = Array.isArray(garments) ? garments : [];
  const garmentById = new Map(safeGarments.filter((g) => g && g.id).map((g) => [g.id, g]));
  const normLaundry = normalizeLaundryState(laundryState);

  const garmentIds =
    savedOutfit && Array.isArray(savedOutfit.garment_ids) ? savedOutfit.garment_ids : [];

  const clean = [];
  const inLaundry = [];
  const inactiveOrMissing = [];

  for (const id of garmentIds) {
    const garment = garmentById.get(id) || null;
    if (!garment || garment.status !== "active") {
      inactiveOrMissing.push({
        id,
        garment,
        status: garment ? garment.status : "deleted",
      });
      continue;
    }
    if (isGarmentInLaundry(normLaundry, garment.id)) {
      inLaundry.push(garment);
    } else {
      clean.push(garment);
    }
  }

  const isReady =
    clean.length > 0 && inLaundry.length === 0 && inactiveOrMissing.length === 0;

  let statusLabel = "Готова за обличане";
  if (inactiveOrMissing.length > 0) {
    statusLabel =
      inactiveOrMissing.length === 1
        ? "1 дреха е неактивна или изтрита"
        : `${inactiveOrMissing.length} дрехи са неактивни или изтрити`;
  } else if (inLaundry.length > 0) {
    statusLabel =
      inLaundry.length === 1
        ? "1 дреха е в коша"
        : `${inLaundry.length} дрехи са в коша`;
  } else if (clean.length === 0) {
    statusLabel = "Празна визия";
  }

  return {
    clean,
    in_laundry: inLaundry,
    inactive_or_missing: inactiveOrMissing,
    is_ready: isReady,
    status_label: statusLabel,
  };
}
