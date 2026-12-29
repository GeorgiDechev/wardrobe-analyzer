/**
 * Pure Anatomical Mannequin Layout, Tap-to-Swap, Manual Builder & Anti-Impulse Try-On module.
 * Zero DOM dependencies.
 *
 * Uses `color_harmony.js`, `outfit_advisor.js`, and `laundry.js`.
 * Guarantees:
 *   - Deterministic zone placement with strict z-index ordering.
 *   - Immutable slot swaps returning finite 0..100 integer scores (zero NaN/Infinity).
 *   - Laundry-aware swap candidates excluding occupied slots and inactive garments.
 */

import { getColorGroup, normalizeColor, scoreColorPair } from "./color_harmony.js";
import { isGarmentInLaundry, normalizeLaundryState } from "./laundry.js";
import {
  SLOT_LABELS,
  buildOutfitSignature,
  recommendOutfits,
} from "./outfit_advisor.js";
import { VALID_CATEGORIES, utcNowIso } from "./schema.js";

export const STUDIO_THEME_META_KEY = "studio_theme";
export const VALID_STUDIO_THEMES = Object.freeze(["light", "dark"]);
export const STORE_CANDIDATE_ID = "__store_candidate__";

export const MANNEQUIN_SLOT_ORDER = Object.freeze([
  "base_top",
  "mid_layer",
  "outerwear",
  "bottom",
  "shoes",
]);

export const SLOT_CATEGORIES = Object.freeze({
  base_top: Object.freeze(["tshirt", "shirt_polo", "activewear"]),
  mid_layer: Object.freeze(["sweater_hoodie"]),
  outerwear: Object.freeze(["outerwear"]),
  bottom: Object.freeze(["jeans_pants", "shorts"]),
  shoes: Object.freeze(["shoes"]),
  other: Object.freeze(["other"]),
});

export const ZONE_BY_SLOT = Object.freeze({
  base_top: "torso_base",
  mid_layer: "torso_mid",
  outerwear: "torso_outer",
  bottom: "legs",
  shoes: "feet",
});

export const ZONE_Z_INDEX = Object.freeze({
  head_zone: 1,
  legs: 2,
  feet: 3,
  torso_base: 4,
  torso_mid: 5,
  torso_outer: 6,
});

const TOP_CATEGORY_SET = new Set(["tshirt", "shirt_polo", "sweater_hoodie", "activewear"]);
const BOTTOM_CATEGORY_SET = new Set(["jeans_pants", "shorts"]);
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

function getRotationDelta(garment, nowMs) {
  if (!garment || typeof garment !== "object") {
    return 0;
  }
  const wearCount =
    Number.isInteger(garment.wear_count) && garment.wear_count >= 0 ? garment.wear_count : 0;
  const wornMs = parseTimestampMs(garment.last_worn_at);
  if (wornMs !== null) {
    const diffMs = nowMs - wornMs;
    const daysSince = diffMs < 0 ? 0 : Math.floor(diffMs / MS_PER_DAY);
    if (daysSince < 7) {
      return -20;
    }
    if (daysSince > 30) {
      return 10;
    }
    return 0;
  }
  return wearCount === 0 ? 10 : 0;
}

function getSlotOrderIndex(slotKey) {
  const idx = MANNEQUIN_SLOT_ORDER.indexOf(slotKey);
  return idx === -1 ? MANNEQUIN_SLOT_ORDER.length : idx;
}

function isValidGarmentObj(garment) {
  return Boolean(
    garment &&
      typeof garment === "object" &&
      typeof garment.id === "string" &&
      garment.id.trim().length > 0 &&
      typeof garment.category === "string" &&
      typeof garment.color_primary === "string",
  );
}

/**
 * Normalize studio backdrop theme (`"light"` by default, or `"dark"`).
 */
export function normalizeStudioTheme(raw) {
  return raw === "dark" ? "dark" : "light";
}

/**
 * Map a canonical garment category to its anatomical mannequin slot key.
 */
