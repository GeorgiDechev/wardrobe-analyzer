/**
 * Shopping Tab ("Пазар"): EUR Shopping List sorted by largest deficit/budget + "+ Купих го" prefill.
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

export function renderShoppingView(container, { analysis, actions }) {
  const { kpi, shoppingList } = analysis;

  const listHtml =
    shoppingList.length === 0
      ? `
        <section class="card empty-state">
          <h2 class="section-title text-optimal">Няма липси в гардероба</h2>
          <p class="section-hint">Всички категории в таргет профила покриват минималните количества (€0.00).</p>
        </section>
      `
      : `
        <section class="shopping-list" aria-label="Списък за пазаруване">
          ${shoppingList
            .map((item) => {
              const catLabel = CATEGORY_LABELS[item.category] || item.category;
              const seasonLabel = SEASON_LABELS[item.season] || item.season;
              return `
                <article class="shopping-item">
                  <div class="shopping-item-head">
                    <div>
                      <div class="matrix-cat">${escapeHtml(catLabel)}</div>
                      <div class="matrix-season">${escapeHtml(seasonLabel)} • Налични ${item.active} / мин. ${item.min_qty}</div>
                      <div style="margin-top: 6px;">
                        <span class="pill pill-gap">Липсват: ${item.missing_qty} бр.</span>
                      </div>
                    </div>
                    <div class="shopping-price-col">
                      <div class="shopping-line-total">${escapeHtml(formatEur(item.line_total_eur))}</div>
                      <div class="shopping-unit-price">${escapeHtml(formatEur(item.est_unit_price_eur))} / бр.</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    class="btn btn-primary btn-full"
                    data-buy-category="${escapeHtml(item.category)}"
                    data-buy-season="${escapeHtml(item.season)}"
                  >
                    + Купих го
                  </button>
                </article>
              `;
            })
            .join("")}
        </section>
      `;

  container.innerHTML = `
    <section class="budget-hero">
      <span class="kpi-label">Общ бюджет за попълване (EUR)</span>
      <div class="budget-amount">${escapeHtml(formatEur(kpi.total_shopping_budget_eur))}</div>
      <div class="section-hint">
        ${shoppingList.length} категории с дефицит • Общо ${kpi.gap_units_total} бр. за покупка
      </div>
    </section>

    ${listHtml}
  `;

  container.querySelectorAll("[data-buy-category]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const category = btn.getAttribute("data-buy-category");
      const season = btn.getAttribute("data-buy-season");
      actions.openCaptureWithPrefill({ category, season });
    });
  });

  return () => {};
}
