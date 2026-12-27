/**
 * Matrix Tab ("Матрица"):
 *   - Segmented switch: [Gap & Surplus] | [Икономика EUR] (default: Gap & Surplus)
 *   - Gap & Surplus view: KPI strip + Gap / Optimal / Surplus rows + Out-of-Profile section
 *   - Икономика EUR view: 4 KPI cards + Dust Detector (>180 days) + Top 5 Best vs Worst Value
 */

import { decrementWear, logWear } from "../economics.js";
import { formatEur } from "../engine.js";
import {
  LAUNDRY_META_KEY,
  normalizeLaundryState,
  recordWearInLaundry,
  revertWearInLaundry,
} from "../laundry.js";
import { CATEGORY_LABELS, SEASON_LABELS, utcNowIso, validateGarment } from "../schema.js";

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

function formatWearLabel(wearCount) {
  return wearCount === 1 ? "1 носене" : `${wearCount} носения`;
}

function renderSegmentedControlHtml(activeSubView) {
  return `
    <div class="segmented-control" role="tablist" aria-label="Изглед на Матрица">
      <button
        type="button"
        role="tab"
        class="segmented-btn ${activeSubView === "gap" ? "active" : ""}"
        data-matrix-subview="gap"
        aria-selected="${activeSubView === "gap" ? "true" : "false"}"
      >
        Gap &amp; Surplus
      </button>
      <button
        type="button"
        role="tab"
        class="segmented-btn ${activeSubView === "economics" ? "active" : ""}"
        data-matrix-subview="economics"
        aria-selected="${activeSubView === "economics" ? "true" : "false"}"
      >
        Икономика EUR
      </button>
    </div>
  `;
}

function renderValueRankList(items, { emptyText, badgeClass }) {
  if (!items || items.length === 0) {
    return `<p class="section-hint">${escapeHtml(emptyText)}</p>`;
  }

  return `
    <div class="value-rank-list">
      ${items
        .map((entry, idx) => {
          const g = entry.garment;
          const catLabel = CATEGORY_LABELS[g.category] || g.category;
          const seasonLabel = SEASON_LABELS[g.season] || g.season;
          const cpwLabel = entry.is_unworn
            ? `${entry.cpw_eur.toFixed(2)} € (неносена)`
            : `${entry.cpw_eur.toFixed(2)} €/нос.`;

          return `
            <div class="value-rank-row">
              <div class="value-rank-left">
                <span class="value-rank-idx">${idx + 1}</span>
                <div>
                  <div class="value-rank-title">${escapeHtml(catLabel)} • ${escapeHtml(g.color_primary)}</div>
                  <div class="value-rank-sub">
                    ${escapeHtml(seasonLabel)} · ${escapeHtml(formatEur(entry.purchase_price_eur))} · ${escapeHtml(formatWearLabel(entry.wear_count))}
                  </div>
                </div>
              </div>
              <span class="pill ${escapeHtml(badgeClass)}">${escapeHtml(cpwLabel)}</span>
            </div>
          `;
        })
        .join("")}
    </div>
  `;
}