export function getMannequinSlotKeyForCategory(category) {
  switch (category) {
    case "tshirt":
    case "shirt_polo":
    case "activewear":
      return "base_top";
    case "sweater_hoodie":
      return "mid_layer";
    case "outerwear":
      return "outerwear";
    case "jeans_pants":
    case "shorts":
      return "bottom";
    case "shoes":
      return "shoes";
    default:
      return "other";
  }
}

/**
 * Convert an unordered array of garment objects into canonically ordered mannequin slots.
 * Keeps all distinct garments visible (e.g. second base top shifts to `mid_layer` if free).
 */
export function slotsFromGarments(garments) {
  if (!Array.isArray(garments)) {
    return [];
  }
  const bySlot = new Map();
  const extraSlots = [];
  const seenIds = new Set();

  for (const garment of garments) {
    if (!isValidGarmentObj(garment) || seenIds.has(garment.id)) {
      continue;
    }
    seenIds.add(garment.id);
    let slotKey = getMannequinSlotKeyForCategory(garment.category);
    if (slotKey === "base_top" && bySlot.has("base_top") && !bySlot.has("mid_layer")) {
      slotKey = "mid_layer";
    }
    const entry = {
      slot_key: slotKey,
      slot_label: SLOT_LABELS[slotKey] || slotKey,
      garment,
    };
    if (slotKey !== "other" && !bySlot.has(slotKey)) {
      bySlot.set(slotKey, entry);
    } else {
      extraSlots.push(entry);
    }
  }

  const ordered = [];
  for (const key of MANNEQUIN_SLOT_ORDER) {
    if (bySlot.has(key)) {
      ordered.push(bySlot.get(key));
    }
  }
  return ordered.concat(extraSlots);
}

/**
 * Build anatomical mannequin zone layout with strict z-index ordering and outerwear toggle.
 *
 * Zones:
 *   - head_zone: decorative SVG silhouette zone (z-index 1)
 *   - legs: bottom (z-index 2)
 *   - feet: shoes (z-index 3)
 *   - torso_base: base_top (z-index 4)
 *   - torso_mid: mid_layer (z-index 5)
 *   - torso_outer: outerwear (z-index 6, hidden when options.showOuterwear === false)
 */
export function buildMannequinLayout(slots, options = {}) {
  const showOuterwear = !(options && options.showOuterwear === false);
  const safeSlots = Array.isArray(slots) ? slots : [];

  const rawByZone = {
    torso_base: null,
    torso_mid: null,
    torso_outer: null,
    legs: null,
    feet: null,
  };
  const extraOtherItems = [];

  for (const slot of safeSlots) {
    if (!slot || !isValidGarmentObj(slot.garment)) {
      continue;
    }
    const slotKey =
      typeof slot.slot_key === "string" && slot.slot_key.trim()
        ? slot.slot_key.trim()
        : getMannequinSlotKeyForCategory(slot.garment.category);
    const slotLabel =
      typeof slot.slot_label === "string" && slot.slot_label.trim()
        ? slot.slot_label.trim()
        : SLOT_LABELS[slotKey] || slotKey;

    const zoneKey = Object.prototype.hasOwnProperty.call(ZONE_BY_SLOT, slotKey)
      ? ZONE_BY_SLOT[slotKey]
      : null;

    if (!zoneKey) {
      extraOtherItems.push({
        zone_key: "other",
        slot_key: slotKey,
        slot_label: slotLabel,
        garment: slot.garment,
        z_index: ZONE_Z_INDEX.torso_outer + 1,
        visible: true,
        position: "accent_side",
      });
      continue;
    }

    rawByZone[zoneKey] = {
      zone_key: zoneKey,
      slot_key: slotKey,
      slot_label: slotLabel,
      garment: slot.garment,
      z_index: ZONE_Z_INDEX[zoneKey],
      visible: zoneKey === "torso_outer" ? showOuterwear : true,
      position: "torso_center",
    };
  }

  const hasMidLayer = Boolean(rawByZone.torso_mid);
  const hasOuterwear = Boolean(rawByZone.torso_outer);

  if (rawByZone.torso_base) {
    rawByZone.torso_base.position = hasMidLayer ? "torso_underlayer" : "torso_center";
  }
  if (rawByZone.torso_mid) {
    rawByZone.torso_mid.position = "torso_center";
  }
  if (rawByZone.torso_outer) {
    rawByZone.torso_outer.position = "shoulder_side";
  }
  if (rawByZone.legs) {
    rawByZone.legs.position = "legs_center";
  }
  if (rawByZone.feet) {
    rawByZone.feet.position = "feet_center";
  }

  const activeItems = [];
  for (const key of Object.keys(rawByZone)) {
    const entry = rawByZone[key];
    if (entry && entry.visible) {
      activeItems.push(entry);
    }
  }
  for (const extra of extraOtherItems) {
    if (extra.visible) {
      activeItems.push(extra);
    }
  }
  activeItems.sort((a, b) => a.z_index - b.z_index);

  return {
    hasOuterwear,
    showOuterwear,
    head_zone: {
      zone_key: "head_zone",
      z_index: ZONE_Z_INDEX.head_zone,
      decorative: true,
    },
    zones: rawByZone,
    activeItems,
  };
}

