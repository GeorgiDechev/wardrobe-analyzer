/**
 * Matrix Tab ("Матрица"): KPI strip + Gap / Optimal / Surplus rows + Out-of-Profile section.
 */

import { formatEur } from "../engine.js";
import { CATEGORY_LABELS, SEASON_LABELS } from "../schema.js";

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function stateBadgeHtml(row) {
  if (row.state === "gap") {
    return `<span class="pill pill-gap">Дефицит −${row.delta}</span>`;
  }
  if (row.state === "surplus") {
    return `<span class="pill pill-surplus">Излишък +${row.delta}</span>`;
  }
  return `<span class="pill pill-optimal">Оптимално</span>`;
}

function progressWidthPercent(row) {
  const denom = Math.max(row.max_qty, 1);
  return Math.min(100, Math.round((row.active / denom) * 100));
}

export function renderMatrixView(container, { analysis, targetProfile, actions }) {
  const { kpi, matrixRows, outOfProfile } = analysis;

  const reviewTileHtml =
    kpi.needs_review_count > 0
      ? `
        <button type="button" class="kpi-tile clickable" data-action="open-review">
          <span class="kpi-label">За ревю</span>
          <span class="kpi-value text-review">${kpi.needs_review_count}</span>
          <span class="kpi-sub">Натисни за проверка →</span>
        </button>
      `
      : `
        <div class="kpi-tile">
          <span class="kpi-label">Изключени</span>
          <span class="kpi-value">${kpi.excluded_items}</span>
          <span class="kpi-sub">разчиств. / ремонт / архив</span>
        </div>
      `;

  const matrixCardsHtml = matrixRows
    .map((row) => {
      const catLabel = CATEGORY_LABELS[row.category] || row.category;
      const seasonLabel = SEASON_LABELS[row.season] || row.season;
      const pct = progressWidthPercent(row);
      const budgetSuffix =
        row.state === "gap"
          ? `<span class="text-gap">Бюджет: <strong>${escapeHtml(formatEur(row.budget_eur))}</strong></span>`
          : `<span class="kpi-sub">Ед. цена: ${escapeHtml(formatEur(row.est_unit_price_eur))}</span>`;

      return `
        <article class="matrix-row state-${escapeHtml(row.state)}">
          <div class="matrix-row-top">
            <div>
              <div class="matrix-cat">${escapeHtml(catLabel)}</div>
              <div class="matrix-season">${escapeHtml(seasonLabel)}</div>
            </div>
            ${stateBadgeHtml(row)}
          </div>
          <div class="progress-track" aria-hidden="true">
            <div class="progress-fill ${escapeHtml(row.state)}" style="width: ${pct}%"></div>
          </div>
          <div class="matrix-stats">
            <span>Активни: <span class="matrix-count-strong">${row.active}</span> (цел ${row.min_qty}–${row.max_qty}, идеал ${row.ideal_qty})</span>
            ${budgetSuffix}
          </div>
        </article>
      `;
    })
    .join("");

  const outOfProfileHtml =
    outOfProfile.length > 0
      ? `
        <section class="card out-of-profile-card">
          <div class="section-header">
            <div>
              <h2 class="section-title text-surplus">Извън таргет профила</h2>
              <p class="section-hint">Активни дрехи в комбинации (категория + сезон), неописани в профила.</p>
            </div>
            <span class="pill pill-surplus">${kpi.out_of_profile_items} бр.</span>
          </div>
          <div>
            ${outOfProfile
              .map((entry) => {
                const catLabel = CATEGORY_LABELS[entry.category] || entry.category;
                const seasonLabel = SEASON_LABELS[entry.season] || entry.season;
                return `
                  <div class="out-row">
                    <span><strong>${escapeHtml(catLabel)}</strong> • ${escapeHtml(seasonLabel)}</span>
                    <span class="pill pill-neutral">${entry.active} активни</span>
                  </div>
                `;
              })
              .join("")}
          </div>
        </section>
      `
      : "";

  container.innerHTML = `
    <section class="kpi-grid" aria-label="Ключови показатели">
      <div class="kpi-tile">
        <span class="kpi-label">Активни дрехи</span>
        <span class="kpi-value">${kpi.active_items}</span>
        <span class="kpi-sub">от ${kpi.total_items} общо</span>
      </div>
      <button type="button" class="kpi-tile clickable" data-action="open-shopping">
        <span class="kpi-label">Бюджет за пазар</span>
        <span class="kpi-value text-blue">${escapeHtml(formatEur(kpi.total_shopping_budget_eur))}</span>
        <span class="kpi-sub">${kpi.gap_units_total} липсващи бр.</span>
      </button>
      <div class="kpi-tile">
        <span class="kpi-label">Дефицит (Gap)</span>
        <span class="kpi-value text-gap">${kpi.gap_categories}</span>
        <span class="kpi-sub">категории под мин.</span>
      </div>
      <div class="kpi-tile">
        <span class="kpi-label">Оптимално</span>
        <span class="kpi-value text-optimal">${kpi.optimal_categories}</span>
        <span class="kpi-sub">в целеви граници</span>
      </div>
      <div class="kpi-tile">
        <span class="kpi-label">Излишък (Surplus)</span>
        <span class="kpi-value text-surplus">${kpi.surplus_categories}</span>
        <span class="kpi-sub">+${kpi.surplus_units_total} над макс.</span>
      </div>
      ${reviewTileHtml}
    </section>

    <section class="card">
      <div class="section-header">
        <div>
          <h2 class="section-title">Gap &amp; Surplus матрица</h2>
          <p class="section-hint">${escapeHtml(targetProfile.profile_name)} • Само „Активна“ влиза в бройката</p>
        </div>
        <span class="pill pill-neutral">${matrixRows.length} реда</span>
      </div>
      <div class="matrix-list">
        ${matrixCardsHtml}
      </div>
    </section>

    ${outOfProfileHtml}
  `;

  const reviewBtn = container.querySelector('[data-action="open-review"]');
  if (reviewBtn) {
    reviewBtn.addEventListener("click", () => {
      actions.openInventoryReviewOnly();
    });
  }

  const shoppingBtn = container.querySelector('[data-action="open-shopping"]');
  if (shoppingBtn) {
    shoppingBtn.addEventListener("click", () => {
      actions.switchTab("shopping");
    });
  }

  return () => {};
}