function renderEconomicsSubView(container, { economics, dbApi, actions }) {
  const safeEcon = economics || {
    active_count: 0,
    priced_active_count: 0,
    unpriced_active_count: 0,
    total_active_capital_eur: 0,
    total_wears_active: 0,
    avg_cpw_eur: null,
    dust_items: [],
    frozen_capital_eur: 0,
    best_value_items: [],
    worst_value_items: [],
  };

  const coveragePct =
    safeEcon.active_count > 0
      ? Math.round((safeEcon.priced_active_count / safeEcon.active_count) * 100)
      : 0;
  const avgCpwText =
    safeEcon.avg_cpw_eur !== null ? `${safeEcon.avg_cpw_eur.toFixed(2)} €/нос.` : "—";

  const dustCardsHtml =
    safeEcon.dust_items.length === 0
      ? `
        <div class="empty-state" style="padding: 18px 8px;">
          <p class="section-hint" style="margin:0;">
            Няма забравени активни дрехи над 180 дни — отлична ротация!
          </p>
        </div>
      `
      : `
        <div class="dust-list">
          ${safeEcon.dust_items
            .map((entry) => {
              const g = entry.garment;
              const catLabel = CATEGORY_LABELS[g.category] || g.category;
              const seasonLabel = SEASON_LABELS[g.season] || g.season;
              const hasPrice =
                g.purchase_price_eur !== null && g.purchase_price_eur !== undefined;
              const frozenLabel = hasPrice ? formatEur(entry.frozen_value_eur) : "Без цена";

              return `
                <article class="dust-card">
                  <div class="dust-card-head">
                    <div>
                      <div class="matrix-cat">${escapeHtml(catLabel)} • ${escapeHtml(g.color_primary)}</div>
                      <div class="matrix-season">${escapeHtml(seasonLabel)} · ${escapeHtml(formatWearLabel(g.wear_count))}</div>
                    </div>
                    <div class="dust-badges">
                      <span class="pill pill-surplus">${entry.days_unused} дни</span>
                      <span class="pill pill-gap">${escapeHtml(frozenLabel)}</span>
                    </div>
                  </div>
                  ${g.notes ? `<div class="garment-note">${escapeHtml(g.notes)}</div>` : ""}
                  <div class="dust-actions">
                    <button
                      type="button"
                      class="btn btn-danger"
                      data-dust-declutter="${escapeHtml(g.id)}"
                    >
                      За разчистване
                    </button>
                    <button
                      type="button"
                      class="btn btn-wear"
                      data-dust-wear="${escapeHtml(g.id)}"
                    >
                      Облякох днес
                    </button>
                  </div>
                </article>
              `;
            })
            .join("")}
        </div>
      `;

  container.innerHTML = `
    ${renderSegmentedControlHtml("economics")}

    <section class="kpi-grid economics-kpi-grid" aria-label="Икономически показатели в EUR">
      <div class="kpi-tile">
        <span class="kpi-label">Активен капитал (€)</span>
        <span class="kpi-value text-blue">${escapeHtml(formatEur(safeEcon.total_active_capital_eur))}</span>
        <span class="kpi-sub">${safeEcon.active_count} активни дрехи</span>
      </div>
      <div class="kpi-tile">
        <span class="kpi-label">Замразен капитал &gt;180 дни (€)</span>
        <span class="kpi-value text-surplus">${escapeHtml(formatEur(safeEcon.frozen_capital_eur))}</span>
        <span class="kpi-sub">${safeEcon.dust_items.length} забравени дрехи</span>
      </div>
      <div class="kpi-tile">
        <span class="kpi-label">Среден CPW (€/носене)</span>
        <span class="kpi-value text-optimal">${escapeHtml(avgCpwText)}</span>
        <span class="kpi-sub">${safeEcon.total_wears_active} общо носения</span>
      </div>
      <div class="kpi-tile">
        <span class="kpi-label">Покритие с цени</span>
        <span class="kpi-value">${safeEcon.priced_active_count} / ${safeEcon.active_count}</span>
        <span class="kpi-sub">${coveragePct}% дрехи с цена</span>
      </div>
    </section>

    <section class="card">
      <div class="section-header">
        <div>
          <h2 class="section-title text-surplus">Dust Detector — Забравени дрехи (над 180 дни)</h2>
          <p class="section-hint">Активни дрехи без носене ≥ 180 дни, подредени по престой и замразена стойност</p>
        </div>
        <span class="pill pill-surplus">${safeEcon.dust_items.length} бр.</span>
      </div>
      ${dustCardsHtml}
    </section>

    <section class="card action-stack">
      <div class="section-header" style="margin-bottom: 0;">
        <div>
          <h2 class="section-title">Най-изгодни vs. Най-неизгодни покупки</h2>
          <p class="section-hint">Топ 5 по Cost-Per-Wear (CPW) в EUR сред активните дрехи с цена</p>
        </div>
      </div>

      <div class="value-split-grid">
        <div class="value-panel">
          <h3 class="value-panel-title text-optimal">Топ 5 Най-изгодни (Best Value)</h3>
          ${renderValueRankList(safeEcon.best_value_items, {
            emptyText: "Добави цена в EUR и поне 1 носене, за да видиш най-изгодните покупки.",
            badgeClass: "pill-optimal",
          })}
        </div>

        <div class="value-panel">
          <h3 class="value-panel-title text-gap">Топ 5 Най-неизгодни (Worst Value)</h3>
          ${renderValueRankList(safeEcon.worst_value_items, {
            emptyText: "Няма активни дрехи с въведена цена в EUR.",
            badgeClass: "pill-gap",
          })}
        </div>
      </div>
    </section>
  `;

  // Wire Dust Detector 1-tap "За разчистване"
  container.querySelectorAll("[data-dust-declutter]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const garmentId = btn.getAttribute("data-dust-declutter");
      const entry = safeEcon.dust_items.find((item) => item.garment.id === garmentId);
      if (!entry) return;
      try {
        const updated = validateGarment({
          ...entry.garment,
          status: "declutter",
          updated_at: utcNowIso(),
        });
        await dbApi.putGarment(updated);
        const catLabel = CATEGORY_LABELS[updated.category] || updated.category;
        await actions.reloadData({
          toast: `${catLabel} е преместена в „За разчистване“. Капиталът е преизчислен.`,
          toastType: "success",
        });
      } catch (err) {
        actions.showToast(`Грешка при промяна на статус: ${err.message}`, "error");
      }
    });
  });

  // Wire Dust Detector 1-tap "Облякох днес" (with Undo & Smart Laundry sync)
  container.querySelectorAll("[data-dust-wear]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const garmentId = btn.getAttribute("data-dust-wear");
      const entry = safeEcon.dust_items.find((item) => item.garment.id === garmentId);
      if (!entry) return;
      const previousLastWornAt = entry.garment.last_worn_at;
      const nowIso = utcNowIso();
      try {
        const worn = logWear(entry.garment, nowIso);
        const currentLaundry = normalizeLaundryState(await dbApi.getMeta(LAUNDRY_META_KEY));
        const { nextState, previousEntry } = recordWearInLaundry(currentLaundry, worn, nowIso);
        await dbApi.putGarment(worn);
        await dbApi.setMeta(LAUNDRY_META_KEY, nextState);
        const catLabel = CATEGORY_LABELS[worn.category] || worn.category;
        await actions.reloadData({
          toast: `${catLabel}: записано носене (+1). Извадена от Dust Detector.`,
          toastType: "success",
          toastAction: {
            actionLabel: "Отмени",
            onAction: async () => {
              const latest = (await dbApi.getGarmentById(worn.id)) || worn;
              const reverted = decrementWear(latest, previousLastWornAt, utcNowIso());
              const latestLaundry = normalizeLaundryState(await dbApi.getMeta(LAUNDRY_META_KEY));
              const revertedLaundry = revertWearInLaundry(latestLaundry, worn.id, previousEntry);
              await dbApi.putGarment(reverted);
              await dbApi.setMeta(LAUNDRY_META_KEY, revertedLaundry);
              await actions.reloadData({
                toast: `Отменено носене за ${catLabel}.`,
                toastType: "info",
              });
            },
          },
        });
      } catch (err) {
        actions.showToast(`Грешка при запис на носене: ${err.message}`, "error");
      }
    });
  });
}

export function renderMatrixView(
  container,
  { analysis, economics, targetProfile, subView = "gap", dbApi, actions },
) {
  const activeSubView = subView === "economics" ? "economics" : "gap";

  if (activeSubView === "economics") {
    renderEconomicsSubView(container, { economics, dbApi, actions });
    container.querySelectorAll("[data-matrix-subview]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextSubView = btn.getAttribute("data-matrix-subview");
        if (nextSubView && nextSubView !== activeSubView) {
          actions.setMatrixSubView(nextSubView);
        }
      });
    });
    return () => {};
  }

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
    ${renderSegmentedControlHtml("gap")}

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

  container.querySelectorAll("[data-matrix-subview]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextSubView = btn.getAttribute("data-matrix-subview");
      if (nextSubView && nextSubView !== activeSubView) {
        actions.setMatrixSubView(nextSubView);
      }
    });
  });

  const reviewBtn = container.querySelector('[data-action="open-review"]');
  if (reviewBtn) {
    reviewBtn.addEventListener("click", () => {
      actions.openReviewQueue();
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
