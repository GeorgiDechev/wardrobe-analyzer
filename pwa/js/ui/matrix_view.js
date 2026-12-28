/**
 * Matrix Tab ("Матрица"):
 *   - Segmented switch: [Gap & Surplus] | [Икономика EUR] (default: Gap & Surplus)
 *   - Gap & Surplus view: KPI strip + Gap / Optimal / Surplus rows + Out-of-Profile section
 *   - Икономика EUR view: 4 KPI cards + Dust Detector (>180 days) + Top 5 Best vs Worst Value
 */

import { decrementWear, logWear } from "../economics.js";
import { formatEur } from "../engine.js";
import { calculateWardrobeHealthScore } from "../health_score.js";
import {
  LAUNDRY_META_KEY,
  normalizeLaundryState,
  recordWearInLaundry,
  revertWearInLaundry,
} from "../laundry.js";
import {
  SAVINGS_BUDGET_META_KEY,
  calculateYearFinancialSummary,
  createEmptySavingsBudgetState,
  deleteAvoidedPurchase,
  normalizeSavingsBudgetState,
  setAnnualBudget,
} from "../savings_budget.js";
import { CATEGORY_LABELS, SEASON_LABELS, formatLocalIsoDate, utcNowIso, validateGarment } from "../schema.js";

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

function healthScoreToneClass(health) {
  if (!health || health.is_empty) return "neutral";
  if (health.score >= 85) return "optimal";
  if (health.score >= 70) return "blue";
  if (health.score >= 50) return "surplus";
  return "gap";
}

function renderHealthScoreCardHtml(health) {
  const safeHealth = health || {
    score: 0,
    grade: "Празен гардероб",
    is_empty: true,
    breakdown: {
      balance: { score: 0, max: 40 },
      rotation: { score: 0, max: 35 },
      efficiency: { score: 0, max: 25 },
    },
    deductions: [],
  };
  const tone = healthScoreToneClass(safeHealth);
  const pillClass = tone === "neutral" ? "pill-neutral" : `pill-${tone}`;
  const scoreColorClass = tone === "neutral" ? "" : `text-${tone}`;
  const barWidth = Math.max(0, Math.min(100, safeHealth.score));

  const deductionsHtml =
    safeHealth.deductions && safeHealth.deductions.length > 0
      ? `
        <div class="health-deductions" aria-label="Как да вдигнеш резултата">
          ${safeHealth.deductions
            .map(
              (item) => `
                <button
                  type="button"
                  class="health-deduction-btn"
                  data-health-tab="${escapeHtml(item.target_tab)}"
                  data-health-subview="${escapeHtml(item.target_subview)}"
                >
                  <span class="health-deduction-text">${escapeHtml(item.label)}</span>
                  <span class="health-deduction-arrow" aria-hidden="true">→</span>
                </button>
              `,
            )
            .join("")}
        </div>
      `
      : safeHealth.is_empty
        ? `<p class="section-hint" style="margin: 0;">Добави дрехи или зареди Демо гардероб, за да изчислиш Health Score (0–100).</p>`
        : `<p class="section-hint text-optimal" style="margin: 0;">Няма значими наказания — отлична форма на гардероба!</p>`;

  return `
    <section class="card health-card" aria-label="Здраве на гардероба">
      <div class="health-card-head">
        <div>
          <h2 class="section-title">Здраве на гардероба</h2>
          <p class="section-hint">Wardrobe Health Score (0–100)</p>
        </div>
        <span class="pill ${escapeHtml(pillClass)}">${escapeHtml(safeHealth.grade)}</span>
      </div>

      <div class="health-score-row">
        <div class="health-score-main ${escapeHtml(scoreColorClass)}">
          ${safeHealth.score}<span class="health-score-max"> / 100</span>
        </div>
      </div>

      <div class="health-progress-track" aria-hidden="true">
        <div class="health-progress-fill tone-${escapeHtml(tone)}" style="width: ${barWidth}%"></div>
      </div>

      <div class="health-breakdown-grid">
        <div class="health-mini-tile">
          <span class="kpi-label">Баланс</span>
          <span class="health-mini-val">${safeHealth.breakdown.balance.score} / ${safeHealth.breakdown.balance.max}</span>
        </div>
        <div class="health-mini-tile">
          <span class="kpi-label">Ротация</span>
          <span class="health-mini-val">${safeHealth.breakdown.rotation.score} / ${safeHealth.breakdown.rotation.max}</span>
        </div>
        <div class="health-mini-tile">
          <span class="kpi-label">Ефективност</span>
          <span class="health-mini-val">${safeHealth.breakdown.efficiency.score} / ${safeHealth.breakdown.efficiency.max}</span>
        </div>
      </div>

      ${deductionsHtml}
    </section>
  `;
}