function rankSlotPool(pool, otherGarments, nowMs) {
  const scored = pool.map((garment) => {
    let pairHarmony = 85;
    if (otherGarments.length > 0) {
      let sum = 0;
      for (const other of otherGarments) {
        sum += scoreColorPair(garment.color_primary, other.color_primary);
      }
      pairHarmony = Math.round(clamp(sum / otherGarments.length, 0, 100));
    } else {
      pairHarmony = getColorGroup(garment.color_primary) === "neutral" ? 90 : 78;
    }

    const rotationDelta = getRotationDelta(garment, nowMs);
    const wearCount =
      Number.isInteger(garment.wear_count) && garment.wear_count >= 0 ? garment.wear_count : 0;

    return { garment, pairHarmony, rotationDelta, wearCount };
  });

  scored.sort((a, b) => {
    if (b.pairHarmony !== a.pairHarmony) return b.pairHarmony - a.pairHarmony;
    if (b.rotationDelta !== a.rotationDelta) return b.rotationDelta - a.rotationDelta;
    if (a.wearCount !== b.wearCount) return a.wearCount - b.wearCount;
    return compareLex(a.garment.id, b.garment.id);
  });

  return scored.map((entry) => entry.garment);
}

/**
 * Return sorted alternative active clean garments eligible to swap into `slotKey`.
 * Excludes garments already used in `currentSlots` and garments in laundry (unless includeLaundry=true).
 */
export function findSwapCandidatesForSlot(
  currentSlots,
  slotKey,
  garments,
  laundryState,
  options = {},
) {
  if (!Object.prototype.hasOwnProperty.call(SLOT_CATEGORIES, slotKey)) {
    return [];
  }
  const allowedCategories = SLOT_CATEGORIES[slotKey];
  const includeLaundry = Boolean(options && options.includeLaundry);
  const nowIso =
    options && typeof options.nowIso === "string" && options.nowIso.trim()
      ? options.nowIso.trim()
      : utcNowIso();
  const parsedNow = parseTimestampMs(nowIso);
  const nowMs = parsedNow !== null ? parsedNow : Date.now();

  const normLaundry = normalizeLaundryState(laundryState);
  const safeSlots = Array.isArray(currentSlots) ? currentSlots : [];
  const safeGarments = Array.isArray(garments) ? garments : [];

  const usedIds = new Set();
  const otherGarments = [];

  for (const slot of safeSlots) {
    if (!slot || !isValidGarmentObj(slot.garment)) {
      continue;
    }
    usedIds.add(slot.garment.id);
    if (slot.slot_key !== slotKey) {
      otherGarments.push(slot.garment);
    }
  }

  const eligible = [];
  const seenCandidateIds = new Set();
  for (const garment of safeGarments) {
    if (!isValidGarmentObj(garment)) {
      continue;
    }
    if (garment.status !== "active") {
      continue;
    }
    if (!allowedCategories.includes(garment.category)) {
      continue;
    }
    if (usedIds.has(garment.id) || seenCandidateIds.has(garment.id)) {
      continue;
    }
    if (!includeLaundry && isGarmentInLaundry(normLaundry, garment.id)) {
      continue;
    }
    seenCandidateIds.add(garment.id);
    eligible.push(garment);
  }

  return rankSlotPool(eligible, otherGarments, nowMs);
}

