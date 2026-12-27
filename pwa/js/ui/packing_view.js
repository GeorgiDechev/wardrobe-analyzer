/**
 * Carry-On Packing Generator Sub-View (inside "Гардероб" tab):
 *   - Day presets (3 / 5 / 7) + slider/numeric input (1–14)
 *   - 3 climate chips (cold / mild / warm), 3 trip type chips (city / business / active)
 *   - Rain/wind layer toggle
 *   - Generates minimal color-cohesive carry-on capsule with WebP thumbnails
 *   - Interactive "Опаковано" checklist + "За пътя" badge
 *   - Persists active checklist in IndexedDB `meta` under key `"active_packing_list"`
 */

import { LAUNDRY_META_KEY, normalizeLaundryState } from "../laundry.js";
import {
  CLIMATE_LABELS,
  TRIP_TYPE_LABELS,
  VALID_CLIMATES,
  VALID_TRIP_TYPES,
  generateCarryOnCapsule,
} from "../packing.js";
import { CATEGORY_LABELS, SEASON_LABELS, STATUS_LABELS, utcNowIso } from "../schema.js";

export const PACKING_META_KEY = "active_packing_list";

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const PLACEHOLDER_SVG = `
  <svg viewBox="0 0 48 48" width="32" height="32" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M24 12a4 4 0 0 0-4 4c0 1.8 1.2 3 3 3.6l1 .4v3"/>
    <path d="M24 23 9 32.5a2 2 0 0 0 1 3.7h28a2 2 0 0 0 1-3.7L24 23Z"/>
  </svg>
`;

const DAY_PRESETS = Object.freeze([3, 5, 7]);

function normalizeSavedState(saved) {
  if (!saved || typeof saved !== "object") {
    return null;
  }
  const opts = saved.options && typeof saved.options === "object" ? saved.options : {};
  const days =
    Number.isInteger(opts.days) && opts.days >= 1 && opts.days <= 14 ? opts.days : 5;
  const climate = VALID_CLIMATES.includes(opts.climate) ? opts.climate : "mild";
  const tripType = VALID_TRIP_TYPES.includes(opts.trip_type) ? opts.trip_type : "city";
  const includeRainLayer = Boolean(opts.include_rain_layer);
  const includeLaundry = Boolean(opts.include_laundry);

  const items = Array.isArray(saved.items)
    ? saved.items.filter((entry) => entry && typeof entry.garment_id === "string")
    : [];
  const checkedIds = Array.isArray(saved.checked_ids)
    ? saved.checked_ids.filter((id) => typeof id === "string")
    : [];

  return {
    options: {
      days,
      climate,
      trip_type: tripType,
      include_rain_layer: includeRainLayer,
      include_laundry: includeLaundry,
    },
    items,
    checked_ids: checkedIds,
    cohesion_score_pct:
      typeof saved.cohesion_score_pct === "number" && Number.isFinite(saved.cohesion_score_pct)
        ? saved.cohesion_score_pct
        : null,
    missing_slots: Array.isArray(saved.missing_slots) ? saved.missing_slots : [],
    excluded_unavailable: Array.isArray(saved.excluded_unavailable)
      ? saved.excluded_unavailable
      : [],
    excluded_laundry: Array.isArray(saved.excluded_laundry) ? saved.excluded_laundry : [],
    generated_at: typeof saved.generated_at === "string" ? saved.generated_at : null,
  };
}

