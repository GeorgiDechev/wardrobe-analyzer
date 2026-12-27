/**
 * Pure Anti-Impulse Store Check Engine (zero DOM dependencies).
 *
 * Evaluates a purchase candidate in the store against active wardrobe inventory,
 * EUR target profile, duplicate colors, color harmony, and projected CPW (10/30/60 wears).
 *
 * Fail-closed guarantees:
 *   - Strict validation of candidate category, season, style, color_primary, price_eur.
 *   - Strictly evaluates only `status === "active"` garments.
 *   - Zero NaN or Infinity values; currency strictly EUR (€).
 */

import { calculateGarmentCompatibility, normalizeColor } from "./color_harmony.js";
import { round2 } from "./economics.js";
import { analyzeWardrobe, formatEur } from "./engine.js";
import {
  CATEGORY_LABELS,
  SEASON_LABELS,
  SchemaValidationError,
  VALID_CATEGORIES,
  VALID_SEASONS,
  VALID_STYLES,
} from "./schema.js";

const PRICE_BUDGET_MULTIPLIER = 1.35;
const MIN_BUY_COMPATIBILITY_PCT = 65;

const VERDICT_LABELS = Object.freeze({
  BUY: "КУПИ — Покрива реален дефицит",
  THINK: "ПОМИСЛИ — Провери детайлите преди покупка",
  STOP: "СТОП — Висок риск от импулсивна покупка",
});

function validateCandidate(candidate) {
  if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new SchemaValidationError("Purchase candidate must be an object.");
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

  if (typeof candidate.style !== "string" || !VALID_STYLES.includes(candidate.style)) {
    throw new SchemaValidationError(
      `Invalid candidate style "${String(candidate.style)}". Allowed: ${VALID_STYLES.join(", ")}.`,
    );
  }

  if (typeof candidate.color_primary !== "string" || !candidate.color_primary.trim()) {
    throw new SchemaValidationError("Candidate color_primary must be a non-empty string.");
  }

  let priceEur = null;
  if (candidate.price_eur !== null && candidate.price_eur !== undefined) {
    if (
      typeof candidate.price_eur !== "number" ||
      !Number.isFinite(candidate.price_eur) ||
      candidate.price_eur < 0
    ) {
      throw new SchemaValidationError(
        `Candidate price_eur must be a finite number >= 0 or null, got: ${String(candidate.price_eur)}.`,
      );
    }
    priceEur = round2(candidate.price_eur);
  }

  return {
    category: candidate.category,
    season: candidate.season,
    style: candidate.style,
    color_primary: candidate.color_primary.trim().toLowerCase(),
    price_eur: priceEur,
  };
}

/**
 * Evaluate a prospective garment purchase in the store.
 *
 * @param {{ category: string, season: string, color_primary: string, style: string, price_eur?: number | null }} candidate
 * @param {Array<object>} garments
 * @param {object} targetProfile
 * @returns {{
 *   verdict: "BUY" | "THINK" | "STOP",
 *   verdict_label: string,
 *   reasons: Array<string>,
 *   slot_status: object,
 *   exact_color_matches: Array<object>,
 *   same_slot_items: Array<object>,
 *   compatibility: { score_pct: number | null, compared_count: number, compatible_count: number },
 *   projected_cpw: { price_eur: number, cpw_10_eur: number, cpw_30_eur: number, cpw_60_eur: number } | null,
 *   budget_delta_eur: number | null,
 * }}
 */