function renderAnnualBudgetCardHtml(summary) {
  const safeSummary = summary || {
    year: formatLocalIsoDate().slice(0, 4),
    spent_eur: 0,
    saved_eur: 0,
    avoided_count: 0,
    annual_budget_eur: null,
    remaining_budget_eur: null,
    budget_used_pct: null,
    over_budget: false,
    year_saved_events: [],
  };

  const hasBudget = safeSummary.annual_budget_eur !== null;
  const limitDisplay = hasBudget ? formatEur(safeSummary.annual_budget_eur) : "Не е зададен";
  const remainingDisplay = !hasBudget
    ? "—"
    : safeSummary.over_budget
      ? `Преразход ${formatEur(Math.abs(safeSummary.remaining_budget_eur))}`
      : `Остатък ${formatEur(safeSummary.remaining_budget_eur)}`;
  const remainingTone = !hasBudget
    ? ""
    : safeSummary.over_budget
      ? "text-gap"
      : "text-optimal";
  const usedBarPct =
    safeSummary.budget_used_pct !== null
      ? Math.max(0, Math.min(100, safeSummary.budget_used_pct))
      : safeSummary.over_budget
        ? 100
        : 0;
  const barTone = safeSummary.over_budget ? "gap" : usedBarPct >= 85 ? "surplus" : "optimal";

  const recentEvents = [...(safeSummary.year_saved_events || [])].reverse();
  const eventsListHtml =
    recentEvents.length === 0
      ? `<p class="section-hint" style="margin: 0;">Все още нямаш отбелязани отказани покупки през ${escapeHtml(safeSummary.year)} г. Използвай таб „Пазар → Anti-Impulse“.</p>`
      : `
        <div class="saved-events-list">
          ${recentEvents
            .map((ev) => {
              const catLabel = CATEGORY_LABELS[ev.category] || ev.category;
              const seasonLabel = SEASON_LABELS[ev.season] || ev.season;
              const verdictClass =
                ev.verdict === "STOP"
                  ? "pill-gap"
                  : ev.verdict === "THINK"
                    ? "pill-surplus"
                    : "pill-optimal";
              return `
                <div class="saved-event-row">
                  <div class="saved-event-info">
                    <div class="saved-event-title">
                      ${escapeHtml(catLabel)} • ${escapeHtml(ev.color_primary)}
                      <span class="pill ${escapeHtml(verdictClass)}" style="margin-left: 4px;">${escapeHtml(ev.verdict)}</span>
                    </div>
                    <div class="saved-event-meta">
                      ${escapeHtml(seasonLabel)} · ${escapeHtml(ev.timestamp.slice(0, 10))} · <strong class="text-optimal">${ev.price_eur.toFixed(2)} €</strong>
                    </div>
                  </div>
                  <button
                    type="button"
                    class="btn btn-danger saved-event-del-btn"
                    data-delete-saved-event="${escapeHtml(ev.id)}"
                  >
                    Изтрий
                  </button>
                </div>
              `;
            })
            .join("")}
        </div>
      `;

  return `
    <section class="card action-stack" aria-label="Годишен бюджет и спестени EUR">
      <div class="section-header" style="margin-bottom: 0;">
        <div>
          <h2 class="section-title">Годишен бюджет и Спестени EUR (${escapeHtml(safeSummary.year)})</h2>
          <p class="section-hint">Изхарчено по дата на покупка и спестени суми от Anti-Impulse</p>
        </div>
        <button id="toggle-annual-budget-editor" type="button" class="btn budget-edit-btn">
          ${hasBudget ? "Редактирай" : "Задай лимит"}
        </button>
      </div>

      <div id="annual-budget-editor" class="budget-editor-box hidden">
        <label class="form-field">
          <span class="form-label">Годишен лимит за гардероб (EUR)</span>
          <input
            id="annual-budget-input"
            type="number"
            inputmode="decimal"
            min="0"
            step="10"
            class="text-input"
            placeholder="напр. 600"
            value="${hasBudget ? escapeHtml(String(safeSummary.annual_budget_eur)) : ""}"
          >
        </label>
        <div class="dust-actions">
          <button id="save-annual-budget-btn" type="button" class="btn btn-primary">Запази</button>
          <button id="clear-annual-budget-btn" type="button" class="btn">Изчисти лимита</button>
        </div>
      </div>

      <div class="budget-stats-grid">
        <div class="meta-cell">
          <div class="meta-key">Изхарчено (${escapeHtml(safeSummary.year)})</div>
          <div class="meta-val text-blue">${escapeHtml(formatEur(safeSummary.spent_eur))}</div>
        </div>
        <div class="meta-cell">
          <div class="meta-key">Годишен лимит</div>
          <div class="meta-val">${escapeHtml(limitDisplay)}</div>
        </div>
        <div class="meta-cell budget-cell-wide">
          <div class="meta-key">Баланс по лимита</div>
          <div class="meta-val ${escapeHtml(remainingTone)}">
            ${escapeHtml(remainingDisplay)}
            ${safeSummary.budget_used_pct !== null ? ` (${safeSummary.budget_used_pct.toFixed(1)}%)` : ""}
          </div>
          ${
            hasBudget
              ? `
                <div class="progress-track" style="margin-top: 6px;" aria-hidden="true">
                  <div class="progress-fill ${escapeHtml(barTone)}" style="width: ${usedBarPct}%"></div>
                </div>
              `
              : ""
          }
        </div>
      </div>

      <div class="saved-accent-box">
        <span class="saved-accent-label">Спестени от Anti-Impulse</span>
        <span class="saved-accent-value">${safeSummary.saved_eur.toFixed(2)} €</span>
        <span class="saved-accent-sub">(${safeSummary.avoided_count} отказани покупки през ${escapeHtml(safeSummary.year)} г.)</span>
      </div>

      <details class="collapsible-section">
        <summary class="collapsible-summary">
          Последни избегнати покупки (${recentEvents.length})
        </summary>
        <div class="collapsible-body">
          ${eventsListHtml}
        </div>
      </details>
    </section>
  `;
}