/**
 * Deterministically cycle to the next clean candidate for `slotKey` without ping-ponging.
 * Returns `null` when no alternative garment is available.
 */
export function pickNextSwapCandidate(
  currentSlots,
  slotKey,
  garments,
  laundryState,
  options = {},
) {
  const alternatives = findSwapCandidatesForSlot(
    currentSlots,
    slotKey,
    garments,
    laundryState,
    options,
  );
  if (alternatives.length === 0) {
    return null;
  }

  const safeSlots = Array.isArray(currentSlots) ? currentSlots : [];
  const currentSlot = safeSlots.find((s) => s && s.slot_key === slotKey && isValidGarmentObj(s.garment));
  if (!currentSlot) {
    return alternatives[0];
  }

  const nowIso =
    options && typeof options.nowIso === "string" && options.nowIso.trim()
      ? options.nowIso.trim()
      : utcNowIso();
  const parsedNow = parseTimestampMs(nowIso);
  const nowMs = parsedNow !== null ? parsedNow : Date.now();
  const otherGarments = safeSlots
    .filter((s) => s && s.slot_key !== slotKey && isValidGarmentObj(s.garment))
    .map((s) => s.garment);

  const orderedPool = rankSlotPool([currentSlot.garment, ...alternatives], otherGarments, nowMs);
  const currentIdx = orderedPool.findIndex((g) => g.id === currentSlot.garment.id);
  if (currentIdx === -1 || orderedPool.length <= 1) {
    return alternatives[0];
  }
  const next = orderedPool[(currentIdx + 1) % orderedPool.length];
  return next && next.id !== currentSlot.garment.id ? next : alternatives[0];
}

/**
 * Evaluate a manually assembled combination (1..5 slots) with finite 0..100 integer scores.
 */
