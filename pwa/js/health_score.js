/**
 * Pure Wardrobe Health Score (0-100) engine (zero DOM dependencies).
 *
 * Computes a deterministic 0..100 integer score over `status === "active"` garments
 * using the Gap & Surplus matrix from `engine.js` and rotation metrics from `economics.js`:
 *   - Balance (max 40 pts): target profile alignment across optimal/gap/surplus rows
 *   - Rotation (max 35 pts): active garments not sitting idle in Dust Detector (>= 180 days)
 *   - Efficiency (max 25 pts): active garments with wear_count >= 1
 *
 * Fail-closed guarantees:
 *   - Zero NaN or Infinity values can ever be emitted.
 *   - Deterministic sorting for top deductions (up to 3 actionable items).
 */

import { calculateWardrobeEconomics, round2 } from "./economics.js";
import { analyzeWardrobe } from "./engine.js";
import { utcNowIso } from "./schema.js";

const MAX_BALANCE_SCORE = 40;
const MAX_ROTATION_SCORE = 35;
const MAX_EFFICIENCY_SCORE = 25;

function clampInt(value, min, max) {
  if (!Number.isFinite(value)) {
    return min;
  }
  const rounded = Math.round(value);
  return Math.max(min, Math.min(max, rounded));
}

function compareLex(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function resolveGrade(score) {
  if (score >= 85) return "Отличен";
  if (score >= 70) return "Добър";
  if (score >= 50) return "Нужда от баланс";
  return "Критичен";
}

/**
 * Calculate the deterministic 0-100 Wardrobe Health Score and actionable deductions.
 *
 * @param {Array<object>} garments
 * @param {object} targetProfile
 * @param {object | null | undefined} economics - Precomputed `calculateWardrobeEconomics` output (optional).
 * @param {string} [nowIso]
 * @returns {{
 *   score: number,
 *   grade: string,
 *   is_empty: boolean,
 *   breakdown: {
 *     balance: { score: number, max: number },
 *     rotation: { score: number, max: number },
 *     efficiency: { score: number, max: number },
 *   },
 *   deductions: Array<{
 *     code: "dust" | "surplus" | "gap" | "unworn",
 *     points_lost: number,
 *     label: string,
 *     target_tab: string,
 *     target_subview: string,
 *   }>,
 * }}
 */
export function calculateWardrobeHealthScore(
  garments,
  targetProfile,
  economics = null,
  nowIso = utcNowIso(),
) {
  const safeGarments = Array.isArray(garments) ? garments : [];
  const activeGarments = safeGarments.filter((g) => g && g.status === "active");
  const activeCount = activeGarments.length;

  if (activeCount === 0) {
    return {
      score: 0,
      grade: "Празен гардероб",
      is_empty: true,
      breakdown: {
        balance: { score: 0, max: MAX_BALANCE_SCORE },
        rotation: { score: 0, max: MAX_ROTATION_SCORE },
        efficiency: { score: 0, max: MAX_EFFICIENCY_SCORE },
      },
      deductions: [],
    };
  }

  const analysis = analyzeWardrobe(safeGarments, targetProfile);
  const matrixRows = Array.isArray(analysis.matrixRows) ? analysis.matrixRows : [];
  const resolvedEconomics =
    economics && typeof economics === "object" && Array.isArray(economics.dust_items)
      ? economics
      : calculateWardrobeEconomics(safeGarments, nowIso);

  // 1. Balance component (max 40 pts)
  let weightSum = 0;
  let gapCount = 0;
  let surplusCount = 0;
  let gapPenaltyWeight = 0;
  let surplusPenaltyWeight = 0;

  for (const row of matrixRows) {
    let rowWeight = 1.0;
    if (row.state === "gap") {
      gapCount += 1;
      const missingQty = Number.isFinite(row.delta) ? Math.max(0, row.delta) : 0;
      const minQty = Number.isFinite(row.min_qty) ? Math.max(row.min_qty, 1) : 1;
      rowWeight = Math.max(0, 1 - missingQty / minQty);
      gapPenaltyWeight += 1 - rowWeight;
    } else if (row.state === "surplus") {
      surplusCount += 1;
      const excessQty = Number.isFinite(row.delta) ? Math.max(0, row.delta) : 0;
      const maxQty = Number.isFinite(row.max_qty) ? Math.max(row.max_qty, 1) : 1;
      rowWeight = Math.max(0, 1 - excessQty / maxQty);
      surplusPenaltyWeight += 1 - rowWeight;
    }
    weightSum += rowWeight;
  }

  const rowCount = matrixRows.length;
  const balanceScore =
    rowCount > 0
      ? clampInt(Math.round(MAX_BALANCE_SCORE * (weightSum / rowCount)), 0, MAX_BALANCE_SCORE)
      : 0;

  // 2. Rotation component (max 35 pts)
  const dustItems = Array.isArray(resolvedEconomics.dust_items) ? resolvedEconomics.dust_items : [];
  const dustCount = dustItems.length;
  const rotationScore = clampInt(
    Math.round((MAX_ROTATION_SCORE * Math.max(0, activeCount - dustCount)) / activeCount),
    0,
    MAX_ROTATION_SCORE,
  );

  // 3. Efficiency component (max 25 pts)
  let wornCount = 0;
  for (const garment of activeGarments) {
    if (Number.isInteger(garment.wear_count) && garment.wear_count >= 1) {
      wornCount += 1;
    }
  }
  const efficiencyScore = clampInt(
    Math.round(MAX_EFFICIENCY_SCORE * (wornCount / activeCount)),
    0,
    MAX_EFFICIENCY_SCORE,
  );

  const totalScore = clampInt(balanceScore + rotationScore + efficiencyScore, 0, 100);
  const grade = resolveGrade(totalScore);

  // Automatic actionable deductions (up to top 3 by points_lost desc)
  const deductions = [];

  const dustPointsLost = MAX_ROTATION_SCORE - rotationScore;
  if (dustCount > 0 && dustPointsLost > 0) {
    const frozenSumRaw = dustItems.reduce((sum, entry) => {
      const val = entry && typeof entry.frozen_value_eur === "number" ? entry.frozen_value_eur : 0;
      return sum + (Number.isFinite(val) && val > 0 ? val : 0);
    }, 0);
    const frozenEur = round2(frozenSumRaw);
    deductions.push({
      code: "dust",
      points_lost: dustPointsLost,
      label: `-${dustPointsLost} т. заради ${dustCount} забравени дрехи (>180 дни, ${frozenEur.toFixed(2)} €)`,
      target_tab: "matrix",
      target_subview: "economics",
    });
  }

  const balancePointsLost = MAX_BALANCE_SCORE - balanceScore;
  if (balancePointsLost > 0 && rowCount > 0) {
    let surplusPointsLost = 0;
    let gapPointsLost = 0;

    if (surplusCount > 0 && gapCount === 0) {
      surplusPointsLost = balancePointsLost;
    } else if (gapCount > 0 && surplusCount === 0) {
      gapPointsLost = balancePointsLost;
    } else if (surplusCount > 0 && gapCount > 0) {
      surplusPointsLost = Math.round(MAX_BALANCE_SCORE * (surplusPenaltyWeight / rowCount));
      gapPointsLost = Math.round(MAX_BALANCE_SCORE * (gapPenaltyWeight / rowCount));
      const diff = balancePointsLost - (surplusPointsLost + gapPointsLost);
      if (diff !== 0) {
        if (gapPenaltyWeight >= surplusPenaltyWeight) {
          gapPointsLost = Math.max(0, gapPointsLost + diff);
        } else {
          surplusPointsLost = Math.max(0, surplusPointsLost + diff);
        }
      }
    }

    if (surplusCount > 0 && surplusPointsLost > 0) {
      deductions.push({
        code: "surplus",
        points_lost: surplusPointsLost,
        label: `-${surplusPointsLost} т. заради ${surplusCount} категории в излишък`,
        target_tab: "matrix",
        target_subview: "gap",
      });
    }

    if (gapCount > 0 && gapPointsLost > 0) {
      deductions.push({
        code: "gap",
        points_lost: gapPointsLost,
        label: `-${gapPointsLost} т. заради ${gapCount} категории с липси`,
        target_tab: "shopping",
        target_subview: "list",
      });
    }
  }

  const unwornCount = activeCount - wornCount;
  const unwornPointsLost = MAX_EFFICIENCY_SCORE - efficiencyScore;
  if (unwornCount > 0 && unwornPointsLost > 0) {
    deductions.push({
      code: "unworn",
      points_lost: unwornPointsLost,
      label: `-${unwornPointsLost} т. заради ${unwornCount} активни дрехи с 0 носения`,
      target_tab: "inventory",
      target_subview: "outfits",
    });
  }

  deductions.sort((a, b) => {
    if (b.points_lost !== a.points_lost) {
      return b.points_lost - a.points_lost;
    }
    return compareLex(a.code, b.code);
  });

  return {
    score: totalScore,
    grade,
    is_empty: false,
    breakdown: {
      balance: { score: balanceScore, max: MAX_BALANCE_SCORE },
      rotation: { score: rotationScore, max: MAX_ROTATION_SCORE },
      efficiency: { score: efficiencyScore, max: MAX_EFFICIENCY_SCORE },
    },
    deductions: deductions.slice(0, 3),
  };
}
