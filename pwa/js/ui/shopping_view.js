/**
 * Shopping Tab ("Пазар"):
 *   - Segmented switch: [Списък EUR] | [Anti-Impulse] (default: Списък EUR)
 *   - EUR Shopping List sorted by largest deficit/budget + "+ Купих го" prefill
 *   - Anti-Impulse Store Check delegated to `anti_impulse_view.js`
 */

import { formatEur } from "../engine.js";
import { CATEGORY_LABELS, SEASON_LABELS } from "../schema.js";
import { renderAntiImpulseView } from "./anti_impulse_view.js";

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderShoppingSegmentedHtml(activeSubView) {
  return `
    <div class="segmented-control" role="tablist" aria-label="Изглед на Пазар">
      <button
        type="button"
        role="tab"
        class="segmented-btn ${activeSubView === "list" ? "active" : ""}"
        data-shopping-subview="list"
        aria-selected="${activeSubView === "list" ? "true" : "false"}"
      >
        Списък EUR
      </button>
      <button
        type="button"
        role="tab"
        class="segmented-btn ${activeSubView === "anti_impulse" ? "active" : ""}"
        data-shopping-subview="anti_impulse"
        aria-selected="${activeSubView === "anti_impulse" ? "true" : "false"}"
      >
        Anti-Impulse
      </button>
    </div>
  `;
}

function wireShoppingSubViewSwitch(container, activeSubView, actions) {
  container.querySelectorAll("[data-shopping-subview]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextSubView = btn.getAttribute("data-shopping-subview");
      if (nextSubView && nextSubView !== activeSubView) {
        actions.setShoppingSubView(nextSubView);
      }
    });
  });
}

export function renderShoppingView(
  container,
  {
    analysis,
    garments = [],
    targetProfile = null,
    savingsBudget = null,
    yearSummary = null,
    subView = "list",
    antiImpulseDraft = null,
    laundryState = null,
    meta = {},
    dbApi = null,
    actions,
  },
) {
  const activeSubView = subView === "anti_impulse" ? "anti_impulse" : "list";
  const segmentedHtml = renderShoppingSegmentedHtml(activeSubView);

  if (activeSubView === "anti_impulse") {
    const cleanup = renderAntiImpulseView(container, {
      headerHtml: segmentedHtml,
      garments,
      targetProfile,
      savingsBudget,
      laundryState,
      meta,
      draft: antiImpulseDraft,
      dbApi,
      actions,
    });
    wireShoppingSubViewSwitch(container, activeSubView, actions);
    return cleanup;
  }

  const { kpi, shoppingList } = analysis;

  const hasBudget = yearSummary && yearSummary.annual_budget_eur !== null;
  const hasSavings = yearSummary && yearSummary.saved_eur > 0;
  const financeStripHtml =
    hasBudget || hasSavings
      ? `
        <section class="finance-strip" aria-label="Годишен бюджет и спестени EUR">
          ${
            hasBudget
              ? `
                <div class="finance-strip-item">
                  <span class="kpi-label">Годишен бюджет (${escapeHtml(yearSummary.year)})</span>
                  <span class="finance-strip-val ${yearSummary.over_budget ? "text-gap" : "text-blue"}">
                    ${
                      yearSummary.over_budget
                        ? `Преразход ${escapeHtml(formatEur(Math.abs(yearSummary.remaining_budget_eur)))}`
                        : `Остават ${escapeHtml(formatEur(yearSummary.remaining_budget_eur))}`
                    }
                  </span>
                </div>
              `
              : ""
          }
          ${
            hasSavings
              ? `
                <div class="finance-strip-item">
                  <span class="kpi-label">Спестени (${escapeHtml(yearSummary.year)})</span>
                  <span class="finance-strip-val text-optimal">
                    +${yearSummary.saved_eur.toFixed(2)} € (${yearSummary.avoided_count})
                  </span>
                </div>
              `
              : ""
          }
        </section>
      `
      : "";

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
    ${segmentedHtml}
    ${financeStripHtml}

    <section class="budget-hero">
      <span class="kpi-label">Общ бюджет за попълване (EUR)</span>
      <div class="budget-amount">${escapeHtml(formatEur(kpi.total_shopping_budget_eur))}</div>
      <div class="section-hint">
        ${shoppingList.length} категории с дефицит • Общо ${kpi.gap_units_total} бр. за покупка
      </div>
    </section>

    ${listHtml}
  `;

  wireShoppingSubViewSwitch(container, activeSubView, actions);

  container.querySelectorAll("[data-buy-category]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const category = btn.getAttribute("data-buy-category");
      const season = btn.getAttribute("data-buy-season");
      actions.openCaptureWithPrefill({ category, season, source: "shopping" });
    });
  });

  return () => {};
}