export function scoreManualOutfit(selectedSlots, nowIso = utcNowIso()) {
  const safeSlots = Array.isArray(selectedSlots) ? selectedSlots : [];
  const seenIds = new Set();
  const garments = [];
  let hasTop = false;
  let hasBottom = false;

  for (const slot of safeSlots) {
    if (!slot || !isValidGarmentObj(slot.garment)) {
      continue;
    }
    const g = slot.garment;
    if (seenIds.has(g.id)) {
      continue;
    }
    seenIds.add(g.id);
    garments.push(g);
    if (
      slot.slot_key === "base_top" ||
      slot.slot_key === "mid_layer" ||
      TOP_CATEGORY_SET.has(g.category)
    ) {
      hasTop = true;
    }
    if (slot.slot_key === "bottom" || BOTTOM_CATEGORY_SET.has(g.category)) {
      hasBottom = true;
    }
  }

  if (garments.length === 0) {
    return {
      harmony_pct: 0,
      score_pct: 0,
      signature: "",
      reasons: ["Избери дрехи, за да сглобиш визия."],
      isComplete: false,
    };
  }

  const isComplete = hasTop && hasBottom;

  let harmonyRaw = 85;
  if (garments.length === 1) {
    harmonyRaw = getColorGroup(garments[0].color_primary) === "neutral" ? 90 : 80;
  } else {
    let pairSum = 0;
    let pairCount = 0;
    for (let i = 0; i < garments.length; i += 1) {
      for (let j = i + 1; j < garments.length; j += 1) {
        pairSum += scoreColorPair(garments[i].color_primary, garments[j].color_primary);
        pairCount += 1;
      }
    }
    harmonyRaw = pairCount > 0 ? pairSum / pairCount : 85;
  }
  const harmonyPct = Math.round(clamp(harmonyRaw, 0, 100));

  // Style coherence
  const styleSet = new Set(garments.map((g) => g.style || "casual"));
  let styleRaw = 90;
  if (styleSet.size === 2) {
    styleRaw = styleSet.has("sport") && styleSet.has("smart_casual") ? 60 : 80;
  } else if (styleSet.size >= 3) {
    styleRaw = 65;
  }

  // Rotation freshness
  const parsedNow = parseTimestampMs(nowIso);
  const nowMs = parsedNow !== null ? parsedNow : Date.now();
  let rotationRaw = 65;
  let recentCount = 0;
  for (const g of garments) {
    const delta = getRotationDelta(g, nowMs);
    rotationRaw += delta;
    if (delta < 0) recentCount += 1;
  }
  const rotationScore = clamp(rotationRaw, 0, 100);

  let combinedScore = harmonyRaw * 0.6 + styleRaw * 0.2 + rotationScore * 0.2;
  if (!isComplete) {
    combinedScore *= 0.85;
  }
  const scorePct = Math.round(clamp(combinedScore, 0, 100));

  const reasons = [];
  if (garments.length === 1) {
    reasons.push("Добави още дрехи, за да изчислиш пълна цветова хармония.");
  } else if (harmonyPct >= 85) {
    reasons.push(`Отлична цветова хармония (${harmonyPct}%)`);
  } else if (harmonyPct >= 72) {
    reasons.push(`Добра цветова комбинация (${harmonyPct}%)`);
  } else {
    reasons.push(`Контрастна цветова комбинация (${harmonyPct}%)`);
  }

  if (!isComplete) {
    if (!hasTop && !hasBottom) {
      reasons.push("Липсват горнище и долнище за завършена визия.");
    } else if (!hasTop) {
      reasons.push("Добави горнище за завършена визия.");
    } else if (!hasBottom) {
      reasons.push("Добави долнище за завършена визия.");
    }
  } else {
    reasons.push("Завършена комбинация (горнище + долнище).");
  }

  if (recentCount === 0 && garments.length >= 2) {
    reasons.push("Свежа ротация без повторение от последните 7 дни.");
  } else if (recentCount > 0) {
    reasons.push(
      recentCount === 1
        ? "1 дреха е носена през последните 7 дни."
        : `${recentCount} дрехи са носени през последните 7 дни.`,
    );
  }

  const signature = buildOutfitSignature(garments);

  return {
    harmony_pct: harmonyPct,
    score_pct: scorePct,
    signature,
    reasons,
    isComplete,
  };
}

/**
 * Return a new outfit object with `slotKey` swapped to `nextGarment` and live recalculated scores.
 */
export function swapGarmentInSlots(currentSlots, slotKey, nextGarment, nowIso = utcNowIso()) {
  const safeSlots = Array.isArray(currentSlots) ? currentSlots : [];
  const cloned = safeSlots
    .filter((slot) => slot && isValidGarmentObj(slot.garment))
    .map((slot) => ({ ...slot }));

  if (!isValidGarmentObj(nextGarment) || typeof slotKey !== "string" || !slotKey.trim()) {
    const fallbackScored = scoreManualOutfit(cloned, nowIso);
    return {
      slots: cloned,
      signature: fallbackScored.signature,
      harmony_pct: fallbackScored.harmony_pct,
      score_pct: fallbackScored.score_pct,
      reasons: fallbackScored.reasons,
      isComplete: fallbackScored.isComplete,
    };
  }

  const cleanSlotKey = slotKey.trim();
  const nextSlots = cloned.filter(
    (slot) => slot.slot_key !== cleanSlotKey && slot.garment.id !== nextGarment.id,
  );
  nextSlots.push({
    slot_key: cleanSlotKey,
    slot_label: SLOT_LABELS[cleanSlotKey] || cleanSlotKey,
    garment: nextGarment,
  });

  nextSlots.sort((a, b) => getSlotOrderIndex(a.slot_key) - getSlotOrderIndex(b.slot_key));

  const scored = scoreManualOutfit(nextSlots, nowIso);
  return {
    slots: nextSlots,
    signature: scored.signature,
    harmony_pct: scored.harmony_pct,
    score_pct: scored.score_pct,
    reasons: scored.reasons,
    isComplete: scored.isComplete,
  };
}