export function renderPackingView(
  container,
  { headerHtml = "", garments, meta, laundryState = null, dbApi, actions },
) {
  const activeObjectUrls = new Set();
  let disposed = false;

  const revokeAllUrls = () => {
    for (const url of activeObjectUrls) {
      URL.revokeObjectURL(url);
    }
    activeObjectUrls.clear();
  };

  const cleanup = () => {
    disposed = true;
    revokeAllUrls();
  };

  const normLaundry = normalizeLaundryState(
    laundryState || (meta ? meta[LAUNDRY_META_KEY] : null),
  );
  const garmentById = new Map(garments.map((g) => [g.id, g]));
  const initialSaved = normalizeSavedState(meta ? meta[PACKING_META_KEY] : null);

  const options = initialSaved
    ? { ...initialSaved.options }
    : {
        days: 5,
        climate: "mild",
        trip_type: "city",
        include_rain_layer: false,
        include_laundry: false,
      };

  let activePlan = initialSaved;
  const checkedSet = new Set(initialSaved ? initialSaved.checked_ids : []);

  const persistPlan = async (planObj) => {
    const payload = {
      options: { ...planObj.options },
      items: planObj.items.map((entry) => ({
        garment_id: entry.garment_id,
        slot_label: entry.slot_label,
        transit_wear: Boolean(entry.transit_wear),
      })),
      checked_ids: Array.from(checkedSet),
      cohesion_score_pct: planObj.cohesion_score_pct,
      missing_slots: planObj.missing_slots,
      excluded_unavailable: planObj.excluded_unavailable.map((entry) => ({
        slot_label: entry.slot_label,
        garment_id: entry.garment_id,
        category: entry.category,
        color_primary: entry.color_primary,
        status: entry.status,
      })),
      excluded_laundry: (planObj.excluded_laundry || []).map((entry) => ({
        slot_label: entry.slot_label,
        garment_id: entry.garment_id,
        category: entry.category,
        color_primary: entry.color_primary,
      })),
      generated_at: planObj.generated_at,
    };

    try {
      await dbApi.setMeta(PACKING_META_KEY, payload);
      if (actions && typeof actions.syncDataInBackground === "function") {
        await actions.syncDataInBackground();
      }
    } catch (err) {
      actions.showToast(`Грешка при запазване на списъка за раница: ${err.message}`, "error");
    }
  };

  const hydrateThumbs = (scopeEl) => {
    const thumbNodes = Array.from(scopeEl.querySelectorAll("[data-pack-thumb]"));
    for (const thumbEl of thumbNodes) {
      const relPath = thumbEl.getAttribute("data-pack-thumb");
      if (!relPath) continue;
      dbApi
        .getMediaBlob(relPath)
        .then((blob) => {
          if (disposed || !blob || !thumbEl.isConnected) {
            return;
          }
          const imgUrl = URL.createObjectURL(blob);
          activeObjectUrls.add(imgUrl);
          const img = document.createElement("img");
          img.src = imgUrl;
          img.alt = "Снимка на дреха за раница";
          img.loading = "lazy";
          thumbEl.innerHTML = "";
          thumbEl.appendChild(img);
        })
        .catch((err) => {
          console.error(`Failed to load Packing thumbnail for ${relPath}:`, err);
        });
    }
  };

  const renderPlanResultHtml = () => {
    if (!activePlan) {
      return `
        <section class="card empty-state">
          <h3 class="section-title">Готов за пътуване?</h3>
          <p class="section-hint">
            Избери дни, климат и тип пътуване и натисни „Генерирай капсула за раница“.
            Чеклистът се пази офлайн в IndexedDB.
          </p>
        </section>
      `;
    }

    const hydratedItems = activePlan.items.map((entry) => ({
      ...entry,
      garment: garmentById.get(entry.garment_id) || null,
    }));

    const totalItems = hydratedItems.length;
    const packedCount = hydratedItems.filter((item) => checkedSet.has(item.garment_id)).length;
    const cohesionText =
      activePlan.cohesion_score_pct !== null ? `${activePlan.cohesion_score_pct}%` : "—";

    const missingHtml =
      activePlan.missing_slots && activePlan.missing_slots.length > 0
        ? `
          <section class="card packing-warning-card">
            <div class="section-header" style="margin-bottom: 6px;">
              <h3 class="section-title text-gap">Липсващи дрехи за капсулата</h3>
              <span class="pill pill-gap">${activePlan.missing_slots.length} слота</span>
            </div>
            <ul class="verdict-reasons">
              ${activePlan.missing_slots
                .map(
                  (slot) =>
                    `<li><strong>${escapeHtml(slot.slot_label)}</strong>: нужни ${slot.needed} бр., намерени ${slot.found} бр.</li>`,
                )
                .join("")}
            </ul>
          </section>
        `
        : "";

    const unavailableHtml =
      activePlan.excluded_unavailable && activePlan.excluded_unavailable.length > 0
        ? `
          <section class="card out-of-profile-card">
            <div class="section-header" style="margin-bottom: 6px;">
              <h3 class="section-title text-surplus">Изключени (ремонт / разчистване)</h3>
              <span class="pill pill-surplus">${activePlan.excluded_unavailable.length} бр.</span>
            </div>
            <ul class="verdict-reasons">
              ${activePlan.excluded_unavailable
                .map((entry) => {
                  const g = garmentById.get(entry.garment_id);
                  const catKey = g ? g.category : entry.category;
                  const colorVal = g ? g.color_primary : entry.color_primary;
                  const statusKey = g ? g.status : entry.status;
                  const catLabel = CATEGORY_LABELS[catKey] || catKey || "Дреха";
                  const statusLabel = STATUS_LABELS[statusKey] || statusKey || "";
                  return `<li><strong>${escapeHtml(entry.slot_label)}</strong>: ${escapeHtml(catLabel)} (${escapeHtml(colorVal || "")}) — <em>${escapeHtml(statusLabel)}</em></li>`;
                })
                .join("")}
            </ul>
          </section>
        `
        : "";

    const excludedLaundryHtml =
      activePlan.excluded_laundry && activePlan.excluded_laundry.length > 0
        ? `
          <section class="card packing-laundry-card action-stack">
            <div class="section-header" style="margin-bottom: 0;">
              <div>
                <h3 class="section-title text-surplus">В коша за пране — пусни пералня преди пътуването!</h3>
                <p class="section-hint">Тези подходящи дрехи са изключени, защото са в коша за пране</p>
              </div>
              <span class="pill pill-laundry">${activePlan.excluded_laundry.length} бр.</span>
            </div>
            <ul class="verdict-reasons">
              ${activePlan.excluded_laundry
                .map((entry) => {
                  const g = garmentById.get(entry.garment_id);
                  const catKey = g ? g.category : entry.category;
                  const colorVal = g ? g.color_primary : entry.color_primary;
                  const catLabel = CATEGORY_LABELS[catKey] || catKey || "Дреха";
                  return `<li><strong>${escapeHtml(entry.slot_label)}</strong>: ${escapeHtml(catLabel)} (${escapeHtml(colorVal || "")})</li>`;
                })
                .join("")}
            </ul>
            <button type="button" class="btn btn-full" data-pack-include-laundry-now>
              Включи дрехи от коша (ще ги изпера преди пътуването)
            </button>
          </section>
        `
        : "";

    const checklistHtml =
      totalItems === 0
        ? `
          <section class="card empty-state">
            <h3 class="section-title">Няма активни дрехи за тази конфигурация</h3>
            <p class="section-hint">Добави активни дрехи в гардероба или смени параметрите на пътуването.</p>
          </section>
        `
        : `
          <section class="card action-stack">
            <div class="section-header" style="margin-bottom: 0;">
              <div>
                <h3 class="section-title">Чеклист за раницата (${packedCount} / ${totalItems})</h3>
                <p class="section-hint">
                  ${activePlan.options.days} дни • ${escapeHtml(CLIMATE_LABELS[activePlan.options.climate] || activePlan.options.climate)} • ${escapeHtml(TRIP_TYPE_LABELS[activePlan.options.trip_type] || activePlan.options.trip_type)}
                </p>
              </div>
              <button type="button" class="btn" data-pack-clear-checks ${packedCount === 0 ? "disabled" : ""}>
                Изчисти отметките
              </button>
            </div>

            <div class="packing-list" role="list">
              ${hydratedItems
                .map((entry) => {
                  const isChecked = checkedSet.has(entry.garment_id);
                  const g = entry.garment;
                  const catLabel = g
                    ? CATEGORY_LABELS[g.category] || g.category
                    : "Премахната дреха";
                  const seasonLabel = g ? SEASON_LABELS[g.season] || g.season : "";
                  const colorText = g ? g.color_primary : entry.garment_id;
                  const transitBadge = entry.transit_wear
                    ? `<span class="pill pill-transit">За пътя</span>`
                    : "";

                  return `
                    <label class="packing-row ${isChecked ? "packed" : ""}" role="listitem">
                      <input
                        type="checkbox"
                        class="packing-checkbox"
                        data-pack-toggle="${escapeHtml(entry.garment_id)}"
                        ${isChecked ? "checked" : ""}
                      >
                      <div class="packing-thumb" data-pack-thumb="${escapeHtml(g && g.image_rel_path ? g.image_rel_path : "")}">
                        ${PLACEHOLDER_SVG}
                      </div>
                      <div class="packing-info">
                        <div class="packing-title-row">
                          <span class="packing-slot">${escapeHtml(entry.slot_label)}</span>
                          ${transitBadge}
                        </div>
                        <div class="garment-meta">
                          <strong>${escapeHtml(catLabel)}</strong> • ${escapeHtml(colorText)}
                          ${seasonLabel ? ` • ${escapeHtml(seasonLabel)}` : ""}
                        </div>
                        <div class="packing-status-text">
                          ${isChecked ? "✓ Опаковано" : "За опаковане"}
                        </div>
                      </div>
                    </label>
                  `;
                })
                .join("")}
            </div>
          </section>
        `;

    return `
      <section class="kpi-grid" aria-label="Показатели на капсулата за раница">
        <div class="kpi-tile">
          <span class="kpi-label">Общо дрехи</span>
          <span class="kpi-value text-blue">${totalItems}</span>
          <span class="kpi-sub">минимална капсула</span>
        </div>
        <div class="kpi-tile">
          <span class="kpi-label">Цветова кохезия</span>
          <span class="kpi-value text-optimal">${escapeHtml(cohesionText)}</span>
          <span class="kpi-sub">съвместимост в раницата</span>
        </div>
        <div class="kpi-tile">
          <span class="kpi-label">Опаковани</span>
          <span class="kpi-value">${packedCount} / ${totalItems}</span>
          <span class="kpi-sub">запазено офлайн</span>
        </div>
      </section>

      ${missingHtml}
      ${excludedLaundryHtml}
      ${unavailableHtml}
      ${checklistHtml}
    `;
  };

  const refreshResultOnly = () => {
    const resultRoot = container.querySelector("#packing-result-root");
    if (!resultRoot) return;
    revokeAllUrls();
    resultRoot.innerHTML = renderPlanResultHtml();
    wireChecklistEvents(resultRoot);
    hydrateThumbs(resultRoot);
  };

  const paint = () => {
    revokeAllUrls();

    container.innerHTML = `
      ${headerHtml}

      <section class="card action-stack">
        <div class="section-header" style="margin-bottom: 0;">
          <div>
            <h2 class="section-title">Генератор за ръчна раница (Carry-On)</h2>
            <p class="section-hint">Минимална цветова капсула само от активните ти дрехи</p>
          </div>
        </div>

        <div class="action-stack" style="gap: 8px;">
          <div class="chip-group-label">Продължителност: <strong id="pack-days-label">${options.days} ${options.days === 1 ? "ден" : "дни"}</strong></div>
          <div class="preset-row">
            ${DAY_PRESETS.map(
              (d) => `
                <button
                  type="button"
                  class="chip tap-chip ${options.days === d ? "active" : ""}"
                  data-pack-days-preset="${d}"
                >
                  ${d} дни
                </button>
              `,
            ).join("")}
          </div>
          <div class="days-slider-row">
            <input
              id="pack-days-slider"
              type="range"
              min="1"
              max="14"
              step="1"
              value="${options.days}"
              class="days-slider"
              aria-label="Брой дни (слайдер 1 до 14)"
            >
            <input
              id="pack-days-number"
              type="number"
              inputmode="numeric"
              min="1"
              max="14"
              step="1"
              value="${options.days}"
              class="text-input days-number-input"
              aria-label="Брой дни (1 до 14)"
            >
          </div>
        </div>

        <div>
          <div class="chip-group-label">Климат</div>
          <div class="tap-grid tap-grid-3">
            ${VALID_CLIMATES.map(
              (climate) => `
                <button
                  type="button"
                  class="tap-option ${options.climate === climate ? "selected" : ""}"
                  data-pack-climate="${escapeHtml(climate)}"
                >
                  ${escapeHtml(CLIMATE_LABELS[climate])}
                </button>
              `,
            ).join("")}
          </div>
        </div>

        <div>
          <div class="chip-group-label">Тип пътуване</div>
          <div class="tap-grid tap-grid-3">
            ${VALID_TRIP_TYPES.map(
              (tripType) => `
                <button
                  type="button"
                  class="tap-option ${options.trip_type === tripType ? "selected" : ""}"
                  data-pack-trip="${escapeHtml(tripType)}"
                >
                  ${escapeHtml(TRIP_TYPE_LABELS[tripType])}
                </button>
              `,
            ).join("")}
          </div>
        </div>

        <label class="toggle-row">
          <span>
            <strong>Слой за дъжд / вятър</strong>
            <span class="section-hint" style="display:block; margin: 2px 0 0;">
              Добавя преходно яке и при топло време
            </span>
          </span>
          <input
            id="pack-rain-toggle"
            type="checkbox"
            class="toggle-checkbox"
            ${options.include_rain_layer ? "checked" : ""}
          >
        </label>

        <label class="toggle-row">
          <span>
            <strong>Включи дрехи от коша</strong>
            <span class="section-hint" style="display:block; margin: 2px 0 0;">
              Ще ги изпера преди пътуването
            </span>
          </span>
          <input
            id="pack-include-laundry-toggle"
            type="checkbox"
            class="toggle-checkbox"
            ${options.include_laundry ? "checked" : ""}
          >
        </label>

        <button type="button" id="pack-generate-btn" class="btn btn-primary btn-full">
          Генерирай капсула за раница
        </button>
      </section>

      <div id="packing-result-root" class="action-stack">
        ${renderPlanResultHtml()}
      </div>
    `;

    wireControls();
    const resultRoot = container.querySelector("#packing-result-root");
    if (resultRoot) {
      wireChecklistEvents(resultRoot);
      hydrateThumbs(resultRoot);
    }
  };

  const updateDaysUi = (nextDays) => {
    const clamped = Math.max(1, Math.min(14, Math.round(nextDays)));
    options.days = clamped;
    const labelEl = container.querySelector("#pack-days-label");
    if (labelEl) {
      labelEl.textContent = `${clamped} ${clamped === 1 ? "ден" : "дни"}`;
    }
    const sliderEl = container.querySelector("#pack-days-slider");
    if (sliderEl && Number(sliderEl.value) !== clamped) {
      sliderEl.value = String(clamped);
    }
    const numEl = container.querySelector("#pack-days-number");
    if (numEl && Number(numEl.value) !== clamped) {
      numEl.value = String(clamped);
    }
    container.querySelectorAll("[data-pack-days-preset]").forEach((btn) => {
      const presetVal = Number(btn.getAttribute("data-pack-days-preset"));
      btn.classList.toggle("active", presetVal === clamped);
    });
  };

  const wireControls = () => {
    container.querySelectorAll("[data-pack-days-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const val = Number(btn.getAttribute("data-pack-days-preset"));
        if (Number.isInteger(val)) {
          updateDaysUi(val);
        }
      });
    });

    const sliderEl = container.querySelector("#pack-days-slider");
    if (sliderEl) {
      sliderEl.addEventListener("input", (event) => {
        const val = Number(event.target.value);
        if (Number.isFinite(val)) {
          updateDaysUi(val);
        }
      });
    }

    const numEl = container.querySelector("#pack-days-number");
    if (numEl) {
      numEl.addEventListener("change", (event) => {
        const val = Number(event.target.value);
        if (Number.isFinite(val)) {
          updateDaysUi(val);
        } else {
          updateDaysUi(options.days);
        }
      });
    }

    container.querySelectorAll("[data-pack-climate]").forEach((btn) => {
      btn.addEventListener("click", () => {
        options.climate = btn.getAttribute("data-pack-climate");
        container
          .querySelectorAll("[data-pack-climate]")
          .forEach((el) => el.classList.toggle("selected", el === btn));
      });
    });

    container.querySelectorAll("[data-pack-trip]").forEach((btn) => {
      btn.addEventListener("click", () => {
        options.trip_type = btn.getAttribute("data-pack-trip");
        container
          .querySelectorAll("[data-pack-trip]")
          .forEach((el) => el.classList.toggle("selected", el === btn));
      });
    });

    const rainToggle = container.querySelector("#pack-rain-toggle");
    if (rainToggle) {
      rainToggle.addEventListener("change", (event) => {
        options.include_rain_layer = Boolean(event.target.checked);
      });
    }

    const laundryToggle = container.querySelector("#pack-include-laundry-toggle");
    if (laundryToggle) {
      laundryToggle.addEventListener("change", (event) => {
        options.include_laundry = Boolean(event.target.checked);
      });
    }

    const generateAndPersist = async () => {
      try {
        const capsule = generateCarryOnCapsule(options, garments, normLaundry);
        checkedSet.clear();
        activePlan = {
          options: { ...capsule.config },
          items: capsule.items.map((entry) => ({
            garment_id: entry.garment.id,
            slot_label: entry.slot_label,
            transit_wear: entry.transit_wear,
          })),
          checked_ids: [],
          cohesion_score_pct: capsule.cohesion_score_pct,
          missing_slots: capsule.missing_slots,
          excluded_unavailable: capsule.excluded_unavailable.map((entry) => ({
            slot_label: entry.slot_label,
            garment_id: entry.garment.id,
            category: entry.garment.category,
            color_primary: entry.garment.color_primary,
            status: entry.garment.status,
          })),
          excluded_laundry: (capsule.excluded_laundry || []).map((entry) => ({
            slot_label: entry.slot_label,
            garment_id: entry.garment.id,
            category: entry.garment.category,
            color_primary: entry.garment.color_primary,
          })),
          generated_at: utcNowIso(),
        };
        await persistPlan(activePlan);
        refreshResultOnly();
        actions.showToast(
          `Генерирана капсула: ${capsule.total_items} дрехи${
            capsule.cohesion_score_pct !== null
              ? ` (${capsule.cohesion_score_pct}% кохезия)`
              : ""
          }.`,
          "success",
        );
      } catch (err) {
        actions.showToast(`Грешка при генериране на капсула: ${err.message}`, "error");
      }
    };

    const generateBtn = container.querySelector("#pack-generate-btn");
    if (generateBtn) {
      generateBtn.addEventListener("click", generateAndPersist);
    }

    container._generatePackingPlan = generateAndPersist;
  };

  const wireChecklistEvents = (scopeEl) => {
    scopeEl.querySelectorAll("[data-pack-toggle]").forEach((checkbox) => {
      checkbox.addEventListener("change", async (event) => {
        const garmentId = checkbox.getAttribute("data-pack-toggle");
        if (!garmentId || !activePlan) return;
        if (event.target.checked) {
          checkedSet.add(garmentId);
        } else {
          checkedSet.delete(garmentId);
        }
        activePlan.checked_ids = Array.from(checkedSet);
        await persistPlan(activePlan);
        refreshResultOnly();
      });
    });

    const includeLaundryNowBtn = scopeEl.querySelector("[data-pack-include-laundry-now]");
    if (includeLaundryNowBtn) {
      includeLaundryNowBtn.addEventListener("click", async () => {
        options.include_laundry = true;
        const laundryToggle = container.querySelector("#pack-include-laundry-toggle");
        if (laundryToggle) {
          laundryToggle.checked = true;
        }
        if (typeof container._generatePackingPlan === "function") {
          await container._generatePackingPlan();
        }
      });
    }

    const clearBtn = scopeEl.querySelector("[data-pack-clear-checks]");
    if (clearBtn) {
      clearBtn.addEventListener("click", async () => {
        if (!activePlan) return;
        checkedSet.clear();
        activePlan.checked_ids = [];
        await persistPlan(activePlan);
        refreshResultOnly();
        actions.showToast("Отметките за раницата са изчистени.", "info");
      });
    }
  };

  paint();
  return cleanup;
}