function renderEconomicsSubView(
  container,
  { economics, yearSummary, savingsBudget, garments, dbApi, actions },
) {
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

  const resolvedSavings = normalizeSavingsBudgetState(
    savingsBudget || createEmptySavingsBudgetState(),
  );
  const resolvedYearSummary =
    yearSummary || calculateYearFinancialSummary(garments || [], resolvedSavings);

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

    ${renderAnnualBudgetCardHtml(resolvedYearSummary)}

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

  // Wire Annual Budget editor toggle, save, clear, and avoided purchase delete
  const toggleBudgetBtn = container.querySelector("#toggle-annual-budget-editor");
  const budgetEditorEl = container.querySelector("#annual-budget-editor");
  if (toggleBudgetBtn && budgetEditorEl) {
    toggleBudgetBtn.addEventListener("click", () => {
      budgetEditorEl.classList.toggle("hidden");
      if (!budgetEditorEl.classList.contains("hidden")) {
        const input = container.querySelector("#annual-budget-input");
        if (input) input.focus();
      }
    });
  }

  const saveBudgetBtn = container.querySelector("#save-annual-budget-btn");
  if (saveBudgetBtn) {
    saveBudgetBtn.addEventListener("click", async () => {
      const input = container.querySelector("#annual-budget-input");
      const rawVal = input ? input.value.trim().replace(",", ".") : "";
      if (!rawVal) {
        actions.showToast("Въведи валиден годишен лимит в EUR или натисни „Изчисти лимита“.", "error");
        return;
      }
      const parsed = Number(rawVal);
      if (!Number.isFinite(parsed) || parsed < 0) {
        actions.showToast("Годишният лимит трябва да е неотрицателно число в EUR.", "error");
        return;
      }
      try {
        const latestState = normalizeSavingsBudgetState(
          await dbApi.getMeta(SAVINGS_BUDGET_META_KEY),
        );
        const nextState = setAnnualBudget(latestState, parsed);
        await dbApi.setMeta(SAVINGS_BUDGET_META_KEY, nextState);
        await actions.reloadData({
          toast: `Годишният лимит е обновен на ${formatEur(nextState.annual_budget_eur)}.`,
          toastType: "success",
        });
      } catch (err) {
        actions.showToast(`Грешка при запис на годишния лимит: ${err.message}`, "error");
      }
    });
  }

  const clearBudgetBtn = container.querySelector("#clear-annual-budget-btn");
  if (clearBudgetBtn) {
    clearBudgetBtn.addEventListener("click", async () => {
      try {
        const latestState = normalizeSavingsBudgetState(
          await dbApi.getMeta(SAVINGS_BUDGET_META_KEY),
        );
        const nextState = setAnnualBudget(latestState, null);
        await dbApi.setMeta(SAVINGS_BUDGET_META_KEY, nextState);
        await actions.reloadData({
          toast: "Годишният лимит е премахнат.",
          toastType: "info",
        });
      } catch (err) {
        actions.showToast(`Грешка при изчистване на лимита: ${err.message}`, "error");
      }
    });
  }

  container.querySelectorAll("[data-delete-saved-event]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const eventId = btn.getAttribute("data-delete-saved-event");
      if (!eventId) return;
      try {
        const latestState = normalizeSavingsBudgetState(
          await dbApi.getMeta(SAVINGS_BUDGET_META_KEY),
        );
        const nextState = deleteAvoidedPurchase(latestState, eventId);
        await dbApi.setMeta(SAVINGS_BUDGET_META_KEY, nextState);
        await actions.reloadData({
          toast: "Записът за избегната покупка е изтрит.",
          toastType: "info",
        });
      } catch (err) {
        actions.showToast(`Грешка при изтриване: ${err.message}`, "error");
      }
    });
  });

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
  {
    analysis,
    economics,
    healthScore = null,
    yearSummary = null,
    savingsBudget = null,
    garments = [],
    targetProfile,
    demoModeActive = false,
    subView = "gap",
    dbApi,
    actions,
  },
) {
  const activeSubView = subView === "economics" ? "economics" : "gap";

  if (activeSubView === "economics") {
    renderEconomicsSubView(container, {
      economics,
      yearSummary,
      savingsBudget,
      garments,
      dbApi,
      actions,
    });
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
  const resolvedHealth =
    healthScore || calculateWardrobeHealthScore(garments, targetProfile, economics, utcNowIso());

  const onboardingHtml =
    kpi.total_items === 0 && !demoModeActive
      ? `
        <section class="card onboarding-card action-stack" aria-label="Бърз старт">
          <div>
            <h2 class="section-title">Добре дошъл в Гардероб Мастер</h2>
            <p class="section-hint">
              Гардеробът ти все още е празен. Можеш да тестваш веднага всички функции с 16 примерни дрехи
              (100% офлайн) или да импортираш реалния си каталог от таб „Данни“.
            </p>
          </div>
          <div class="onboarding-actions">
            <button type="button" class="btn btn-primary btn-full" data-action="load-demo">
              Зареди Демо гардероб (16 дрехи)
            </button>
            <button type="button" class="btn btn-blue btn-full" data-action="go-import-data">
              Към Импорт (Данни)
            </button>
          </div>
        </section>
      `
      : "";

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

    ${onboardingHtml}
    ${renderHealthScoreCardHtml(resolvedHealth)}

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

  const loadDemoBtn = container.querySelector('[data-action="load-demo"]');
  if (loadDemoBtn && typeof actions.startDemoMode === "function") {
    loadDemoBtn.addEventListener("click", () => {
      actions.startDemoMode();
    });
  }

  const goImportBtn = container.querySelector('[data-action="go-import-data"]');
  if (goImportBtn) {
    goImportBtn.addEventListener("click", () => {
      actions.switchTab("data");
    });
  }

  container.querySelectorAll("[data-health-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetTab = btn.getAttribute("data-health-tab");
      const targetSubView = btn.getAttribute("data-health-subview");
      if (targetTab && typeof actions.navigateToTarget === "function") {
        actions.navigateToTarget(targetTab, targetSubView);
      } else if (targetTab) {
        actions.switchTab(targetTab);
      }
    });
  });

  return () => {};
}