function inferTryOnContext(storeGarment) {
  let temp = "mild";
  if (storeGarment.season === "winter") {
    temp = "cold";
  } else if (storeGarment.season === "summer") {
    temp = "warm";
  }

  let occasion = "casual";
  if (storeGarment.style === "smart_casual") {
    occasion = "office";
  } else if (storeGarment.style === "sport") {
    occasion = "sport";
  } else if (storeGarment.style === "home") {
    // Avoid "home" when trying on outerwear or shoes so combinations stay realistic.
    occasion =
      storeGarment.category === "outerwear" || storeGarment.category === "shoes"
        ? "casual"
        : "home";
  }

  return { temp, occasion };
}

function buildPartialTryOnVariants(storeGarment, cleanActive, maxVariants, nowIso) {
  const storeSlotKey = getMannequinSlotKeyForCategory(storeGarment.category);
  const storeSlot = {
    slot_key: storeSlotKey,
    slot_label: SLOT_LABELS[storeSlotKey] || storeSlotKey,
    garment: storeGarment,
  };

  const partnerSlotsOrder = ["base_top", "bottom", "shoes", "mid_layer", "outerwear"].filter(
    (key) => key !== storeSlotKey,
  );

  const bySlot = new Map();
  for (const key of partnerSlotsOrder) {
    const allowed = SLOT_CATEGORIES[key];
    const pool = cleanActive.filter((g) => allowed.includes(g.category));
    if (pool.length === 0) continue;
    const ranked = pool
      .map((g) => ({
        garment: g,
        pairScore: scoreColorPair(storeGarment.color_primary, g.color_primary),
      }))
      .sort((a, b) => {
        if (b.pairScore !== a.pairScore) return b.pairScore - a.pairScore;
        return compareLex(a.garment.id, b.garment.id);
      })
      .map((entry) => entry.garment);
    bySlot.set(key, ranked);
  }

  if (bySlot.size === 0) {
    return [];
  }

  const variants = [];
  const seenSigs = new Set();

  for (let round = 0; round < maxVariants; round += 1) {
    const slots = [storeSlot];
    for (const [key, ranked] of bySlot.entries()) {
      const pick = ranked[round % ranked.length];
      if (!pick) continue;
      if (slots.some((s) => s.garment.id === pick.id)) continue;
      slots.push({
        slot_key: key,
        slot_label: SLOT_LABELS[key] || key,
        garment: pick,
      });
    }
    if (slots.length < 2) continue;
    slots.sort((a, b) => getSlotOrderIndex(a.slot_key) - getSlotOrderIndex(b.slot_key));
    const sig = buildOutfitSignature(slots.map((s) => s.garment));
    if (!sig || seenSigs.has(sig)) continue;
    seenSigs.add(sig);
    const scored = scoreManualOutfit(slots, nowIso);
    variants.push({
      signature: scored.signature,
      score_pct: scored.score_pct,
      harmony_pct: scored.harmony_pct,
      slots,
      reasons: scored.reasons,
      storeGarment,
    });
  }

  variants.sort((a, b) => {
    if (b.harmony_pct !== a.harmony_pct) return b.harmony_pct - a.harmony_pct;
    return compareLex(a.signature, b.signature);
  });

  return variants.slice(0, maxVariants);
}

/**
 * Build up to 3 realistic mannequin try-on outfits pairing a store candidate with
 * the user's real active clean wardrobe garments.
 */
