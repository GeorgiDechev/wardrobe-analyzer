/**
 * Pure Gap & Surplus engine and EUR Shopping List calculator.
 *
 * Critical business rule:
 *   ONLY garments with `status === "active"` participate in inventory counts.
 *   Garments with `declutter`, `repair`, or `archive` are excluded from active counts.
 */

export function roundEur(amount) {
  return Math.round((Number(amount) + Number.EPSILON) * 100) / 100;
}

export function formatEur(amount) {
  return `€${roundEur(amount).toFixed(2)}`;
}

function pairKey(category, season) {
  return `${category}::${season}`;
}

/**
 * Analyze wardrobe garments against the EUR target profile.
 *
 * @param {Array<object>} garments - List of Garment records.
 * @param {object} targetProfile - Validated TargetProfile with `targets` array.
 * @returns {{
 *   kpi: object,
 *   matrixRows: Array<object>,
 *   shoppingList: Array<object>,
 *   outOfProfile: Array<object>,
 * }}
 */
export function analyzeWardrobe(garments, targetProfile) {
  const safeGarments = Array.isArray(garments) ? garments : [];
  const targets =
    targetProfile && Array.isArray(targetProfile.targets) ? targetProfile.targets : [];

  const activeBuckets = new Map();
  let activeCountTotal = 0;
  let declutterCount = 0;
  let repairCount = 0;
  let archiveCount = 0;
  let needsReviewCount = 0;

  for (const garment of safeGarments) {
    if (garment.review_state === "needs_review") {
      needsReviewCount += 1;
    }
    if (garment.status === "active") {
      activeCountTotal += 1;
      const key = pairKey(garment.category, garment.season);
      let bucket = activeBuckets.get(key);
      if (!bucket) {
        bucket = {
          category: garment.category,
          season: garment.season,
          active: 0,
          garment_ids: [],
        };
        activeBuckets.set(key, bucket);
      }
      bucket.active += 1;
      bucket.garment_ids.push(garment.id);
    } else if (garment.status === "declutter") {
      declutterCount += 1;
    } else if (garment.status === "repair") {
      repairCount += 1;
    } else if (garment.status === "archive") {
      archiveCount += 1;
    }
  }

  const coveredKeys = new Set();
  const matrixRows = [];
  let gapCategories = 0;
  let gapUnitsTotal = 0;
  let optimalCategories = 0;
  let surplusCategories = 0;
  let surplusUnitsTotal = 0;

  for (const target of targets) {
    const key = pairKey(target.category, target.season);
    coveredKeys.add(key);
    const bucket = activeBuckets.get(key);
    const active = bucket ? bucket.active : 0;
    const unitPriceEur = Number(target.est_unit_price_eur);

    let state = "optimal";
    let delta = 0;
    let budgetEur = 0;

    if (active < target.min_qty) {
      state = "gap";
      delta = target.min_qty - active;
      budgetEur = roundEur(delta * unitPriceEur);
      gapCategories += 1;
      gapUnitsTotal += delta;
    } else if (active > target.max_qty) {
      state = "surplus";
      delta = active - target.max_qty;
      budgetEur = 0;
      surplusCategories += 1;
      surplusUnitsTotal += delta;
    } else {
      state = "optimal";
      delta = 0;
      budgetEur = 0;
      optimalCategories += 1;
    }

    matrixRows.push({
      category: target.category,
      season: target.season,
      active,
      min_qty: target.min_qty,
      ideal_qty: target.ideal_qty,
      max_qty: target.max_qty,
      est_unit_price_eur: unitPriceEur,
      state,
      delta,
      budget_eur: budgetEur,
    });
  }

  // Fail-visible: active garments whose (category, season) is not in target_profile
  const outOfProfile = [];
  let outOfProfileItems = 0;
  for (const [key, bucket] of activeBuckets.entries()) {
    if (!coveredKeys.has(key)) {
      outOfProfileItems += bucket.active;
      outOfProfile.push({
        category: bucket.category,
        season: bucket.season,
        active: bucket.active,
        garment_ids: [...bucket.garment_ids],
      });
    }
  }
  outOfProfile.sort((a, b) => {
    if (b.active !== a.active) return b.active - a.active;
    if (a.category !== b.category) return a.category < b.category ? -1 : 1;
    return a.season < b.season ? -1 : a.season > b.season ? 1 : 0;
  });

  // Shopping List in EUR: all gap rows sorted by largest deficit/budget first
  const shoppingList = matrixRows
    .filter((row) => row.state === "gap")
    .map((row) => ({
      category: row.category,
      season: row.season,
      active: row.active,
      min_qty: row.min_qty,
      ideal_qty: row.ideal_qty,
      max_qty: row.max_qty,
      missing_qty: row.delta,
      est_unit_price_eur: row.est_unit_price_eur,
      line_total_eur: row.budget_eur,
    }))
    .sort((a, b) => {
      if (b.line_total_eur !== a.line_total_eur) return b.line_total_eur - a.line_total_eur;
      if (b.missing_qty !== a.missing_qty) return b.missing_qty - a.missing_qty;
      if (a.category !== b.category) return a.category < b.category ? -1 : 1;
      return a.season < b.season ? -1 : a.season > b.season ? 1 : 0;
    });

  const totalShoppingBudgetEur = roundEur(
    shoppingList.reduce((acc, item) => acc + item.line_total_eur, 0),
  );

  return {
    kpi: {
      total_items: safeGarments.length,
      active_items: activeCountTotal,
      excluded_items: safeGarments.length - activeCountTotal,
      declutter_items: declutterCount,
      repair_items: repairCount,
      archive_items: archiveCount,
      needs_review_count: needsReviewCount,
      gap_categories: gapCategories,
      gap_units_total: gapUnitsTotal,
      optimal_categories: optimalCategories,
      surplus_categories: surplusCategories,
      surplus_units_total: surplusUnitsTotal,
      out_of_profile_items: outOfProfileItems,
      total_shopping_budget_eur: totalShoppingBudgetEur,
    },
    matrixRows,
    shoppingList,
    outOfProfile,
  };
}