export function evaluatePurchaseCandidate(candidate, garments, targetProfile) {
  const validCandidate = validateCandidate(candidate);
  const safeGarments = Array.isArray(garments) ? garments : [];
  const activeGarments = safeGarments.filter((g) => g && g.status === "active");

  // 1. Slot status via engine.js (strictly over active garments)
  const analysis = analyzeWardrobe(activeGarments, targetProfile);
  const matchedRow =
    analysis.matrixRows.find(
      (row) => row.category === validCandidate.category && row.season === validCandidate.season,
    ) || null;

  // 2. Similar active garments
  const candidateNormColor = normalizeColor(validCandidate.color_primary);
  const exactColorMatches = activeGarments.filter(
    (g) =>
      g.category === validCandidate.category &&
      normalizeColor(g.color_primary) === candidateNormColor,
  );
  const sameSlotItems = activeGarments.filter(
    (g) => g.category === validCandidate.category && g.season === validCandidate.season,
  );

  const slotStatus = matchedRow
    ? {
        state: matchedRow.state,
        active: matchedRow.active,
        min_qty: matchedRow.min_qty,
        ideal_qty: matchedRow.ideal_qty,
        max_qty: matchedRow.max_qty,
        est_unit_price_eur: round2(matchedRow.est_unit_price_eur),
        delta: matchedRow.delta,
      }
    : {
        state: "untracked",
        active: sameSlotItems.length,
        min_qty: null,
        ideal_qty: null,
        max_qty: null,
        est_unit_price_eur: null,
        delta: 0,
      };

  // 3. Color harmony compatibility with complementary active garments
  const compatibility = calculateGarmentCompatibility(validCandidate, activeGarments);

  // 4. Projected CPW & budget delta in EUR
  const priceEur = validCandidate.price_eur;
  const projectedCpw =
    priceEur !== null
      ? {
          price_eur: priceEur,
          cpw_10_eur: round2(priceEur / 10),
          cpw_30_eur: round2(priceEur / 30),
          cpw_60_eur: round2(priceEur / 60),
        }
      : null;

  const estUnitPriceEur = slotStatus.est_unit_price_eur;
  const budgetDeltaEur =
    priceEur !== null && estUnitPriceEur !== null ? round2(priceEur - estUnitPriceEur) : null;

  const maxAllowedPriceEur =
    estUnitPriceEur !== null ? round2(estUnitPriceEur * PRICE_BUDGET_MULTIPLIER) : null;
  const priceWithinThreshold =
    maxAllowedPriceEur === null || priceEur === null || priceEur <= maxAllowedPriceEur;
  const compatibilityPasses =
    compatibility.score_pct === null || compatibility.score_pct >= MIN_BUY_COMPATIBILITY_PCT;

  // 5. Deterministic verdict
  let verdict = "THINK";
  if (
    slotStatus.state === "surplus" ||
    (slotStatus.state !== "gap" && exactColorMatches.length >= 2)
  ) {
    verdict = "STOP";
  } else if (
    slotStatus.state === "gap" &&
    exactColorMatches.length === 0 &&
    compatibilityPasses &&
    priceWithinThreshold
  ) {
    verdict = "BUY";
  }

  // 6. Clear Bulgarian reasons
  const catLabel = CATEGORY_LABELS[validCandidate.category] || validCandidate.category;
  const seasonLabel = SEASON_LABELS[validCandidate.season] || validCandidate.season;
  const reasons = [];

  if (slotStatus.state === "gap") {
    reasons.push(
      `Категорията „${catLabel}“ (${seasonLabel}) е в дефицит: имаш ${slotStatus.active} от мин. ${slotStatus.min_qty} активни бр.`,
    );
  } else if (slotStatus.state === "optimal") {
    reasons.push(
      `Категорията „${catLabel}“ (${seasonLabel}) вече е в оптимални граници (${slotStatus.active} от ${slotStatus.min_qty}–${slotStatus.max_qty} бр.).`,
    );
  } else if (slotStatus.state === "surplus") {
    reasons.push(
      `Категорията „${catLabel}“ (${seasonLabel}) вече е в излишък (${slotStatus.active} при макс. ${slotStatus.max_qty} бр.).`,
    );
  } else {
    reasons.push(
      `Комбинацията „${catLabel}“ (${seasonLabel}) не е в таргет профила (текущо имаш ${slotStatus.active} активни бр.).`,
    );
  }

  if (exactColorMatches.length >= 2) {
    reasons.push(
      `Вече имаш ${exactColorMatches.length} активни дрехи в категория „${catLabel}“ в същия цвят.`,
    );
  } else if (exactColorMatches.length === 1) {
    reasons.push(
      `Вече имаш 1 активна дреха в категория „${catLabel}“ в същия цвят.`,
    );
  } else {
    reasons.push(`Нямаш дубликат в същия цвят в категория „${catLabel}“.`);
  }

  if (compatibility.score_pct === null) {
    reasons.push(
      "Нямаш комплементарни активни дрехи за изчисление на цветовата съвместимост.",
    );
  } else if (compatibility.score_pct >= MIN_BUY_COMPATIBILITY_PCT) {
    reasons.push(
      `Цветовата съвместимост е ${compatibility.score_pct}% (${compatibility.compatible_count} от ${compatibility.compared_count} комплементарни дрехи).`,
    );
  } else {
    reasons.push(
      `Ниска цветова съвместимост: ${compatibility.score_pct}% (${compatibility.compatible_count} от ${compatibility.compared_count} комплементарни дрехи).`,
    );
  }

  if (priceEur !== null && estUnitPriceEur !== null) {
    if (!priceWithinThreshold) {
      reasons.push(
        `Цената (${formatEur(priceEur)}) надвишава с над 35% целевата единична цена (${formatEur(estUnitPriceEur)}).`,
      );
    } else if (budgetDeltaEur !== null && budgetDeltaEur > 0) {
      reasons.push(
        `Цената (${formatEur(priceEur)}) е с ${formatEur(budgetDeltaEur)} над целевата (${formatEur(estUnitPriceEur)}), но е в допустимия праг (+35%).`,
      );
    } else {
      reasons.push(
        `Цената (${formatEur(priceEur)}) е в рамките на целевата единична цена (${formatEur(estUnitPriceEur)}).`,
      );
    }
  }

  return {
    verdict,
    verdict_label: VERDICT_LABELS[verdict],
    reasons,
    slot_status: slotStatus,
    exact_color_matches: exactColorMatches,
    same_slot_items: sameSlotItems,
    compatibility,
    projected_cpw: projectedCpw,
    budget_delta_eur: budgetDeltaEur,
  };
}
