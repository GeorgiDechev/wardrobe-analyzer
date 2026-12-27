/**
 * In-App Target Profile Editor UI section (mounted inside "Данни" tab).
 *
 * Allows editing all 12 capsule rows (min_qty, max_qty, est_unit_price_eur)
 * directly on the phone with >= 44px tap targets, live EUR min-budget total,
 * fail-closed validation via `target_editor.js`, and reset to 12 starter rows.
 */

import { formatEur } from "../engine.js";
import { CATEGORY_LABELS, SEASON_LABELS } from "../schema.js";
import {
  calculateTargetProfileMinBudgetEur,
  resetTargetProfileToDefault,
  updateTargetProfileRow,
} from "../target_editor.js";

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function parseStrictInt(rawStr, label) {
  const trimmed = String(rawStr ?? "").trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${label} трябва да е цяло неотрицателно число.`);
  }
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num < 0) {
    throw new Error(`${label} трябва да е цяло число ≥ 0.`);
  }
  return num;
}

function parseStrictEur(rawStr, label) {
  const trimmed = String(rawStr ?? "").trim().replace(",", ".");
  if (!trimmed) {
    throw new Error(`${label} не може да е празна.`);
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`${label} трябва да е валидна сума ≥ 0 EUR.`);
  }
  return num;
}

/**
 * Render and wire the In-App Target Profile Editor inside `mountEl`.
 */
export function renderTargetEditorSection(mountEl, { targetProfile, dbApi, actions }) {
  if (!mountEl || !targetProfile || !Array.isArray(targetProfile.targets)) {
    return;
  }

  let draftRows = targetProfile.targets.map((row) => ({
    category: row.category,
    season: row.season,
    min_qty: String(row.min_qty),
    max_qty: String(row.max_qty),
    est_unit_price_eur: Number(row.est_unit_price_eur).toFixed(2),
  }));

  let errorText = "";
  let confirmReset = false;

  const buildValidatedDraftProfile = () => {
    let working = targetProfile;
    for (let i = 0; i < draftRows.length; i += 1) {
      const row = draftRows[i];
      const catLabel = CATEGORY_LABELS[row.category] || row.category;
      const seasonLabel = SEASON_LABELS[row.season] || row.season;
      const rowPrefix = `${catLabel} (${seasonLabel})`;

      const minQty = parseStrictInt(row.min_qty, `${rowPrefix}: Мин`);
      const maxQty = parseStrictInt(row.max_qty, `${rowPrefix}: Макс`);
      const unitPrice = parseStrictEur(row.est_unit_price_eur, `${rowPrefix}: Ед. цена (€)`);

      if (minQty > maxQty) {
        throw new Error(`${rowPrefix}: Мин (${minQty}) не може да е по-голямо от Макс (${maxQty}).`);
      }

      working = updateTargetProfileRow(working, i, {
        min_qty: minQty,
        max_qty: maxQty,
        est_unit_price_eur: unitPrice,
      });
    }
    return working;
  };

  const computeLiveMinBudgetText = () => {
    try {
      const validated = buildValidatedDraftProfile();
      return {
        ok: true,
        text: formatEur(calculateTargetProfileMinBudgetEur(validated)),
        validationError: "",
      };
    } catch (err) {
      return {
        ok: false,
        text: "—",
        validationError: err.message,
      };
    }
  };

  const refreshLiveSummary = () => {
    const budgetEl = mountEl.querySelector("#te-min-budget-val");
    const errEl = mountEl.querySelector("#te-error-banner");
    const saveBtn = mountEl.querySelector("#te-save-btn");

    const live = computeLiveMinBudgetText();
    if (budgetEl) {
      budgetEl.textContent = live.text;
    }
    const displayErr = errorText || live.validationError;
    if (errEl) {
      if (displayErr) {
        errEl.textContent = displayErr;
        errEl.classList.remove("hidden");
      } else {
        errEl.textContent = "";
        errEl.classList.add("hidden");
      }
    }
    if (saveBtn) {
      saveBtn.disabled = !live.ok;
    }
  };

  const paint = () => {
    const live = computeLiveMinBudgetText();
    const displayErr = errorText || live.validationError;

    mountEl.innerHTML = `
      <section class="card action-stack">
        <div class="section-header" style="margin-bottom: 0;">
          <div>
            <h2 class="section-title">Таргет профил (EUR) — Редакция на телефона</h2>
            <p class="section-hint">
              Редактирай Мин, Макс и Ед. цена (€) за 12-те категории. Запазва се локално и влиза в Master Backup.
            </p>
          </div>
          <span class="pill pill-blue">${draftRows.length} реда</span>
        </div>

        <div class="target-budget-summary">
          <span class="kpi-label">Общ минимален базов бюджет (EUR)</span>
          <span id="te-min-budget-val" class="target-budget-val text-blue">${escapeHtml(live.text)}</span>
        </div>

        <div id="te-error-banner" class="status-banner err ${displayErr ? "" : "hidden"}" role="alert">
          ${escapeHtml(displayErr)}
        </div>

        <div class="target-editor-list">
          ${draftRows
            .map((row, idx) => {
              const catLabel = CATEGORY_LABELS[row.category] || row.category;
              const seasonLabel = SEASON_LABELS[row.season] || row.season;
              return `
                <article class="target-editor-row" data-te-row="${idx}">
                  <div class="target-editor-row-head">
                    <span class="matrix-cat">${escapeHtml(catLabel)}</span>
                    <span class="pill pill-neutral">${escapeHtml(seasonLabel)}</span>
                  </div>
                  <div class="target-editor-inputs">
                    <label class="target-input-field">
                      <span class="form-label">Мин</span>
                      <input
                        type="number"
                        inputmode="numeric"
                        min="0"
                        step="1"
                        class="text-input target-num-input"
                        data-te-field="min_qty"
                        data-te-idx="${idx}"
                        value="${escapeHtml(row.min_qty)}"
                        aria-label="${escapeHtml(catLabel)} (${escapeHtml(seasonLabel)}) Мин"
                      >
                    </label>
                    <label class="target-input-field">
                      <span class="form-label">Макс</span>
                      <input
                        type="number"
                        inputmode="numeric"
                        min="0"
                        step="1"
                        class="text-input target-num-input"
                        data-te-field="max_qty"
                        data-te-idx="${idx}"
                        value="${escapeHtml(row.max_qty)}"
                        aria-label="${escapeHtml(catLabel)} (${escapeHtml(seasonLabel)}) Макс"
                      >
                    </label>
                    <label class="target-input-field">
                      <span class="form-label">Ед. цена (€)</span>
                      <input
                        type="number"
                        inputmode="decimal"
                        min="0"
                        step="0.50"
                        class="text-input target-num-input"
                        data-te-field="est_unit_price_eur"
                        data-te-idx="${idx}"
                        value="${escapeHtml(row.est_unit_price_eur)}"
                        aria-label="${escapeHtml(catLabel)} (${escapeHtml(seasonLabel)}) Ед. цена EUR"
                      >
                    </label>
                  </div>
                </article>
              `;
            })
            .join("")}
        </div>

        <div class="target-editor-actions">
          <button
            id="te-save-btn"
            type="button"
            class="btn btn-primary btn-full"
            ${live.ok ? "" : "disabled"}
          >
            Запази профила
          </button>

          ${
            confirmReset
              ? `
                <div class="status-banner err action-stack">
                  <span>Потвърди възстановяване на стартовите 12 EUR реда? Текущите ти промени в профила ще бъдат заменени.</span>
                  <div class="dust-actions">
                    <button id="te-reset-cancel-btn" type="button" class="btn">Отказ</button>
                    <button id="te-reset-confirm-btn" type="button" class="btn btn-danger">Да, възстанови</button>
                  </div>
                </div>
              `
              : `
                <button id="te-reset-btn" type="button" class="btn btn-full">
                  Възстанови стартовите 12 реда
                </button>
              `
          }
        </div>
      </section>
    `;

    mountEl.querySelectorAll("[data-te-field]").forEach((input) => {
      input.addEventListener("input", (event) => {
        const idx = Number(input.getAttribute("data-te-idx"));
        const field = input.getAttribute("data-te-field");
        if (Number.isInteger(idx) && draftRows[idx] && field) {
          draftRows[idx][field] = event.target.value;
          errorText = "";
          refreshLiveSummary();
        }
      });
    });

    const saveBtn = mountEl.querySelector("#te-save-btn");
    if (saveBtn) {
      saveBtn.addEventListener("click", async () => {
        try {
          const validatedProfile = buildValidatedDraftProfile();
          await dbApi.setTargetProfile(validatedProfile);
          await actions.reloadData({
            toast: `Таргет профилът е запазен (мин. бюджет ${formatEur(calculateTargetProfileMinBudgetEur(validatedProfile))}).`,
            toastType: "success",
          });
        } catch (err) {
          errorText = err.message;
          actions.showToast(`Невалиден таргет профил: ${err.message}`, "error");
          refreshLiveSummary();
        }
      });
    }

    const resetBtn = mountEl.querySelector("#te-reset-btn");
    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        confirmReset = true;
        paint();
      });
    }

    const cancelResetBtn = mountEl.querySelector("#te-reset-cancel-btn");
    if (cancelResetBtn) {
      cancelResetBtn.addEventListener("click", () => {
        confirmReset = false;
        paint();
      });
    }

    const confirmResetBtn = mountEl.querySelector("#te-reset-confirm-btn");
    if (confirmResetBtn) {
      confirmResetBtn.addEventListener("click", async () => {
        try {
          const starter = resetTargetProfileToDefault();
          await dbApi.setTargetProfile(starter);
          await actions.reloadData({
            toast: "Възстановени са стартовите 12 EUR реда на таргет профила.",
            toastType: "success",
          });
        } catch (err) {
          errorText = err.message;
          confirmReset = false;
          actions.showToast(`Грешка при възстановяване: ${err.message}`, "error");
          paint();
        }
      });
    }
  };

  paint();
}