export function buildTryOnOutfitsForCandidate(
  candidate,
  garments,
  laundryState = null,
  options = {},
) {
  if (
    !candidate ||
    typeof candidate !== "object" ||
    typeof candidate.category !== "string" ||
    !VALID_CATEGORIES.includes(candidate.category)
  ) {
    return {
      variants: [],
      matchedCount: 0,
      warnings: ["Невалидна категория за проба на манекен."],
    };
  }

  const maxVariants =
    options && Number.isInteger(options.maxVariants) && options.maxVariants >= 1 && options.maxVariants <= 5
      ? options.maxVariants
      : 3;
  const includeLaundry = Boolean(options && options.includeLaundry);
  const nowIso =
    options && typeof options.nowIso === "string" && options.nowIso.trim()
      ? options.nowIso.trim()
      : utcNowIso();

  const candidateId =
    typeof candidate.id === "string" && candidate.id.trim()
      ? candidate.id.trim()
      : STORE_CANDIDATE_ID;
  const rawColor =
    typeof candidate.color_primary === "string" && candidate.color_primary.trim()
      ? candidate.color_primary.trim().toLowerCase()
      : "other";
  const canonicalColorCheck = normalizeColor(rawColor);

  const storeGarment = {
    id: candidateId,
    category: candidate.category,
    season: typeof candidate.season === "string" && candidate.season.trim() ? candidate.season : "all_season",
    color_primary: rawColor || canonicalColorCheck,
    style: typeof candidate.style === "string" && candidate.style.trim() ? candidate.style : "casual",
    status: "active",
    wear_count: 0,
    last_worn_at: null,
    image_rel_path: typeof candidate.image_rel_path === "string" ? candidate.image_rel_path : "",
    isStoreCandidate: true,
  };

  const safeGarments = Array.isArray(garments) ? garments : [];
  const normLaundry = normalizeLaundryState(laundryState);
  const realActive = safeGarments.filter(
    (g) => isValidGarmentObj(g) && g.status === "active" && g.id !== storeGarment.id,
  );
  const poolWithCandidate = [storeGarment, ...realActive];
  const primaryCtx = inferTryOnContext(storeGarment);
  const warnings = [];

  // Pass 1: inferred weather & occasion
  let recommendation = recommendOutfits(
    {
      temp: primaryCtx.temp,
      rain_wind: storeGarment.category === "outerwear" && primaryCtx.temp !== "cold",
      occasion: primaryCtx.occasion,
      anchor_garment_id: storeGarment.id,
      max_variants: maxVariants,
      include_laundry: includeLaundry,
      now_iso: nowIso,
    },
    poolWithCandidate,
    normLaundry,
  );

  // Pass 2: broad mild + casual fallback if strict season/occasion produced 0 combinations
  if (recommendation.variants.length === 0) {
    recommendation = recommendOutfits(
      {
        temp: "mild",
        rain_wind: false,
        occasion: "casual",
        anchor_garment_id: storeGarment.id,
        max_variants: maxVariants,
        include_laundry: includeLaundry,
        now_iso: nowIso,
      },
      poolWithCandidate,
      normLaundry,
    );
  }

  let variants = recommendation.variants.map((variant) => ({
    ...variant,
    storeGarment,
  }));

  // Pass 3: partial-wardrobe assembly so user sees real pairings even without all 4 slots
  if (variants.length === 0) {
    const cleanReal = includeLaundry
      ? realActive
      : realActive.filter((g) => !isGarmentInLaundry(normLaundry, g.id));
    variants = buildPartialTryOnVariants(storeGarment, cleanReal, maxVariants, nowIso);
    if (variants.length === 0) {
      warnings.push(
        "Няма достатъчно чисти активни дрехи в гардероба, за да сглобим проба на манекен.",
      );
    } else {
      warnings.push("Частична проба — добави още активни дрехи за пълни комбинации.");
    }
  }

  const uniquePartnerIds = new Set();
  for (const variant of variants) {
    for (const slot of variant.slots) {
      if (slot.garment && slot.garment.id !== storeGarment.id) {
        uniquePartnerIds.add(slot.garment.id);
      }
    }
  }

  return {
    variants,
    matchedCount: uniquePartnerIds.size,
    warnings,
  };
}
