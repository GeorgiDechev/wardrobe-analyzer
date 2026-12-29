/**
 * Inventory Tab ("Гардероб"):
 *   - 1-tap filter chips (Category, Season, Color, Status, Review-Only toggle) + search
 *   - WebP thumbnails loaded from IndexedDB with strict URL.revokeObjectURL cleanup
 *   - 1-tap status switching directly on cards
 *   - Detail/Edit modal preserving all v2 fields + "Потвърди (OK)" action
 */

import { calculateCostPerWear, decrementWear, logWear } from "../economics.js";
import {
  LAUNDRY_META_KEY,
  isGarmentInLaundry,
  normalizeLaundryState,
  pruneLaundryState,
  recordWearInLaundry,
  revertWearInLaundry,
  toggleLaundryManual,
} from "../laundry.js";
import {
  CATEGORY_LABELS,
  REVIEW_STATE_LABELS,
  SEASON_LABELS,
  STATUS_LABELS,
  STYLE_LABELS,
  VALID_CATEGORIES,
  VALID_SEASONS,
  VALID_STATUSES,
  VALID_STYLES,
  formatLocalIsoDate,
  isValidIsoDateOnly,
  utcNowIso,
  validateGarment,
} from "../schema.js";
import {
  openLaundryModal,
  renderLaundryBannerHtml,
  renderOutfitView,
} from "./outfit_view.js";
import { renderPackingView } from "./packing_view.js";

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const PLACEHOLDER_SVG = `
  <svg viewBox="0 0 48 48" width="38" height="38" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M24 12a4 4 0 0 0-4 4c0 1.8 1.2 3 3 3.6l1 .4v3"/>
    <path d="M24 23 9 32.5a2 2 0 0 0 1 3.7h28a2 2 0 0 0 1-3.7L24 23Z"/>
  </svg>
`;

const SHORT_STATUS_LABELS = Object.freeze({
  active: "Активна",
  declutter: "Разчиств.",
  repair: "Ремонт",
  archive: "Архив",
});

const SORT_OPTIONS = Object.freeze([
  { value: "recent", label: "Най-скорошни" },
  { value: "cpw_desc", label: "Най-висок CPW" },
  { value: "wears_asc", label: "Най-рядко носени" },
]);

function compareLex(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Pure in-memory sorting helper for the Inventory garment list.
 */
export function sortInventoryGarments(list, sortBy = "recent") {
  const items = Array.isArray(list) ? [...list] : [];
  if (sortBy === "cpw_desc") {
    items.sort((a, b) => {
      const cpwA = calculateCostPerWear(a);
      const cpwB = calculateCostPerWear(b);
      if (cpwA.has_price !== cpwB.has_price) {
        return cpwA.has_price ? -1 : 1;
      }
      if (cpwA.has_price && cpwB.cpw_eur !== cpwA.cpw_eur) {
        return cpwB.cpw_eur - cpwA.cpw_eur;
      }
      const wearA = Number.isInteger(a.wear_count) ? a.wear_count : 0;
      const wearB = Number.isInteger(b.wear_count) ? b.wear_count : 0;
      if (wearA !== wearB) {
        return wearA - wearB;
      }
      return compareLex(String(a.id || ""), String(b.id || ""));
    });
    return items;
  }
  if (sortBy === "wears_asc") {
    items.sort((a, b) => {
      const wearA = Number.isInteger(a.wear_count) ? a.wear_count : 0;
      const wearB = Number.isInteger(b.wear_count) ? b.wear_count : 0;
      if (wearA !== wearB) {
        return wearA - wearB;
      }
      const lastA = a.last_worn_at || "";
      const lastB = b.last_worn_at || "";
      if (lastA !== lastB) {
        return compareLex(lastA, lastB);
      }
      return compareLex(String(a.id || ""), String(b.id || ""));
    });
    return items;
  }
  // Default: "recent" (newest updated_at / created_at first)
  items.sort((a, b) => {
    const tsA = a.updated_at || a.created_at || "";
    const tsB = b.updated_at || b.created_at || "";
    if (tsB !== tsA) {
      return compareLex(tsB, tsA);
    }
    return compareLex(String(a.id || ""), String(b.id || ""));
  });
  return items;
}

function formatWearCountLabel(wearCount) {
  return wearCount === 1 ? "1 носене" : `${wearCount} носения`;
}

function formatWearCpwBadge(garment) {
  const wearCount =
    Number.isInteger(garment.wear_count) && garment.wear_count >= 0 ? garment.wear_count : 0;
  const wearText = formatWearCountLabel(wearCount);
  const cpw = calculateCostPerWear(garment);
  if (!cpw.has_price) {
    return wearText;
  }
  if (cpw.is_unworn) {
    return `${wearText} · ${cpw.cpw_eur.toFixed(2)} €`;
  }
  return `${wearText} · ${cpw.cpw_eur.toFixed(2)} €/нос.`;
}

function formatLastWornSummary(lastWornAt) {
  if (!lastWornAt) {
    return "Никога";
  }
  try {
    return formatLocalIsoDate(lastWornAt);
  } catch (err) {
    console.warn("Invalid last_worn_at timestamp:", lastWornAt, err);
    return String(lastWornAt).slice(0, 10);
  }
}

function renderInventorySegmentedHtml(activeSubView) {
  return `
    <div class="segmented-control segmented-control-3" role="tablist" aria-label="Изглед на Гардероб">
      <button
        type="button"
        role="tab"
        class="segmented-btn ${activeSubView === "inventory" ? "active" : ""}"
        data-inventory-subview="inventory"
        aria-selected="${activeSubView === "inventory" ? "true" : "false"}"
      >
        Инвентар
      </button>
      <button
        type="button"
        role="tab"
        class="segmented-btn ${activeSubView === "outfits" ? "active" : ""}"
        data-inventory-subview="outfits"
        aria-selected="${activeSubView === "outfits" ? "true" : "false"}"
      >
        Визии
      </button>
      <button
        type="button"
        role="tab"
        class="segmented-btn ${activeSubView === "packing" ? "active" : ""}"
        data-inventory-subview="packing"
        aria-selected="${activeSubView === "packing" ? "true" : "false"}"
      >
        Раница
      </button>
    </div>
  `;
}

function wireInventorySubViewSwitch(container, activeSubView, actions) {
  container.querySelectorAll("[data-inventory-subview]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextSubView = btn.getAttribute("data-inventory-subview");
      if (nextSubView && nextSubView !== activeSubView) {
        actions.setInventorySubView(nextSubView);
      }
    });
  });
}

export function renderInventoryView(
  container,
  {
    garments,
    filters,
    subView = "inventory",
    meta = {},
    laundryState = null,
    savedOutfits = [],
    outfitDraft = null,
    dbApi,
    modalRoot,
    actions,
  },
) {
  const activeSubView =
    subView === "packing" || subView === "outfits" ? subView : "inventory";
  const normLaundry = normalizeLaundryState(laundryState || meta[LAUNDRY_META_KEY]);
  const segmentedHtml = renderInventorySegmentedHtml(activeSubView);

  if (activeSubView === "outfits") {
    const outfitCleanup = renderOutfitView(container, {
      headerHtml: segmentedHtml,
      garments,
      meta,
      laundryState: normLaundry,
      savedOutfits,
      outfitDraft,
      dbApi,
      modalRoot,
      actions,
    });
    return outfitCleanup;
  }

  if (activeSubView === "packing") {
    const packingCleanup = renderPackingView(container, {
      headerHtml: segmentedHtml,
      garments,
      meta,
      laundryState: normLaundry,
      dbApi,
      actions,
    });
    wireInventorySubViewSwitch(container, activeSubView, actions);
    return packingCleanup;
  }

  let currentGarments = [...garments];
  const garmentById = new Map(currentGarments.map((g) => [g.id, g]));
  let currentLaundry = normLaundry;
  const activeObjectUrls = new Set();
  let thumbObserver = null;
  let searchDebounceTimer = null;
  let activeModalClose = null;
  let disposed = false;

  const trackUrl = (blob) => {
    const url = URL.createObjectURL(blob);
    activeObjectUrls.add(url);
    return url;
  };

  const cleanup = () => {
    disposed = true;
    if (searchDebounceTimer !== null) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    if (thumbObserver) {
      thumbObserver.disconnect();
      thumbObserver = null;
    }
    if (typeof activeModalClose === "function") {
      const closeFn = activeModalClose;
      activeModalClose = null;
      closeFn({ skipReload: true, fromPopstate: true });
    }
    for (const url of activeObjectUrls) {
      URL.revokeObjectURL(url);
    }
    activeObjectUrls.clear();
  };

  const activeSort = SORT_OPTIONS.some((opt) => opt.value === filters.sortBy)
    ? filters.sortBy
    : "recent";
  const availableColors = Array.from(new Set(currentGarments.map((g) => g.color_primary))).sort();
  const reviewTotalCount = currentGarments.filter((g) => g.review_state === "needs_review").length;

  const searchNeedle = (filters.search || "").trim().toLowerCase();
  const filteredUnsorted = currentGarments.filter((g) => {
    if (filters.category !== "all" && g.category !== filters.category) return false;
    if (filters.season !== "all" && g.season !== filters.season) return false;
    if (filters.status !== "all" && g.status !== filters.status) return false;
    if (filters.color !== "all" && g.color_primary !== filters.color) return false;
    if (filters.reviewOnly && g.review_state !== "needs_review") return false;
    if (searchNeedle) {
      const haystack = [
        g.color_primary,
        g.notes || "",
        CATEGORY_LABELS[g.category] || g.category,
        SEASON_LABELS[g.season] || g.season,
        STYLE_LABELS[g.style] || g.style,
        g.id,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(searchNeedle)) return false;
    }
    return true;
  });
  const filtered = sortInventoryGarments(filteredUnsorted, activeSort);

  const makeChip = (group, value, label, isActive) =>
    `<button type="button" class="chip ${isActive ? "active" : ""}" data-filter-group="${escapeHtml(group)}" data-filter-value="${escapeHtml(value)}">${escapeHtml(label)}</button>`;

  const categoryChips = [
    makeChip("category", "all", "Всички", filters.category === "all"),
    ...VALID_CATEGORIES.map((c) =>
      makeChip("category", c, CATEGORY_LABELS[c], filters.category === c),
    ),
  ].join("");

  const seasonChips = [
    makeChip("season", "all", "Всички", filters.season === "all"),
    ...VALID_SEASONS.map((s) => makeChip("season", s, SEASON_LABELS[s], filters.season === s)),
  ].join("");

  const statusChips = [
    makeChip("status", "all", "Всички", filters.status === "all"),
    ...VALID_STATUSES.map((st) => makeChip("status", st, STATUS_LABELS[st], filters.status === st)),
  ].join("");

  const colorChips =
    availableColors.length > 0
      ? `
        <div>
          <div class="chip-group-label">Цвят</div>
          <div class="chip-scroll">
            ${makeChip("color", "all", "Всички", filters.color === "all")}
            ${availableColors
              .map((col) => makeChip("color", col, col, filters.color === col))
              .join("")}
          </div>
        </div>
      `
      : "";

  const cardsHtml =
    filtered.length === 0
      ? `
        <section class="card empty-state">
          <h2 class="section-title">Няма намерени дрехи</h2>
          <p class="section-hint">
            ${
              garments.length === 0
                ? "Импортирай PC пакет от таб „Данни“ или заснеми нова дреха от „+ Нова“."
                : "Промени филтрите или изчисти търсенето."
            }
          </p>
        </section>
      `
      : `
        <section class="inventory-grid" aria-label="Списък с дрехи">
          ${filtered
            .map((g) => {
              const catLabel = CATEGORY_LABELS[g.category] || g.category;
              const seasonLabel = SEASON_LABELS[g.season] || g.season;
              const styleLabel = STYLE_LABELS[g.style] || g.style;
              const reviewBadge =
                g.review_state === "needs_review"
                  ? `<span class="pill pill-review">${escapeHtml(REVIEW_STATE_LABELS.needs_review)}</span>`
                  : "";
              const statusButtons = VALID_STATUSES.map((st) => {
                const isSelected = g.status === st;
                return `
                  <button
                    type="button"
                    class="status-btn ${isSelected ? `active-status-${st}` : ""}"
                    data-quick-status="${escapeHtml(st)}"
                    data-garment-id="${escapeHtml(g.id)}"
                    aria-pressed="${isSelected ? "true" : "false"}"
                  >
                    ${escapeHtml(SHORT_STATUS_LABELS[st])}
                  </button>
                `;
              }).join("");

              const inLaundry = g.status === "active" && isGarmentInLaundry(currentLaundry, g.id);
              const laundryBadge = inLaundry
                ? `<span class="pill pill-laundry">В коша</span>`
                : "";
              const wearBadgeHtml =
                g.status === "active"
                  ? `<div class="garment-wear-row" data-wear-row><span class="pill pill-wear">${escapeHtml(formatWearCpwBadge(g))}</span>${laundryBadge}</div>`
                  : "";
              const wearActionHtml =
                g.status === "active"
                  ? `
                    <div class="garment-wear-action">
                      <button
                        type="button"
                        class="btn btn-wear btn-full"
                        data-log-wear="${escapeHtml(g.id)}"
                      >
                        Облякох днес (+1)
                      </button>
                    </div>
                  `
                  : "";

              return `
                <article class="garment-card" data-card-id="${escapeHtml(g.id)}">
                  <button type="button" class="garment-card-main" data-open-detail="${escapeHtml(g.id)}">
                    <div class="garment-thumb" data-thumb-path="${escapeHtml(g.image_rel_path || "")}">
                      ${PLACEHOLDER_SVG}
                    </div>
                    <div class="garment-info">
                      <div class="garment-title-row">
                        <span class="garment-title">${escapeHtml(catLabel)}</span>
                        ${reviewBadge}
                      </div>
                      <div class="garment-meta">${escapeHtml(seasonLabel)} • ${escapeHtml(styleLabel)}</div>
                      <div class="garment-meta">Цвят: <strong>${escapeHtml(g.color_primary)}</strong></div>
                      ${wearBadgeHtml}
                      ${g.notes ? `<div class="garment-note">${escapeHtml(g.notes)}</div>` : ""}
                    </div>
                  </button>
                  ${wearActionHtml}
                  <div class="status-bar" role="group" aria-label="Бърза смяна на статус">
                    ${statusButtons}
                  </div>
                </article>
              `;
            })
            .join("")}
        </section>
      `;

  const reviewBannerHtml =
    reviewTotalCount > 0
      ? `
        <button type="button" class="review-banner-btn" data-action="open-review-queue">
          <span class="review-banner-title">За ревю (${reviewTotalCount})</span>
          <span class="review-banner-cta">Бърз преглед →</span>
        </button>
      `
      : "";

  const sortChips = SORT_OPTIONS.map(
    (opt) =>
      `<button type="button" class="chip ${activeSort === opt.value ? "active" : ""}" data-sort-by="${escapeHtml(opt.value)}" aria-pressed="${activeSort === opt.value ? "true" : "false"}">${escapeHtml(opt.label)}</button>`,
  ).join("");

  container.innerHTML = `
    ${segmentedHtml}
    <div id="inventory-laundry-banner-slot">${renderLaundryBannerHtml(currentLaundry, currentGarments)}</div>
    ${reviewBannerHtml}
    <section class="card filter-panel">
      <div class="section-header" style="margin-bottom: 0;">
        <h2 class="section-title">Гардероб (${filtered.length} / ${currentGarments.length})</h2>
        <button
          type="button"
          class="chip review-toggle ${filters.reviewOnly ? "active" : ""}"
          data-action="toggle-review-only"
          aria-pressed="${filters.reviewOnly ? "true" : "false"}"
        >
          Само за ревю (${reviewTotalCount})
        </button>
      </div>

      <div class="search-row">
        <input
          type="search"
          id="inventory-search-input"
          class="text-input"
          placeholder="Търси по цвят, бележка, категория…"
          value="${escapeHtml(filters.search || "")}"
          aria-label="Търсене в гардероба"
        >
        <button type="button" class="btn" data-action="reset-filters">Изчисти</button>
      </div>

      <div>
        <div class="chip-group-label">Подредба</div>
        <div class="chip-scroll">${sortChips}</div>
      </div>

      <div>
        <div class="chip-group-label">Статус</div>
        <div class="chip-scroll">${statusChips}</div>
      </div>

      <div>
        <div class="chip-group-label">Категория</div>
        <div class="chip-scroll">${categoryChips}</div>
      </div>

      <div>
        <div class="chip-group-label">Сезон</div>
        <div class="chip-scroll">${seasonChips}</div>
      </div>

      ${colorChips}
    </section>

    ${cardsHtml}
  `;

  wireInventorySubViewSwitch(container, activeSubView, actions);

  const wireLaundryBanner = () => {
    const openLaundryBtn = container.querySelector('[data-action="open-laundry-modal"]');
    if (openLaundryBtn) {
      openLaundryBtn.addEventListener("click", () => {
        activeModalClose = openLaundryModal({
          garments: currentGarments,
          laundryState: currentLaundry,
          dbApi,
          modalRoot,
          actions,
        });
      });
    }
  };
  wireLaundryBanner();

  const updateWearUiInPlace = (updatedGarment, nextLaundry) => {
    garmentById.set(updatedGarment.id, updatedGarment);
    currentGarments = currentGarments.map((item) =>
      item.id === updatedGarment.id ? updatedGarment : item,
    );
    currentLaundry = nextLaundry;

    const cardEl = container.querySelector(`[data-card-id="${updatedGarment.id}"]`);
    if (cardEl) {
      const wearRowEl = cardEl.querySelector("[data-wear-row]");
      if (wearRowEl && updatedGarment.status === "active") {
        const laundryBadge = isGarmentInLaundry(currentLaundry, updatedGarment.id)
          ? `<span class="pill pill-laundry">В коша</span>`
          : "";
        wearRowEl.innerHTML = `<span class="pill pill-wear">${escapeHtml(formatWearCpwBadge(updatedGarment))}</span>${laundryBadge}`;
      }
    }

    const bannerSlot = container.querySelector("#inventory-laundry-banner-slot");
    if (bannerSlot) {
      bannerSlot.innerHTML = renderLaundryBannerHtml(currentLaundry, currentGarments);
      wireLaundryBanner();
    }
  };

  const openReviewQueueBtn = container.querySelector('[data-action="open-review-queue"]');
  if (openReviewQueueBtn) {
    openReviewQueueBtn.addEventListener("click", () => {
      actions.openReviewQueue();
    });
  }

  // Wire sort chips
  container.querySelectorAll("[data-sort-by]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextSort = btn.getAttribute("data-sort-by");
      if (nextSort && nextSort !== activeSort) {
        actions.updateInventoryFilter({ sortBy: nextSort });
      }
    });
  });

  // Wire filter chips
  container.querySelectorAll("[data-filter-group]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const group = btn.getAttribute("data-filter-group");
      const value = btn.getAttribute("data-filter-value");
      actions.updateInventoryFilter({ [group]: value });
    });
  });

  const reviewToggleBtn = container.querySelector('[data-action="toggle-review-only"]');
  if (reviewToggleBtn) {
    reviewToggleBtn.addEventListener("click", () => {
      actions.updateInventoryFilter({ reviewOnly: !filters.reviewOnly });
    });
  }

  const resetBtn = container.querySelector('[data-action="reset-filters"]');
  if (resetBtn) {
    resetBtn.addEventListener("click", () => {
      actions.resetInventoryFilters();
    });
  }

  const searchInput = container.querySelector("#inventory-search-input");
  if (searchInput) {
    searchInput.addEventListener("input", (event) => {
      const nextSearch = event.target.value;
      if (searchDebounceTimer !== null) {
        clearTimeout(searchDebounceTimer);
      }
      searchDebounceTimer = setTimeout(() => {
        searchDebounceTimer = null;
        if (disposed) return;
        actions.updateInventoryFilter(
          { search: nextSearch },
          { preserveFocusId: "inventory-search-input" },
        );
      }, 120);
    });
  }

  // Wire 1-tap wear logging ("Облякох днес (+1)") with surgical DOM update, Undo toast & Smart Laundry sync
  container.querySelectorAll("[data-log-wear]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const garmentId = btn.getAttribute("data-log-wear");
      const target = garmentById.get(garmentId);
      if (!target) {
        return;
      }
      btn.disabled = true;
      const previousLastWornAt = target.last_worn_at;
      const nowIso = utcNowIso();
      try {
        const worn = logWear(target, nowIso);
        const latestLaundryMeta = normalizeLaundryState(await dbApi.getMeta(LAUNDRY_META_KEY));
        const { nextState, movedToLaundry, previousEntry } = recordWearInLaundry(
          latestLaundryMeta,
          worn,
          nowIso,
        );
        await dbApi.putGarment(worn);
        await dbApi.setMeta(LAUNDRY_META_KEY, nextState);
        if (!disposed) {
          updateWearUiInPlace(worn, nextState);
        }
        if (typeof actions.syncDataInBackground === "function") {
          await actions.syncDataInBackground();
        }
        const catLabel = CATEGORY_LABELS[worn.category] || worn.category;
        const laundrySuffix = movedToLaundry ? " · В коша за пране" : "";
        actions.showToast(`${catLabel}: ${formatWearCpwBadge(worn)}${laundrySuffix}`, "success", {
          actionLabel: "Отмени",
          onAction: async () => {
            const latest = (await dbApi.getGarmentById(worn.id)) || worn;
            const reverted = decrementWear(latest, previousLastWornAt, utcNowIso());
            const latestLaundry = normalizeLaundryState(await dbApi.getMeta(LAUNDRY_META_KEY));
            const revertedLaundry = revertWearInLaundry(
              latestLaundry,
              worn.id,
              previousEntry,
            );
            await dbApi.putGarment(reverted);
            await dbApi.setMeta(LAUNDRY_META_KEY, revertedLaundry);
            if (!disposed) {
              updateWearUiInPlace(reverted, revertedLaundry);
              if (typeof actions.syncDataInBackground === "function") {
                await actions.syncDataInBackground();
              }
              actions.showToast(`Отменено носене за ${catLabel}.`, "info");
            } else {
              await actions.reloadData({
                toast: `Отменено носене за ${catLabel}.`,
                toastType: "info",
              });
            }
          },
        });
      } catch (err) {
        actions.showToast(`Грешка при запис на носене: ${err.message}`, "error");
      } finally {
        if (!disposed && btn.isConnected) {
          btn.disabled = false;
        }
      }
    });
  });

  // Wire 1-tap status switches
  container.querySelectorAll("[data-quick-status]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const garmentId = btn.getAttribute("data-garment-id");
      const nextStatus = btn.getAttribute("data-quick-status");
      const target = garmentById.get(garmentId);
      if (!target || target.status === nextStatus) {
        return;
      }
      try {
        const updated = validateGarment({
          ...target,
          status: nextStatus,
          updated_at: utcNowIso(),
        });
        await dbApi.putGarment(updated);
        if (nextStatus !== "active") {
          const latestLaundryMeta = normalizeLaundryState(await dbApi.getMeta(LAUNDRY_META_KEY));
          const updatedList = currentGarments.map((item) =>
            item.id === updated.id ? updated : item,
          );
          await dbApi.setMeta(LAUNDRY_META_KEY, pruneLaundryState(latestLaundryMeta, updatedList));
        }
        await actions.reloadData({
          toast: `Статусът е сменен на „${STATUS_LABELS[nextStatus]}“.`,
          toastType: "success",
        });
      } catch (err) {
        actions.showToast(`Грешка при смяна на статус: ${err.message}`, "error");
      }
    });
  });

  // Wire card detail modal
  container.querySelectorAll("[data-open-detail]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const garmentId = btn.getAttribute("data-open-detail");
      const target = garmentById.get(garmentId);
      if (target) {
        activeModalClose = openDetailModal(target, {
          laundryState: currentLaundry,
          garments: currentGarments,
          dbApi,
          modalRoot,
          actions,
        });
      }
    });
  });

  // Lazily hydrate WebP thumbnails from IndexedDB via IntersectionObserver (rootMargin: 240px)
  const loadThumbBlob = (thumbEl) => {
    if (!thumbEl || thumbEl.dataset.thumbLoaded === "1") {
      return;
    }
    const relPath = thumbEl.getAttribute("data-thumb-path");
    if (!relPath) {
      return;
    }
    thumbEl.dataset.thumbLoaded = "1";
    dbApi
      .getMediaBlob(relPath)
      .then((blob) => {
        if (disposed || !blob || !thumbEl.isConnected) {
          return;
        }
        const imgUrl = trackUrl(blob);
        const img = document.createElement("img");
        img.src = imgUrl;
        img.alt = "Снимка на дреха";
        img.loading = "lazy";
        thumbEl.innerHTML = "";
        thumbEl.appendChild(img);
      })
      .catch((err) => {
        console.error(`Failed to load WebP thumbnail for ${relPath}:`, err);
      });
  };

  const thumbNodes = Array.from(container.querySelectorAll("[data-thumb-path]"));
  if (typeof globalThis.IntersectionObserver === "function") {
    thumbObserver = new globalThis.IntersectionObserver(
      (entries) => {
        if (disposed || !thumbObserver) {
          return;
        }
        for (const entry of entries) {
          if (entry.isIntersecting) {
            thumbObserver.unobserve(entry.target);
            loadThumbBlob(entry.target);
          }
        }
      },
      { root: null, rootMargin: "240px" },
    );
    for (const thumbEl of thumbNodes) {
      if (thumbEl.getAttribute("data-thumb-path")) {
        thumbObserver.observe(thumbEl);
      }
    }
  } else {
    for (const thumbEl of thumbNodes) {
      loadThumbBlob(thumbEl);
    }
  }

  return cleanup;
}

function openDetailModal(garment, { laundryState, garments, dbApi, modalRoot, actions }) {
  let modalObjectUrl = null;
  let modalClosed = false;
  const modalAbort = new AbortController();
  const { signal } = modalAbort;
  const initiallyInLaundry =
    garment.status === "active" && isGarmentInLaundry(laundryState, garment.id);

  const closeModal = ({ fromPopstate = false } = {}) => {
    if (modalClosed) {
      return;
    }
    modalClosed = true;
    modalAbort.abort();
    if (modalObjectUrl) {
      URL.revokeObjectURL(modalObjectUrl);
      modalObjectUrl = null;
    }
    document.body.classList.remove("modal-open");
    modalRoot.classList.add("hidden");
    modalRoot.innerHTML = "";
    if (actions && typeof actions.unregisterModalOverlay === "function") {
      actions.unregisterModalOverlay(closeModal, { fromPopstate });
    }
  };

  const optionHtml = (values, labels, selected) =>
    values
      .map(
        (v) =>
          `<option value="${escapeHtml(v)}" ${v === selected ? "selected" : ""}>${escapeHtml(labels[v] || v)}</option>`,
      )
      .join("");

  const reviewNoticeHtml =
    garment.review_state === "needs_review"
      ? `
        <div class="status-banner err">
          <strong>Изисква ревю:</strong> ${escapeHtml(garment.review_reason || "Ниска увереност / за ръчна проверка")}
        </div>
      `
      : "";

  modalRoot.innerHTML = `
    <div class="modal-sheet">
      <div class="modal-header">
        <h2 id="modal-title" class="section-title">Детайли на дрехата</h2>
        <button type="button" class="btn" data-modal-close>Затвори</button>
      </div>

      <div id="modal-photo-box" style="display:flex; justify-content:center; min-height: 120px; align-items:center; background: var(--bg-surface-2); border-radius: var(--radius-md); padding: 8px;">
        ${PLACEHOLDER_SVG}
      </div>

      ${reviewNoticeHtml}

      <form id="garment-edit-form" class="action-stack">
        <div class="form-grid-2">
          <label class="form-field">
            <span class="form-label">Категория</span>
            <select name="category" class="select-input">
              ${optionHtml(VALID_CATEGORIES, CATEGORY_LABELS, garment.category)}
            </select>
          </label>
          <label class="form-field">
            <span class="form-label">Сезон</span>
            <select name="season" class="select-input">
              ${optionHtml(VALID_SEASONS, SEASON_LABELS, garment.season)}
            </select>
          </label>
        </div>

        <div class="form-grid-2">
          <label class="form-field">
            <span class="form-label">Стил</span>
            <select name="style" class="select-input">
              ${optionHtml(VALID_STYLES, STYLE_LABELS, garment.style)}
            </select>
          </label>
          <label class="form-field">
            <span class="form-label">Статус</span>
            <select name="status" class="select-input">
              ${optionHtml(VALID_STATUSES, STATUS_LABELS, garment.status)}
            </select>
          </label>
        </div>

        <label class="form-field">
          <span class="form-label">Основен цвят</span>
          <input type="text" name="color_primary" class="text-input" required maxlength="64" value="${escapeHtml(garment.color_primary)}">
        </label>

        <label class="form-field">
          <span class="form-label">Бележка</span>
          <textarea name="notes" class="textarea-input" maxlength="500">${escapeHtml(garment.notes || "")}</textarea>
        </label>

        <div class="form-grid-2">
          <label class="form-field">
            <span class="form-label">Цена при покупка (EUR)</span>
            <input
              type="number"
              name="purchase_price_eur"
              inputmode="decimal"
              min="0"
              step="0.01"
              class="text-input"
              placeholder="празно = без цена"
              value="${garment.purchase_price_eur !== null && garment.purchase_price_eur !== undefined ? escapeHtml(String(garment.purchase_price_eur)) : ""}"
            >
          </label>
          <label class="form-field">
            <span class="form-label">Дата на покупка</span>
            <input
              type="date"
              name="purchase_date"
              class="text-input"
              value="${garment.purchase_date ? escapeHtml(String(garment.purchase_date).slice(0, 10)) : ""}"
            >
          </label>
        </div>

        <label class="form-field">
          <span class="form-label">Брой носения</span>
          <input
            type="number"
            name="wear_count"
            inputmode="numeric"
            min="0"
            step="1"
            required
            class="text-input"
            value="${escapeHtml(String(garment.wear_count))}"
          >
        </label>

        <div class="meta-grid">
          <div class="meta-cell">
            <div class="meta-key">ID</div>
            <div class="meta-val mono">${escapeHtml(garment.id)}</div>
          </div>
          <div class="meta-cell">
            <div class="meta-key">Последно носене / CPW</div>
            <div id="modal-cpw-summary" class="meta-val">${escapeHtml(formatLastWornSummary(garment.last_worn_at))} · ${escapeHtml(formatWearCpwBadge(garment))}</div>
          </div>
        </div>

        <div class="action-stack">
          ${
            garment.status === "active"
              ? `
                <button
                  type="button"
                  class="btn ${initiallyInLaundry ? "btn-wear" : ""} btn-full"
                  data-toggle-laundry-manual
                >
                  ${initiallyInLaundry ? "Извади от коша за пране (Изпрана)" : "Сложи в коша за пране"}
                </button>
              `
              : ""
          }
          ${
            garment.review_state === "needs_review"
              ? `<button type="button" class="btn btn-primary btn-full" data-confirm-ok>Потвърди (OK) и запази</button>`
              : ""
          }
          <button type="submit" class="btn btn-blue btn-full">Запази промените</button>
        </div>
      </form>
    </div>
  `;

  document.body.classList.add("modal-open");
  modalRoot.classList.remove("hidden");
  if (actions && typeof actions.registerModalOverlay === "function") {
    actions.registerModalOverlay(closeModal);
  }

  if (garment.image_rel_path) {
    dbApi
      .getMediaBlob(garment.image_rel_path)
      .then((blob) => {
        if (modalClosed || !blob) {
          return;
        }
        modalObjectUrl = URL.createObjectURL(blob);
        const photoBox = modalRoot.querySelector("#modal-photo-box");
        if (photoBox) {
          const img = document.createElement("img");
          img.src = modalObjectUrl;
          img.alt = "Снимка на дрехата";
          img.className = "capture-preview-img";
          photoBox.innerHTML = "";
          photoBox.appendChild(img);
        }
      })
      .catch((err) => {
        console.error(`Failed to load modal photo for ${garment.image_rel_path}:`, err);
      });
  }

  const form = modalRoot.querySelector("#garment-edit-form");
  const priceInput = form.querySelector('input[name="purchase_price_eur"]');
  const wearInput = form.querySelector('input[name="wear_count"]');
  const cpwSummaryEl = modalRoot.querySelector("#modal-cpw-summary");

  const updateModalCpwPreview = () => {
    if (!cpwSummaryEl) return;
    const rawPrice = priceInput ? priceInput.value.trim() : "";
    const parsedPrice = rawPrice === "" ? null : Number(rawPrice);
    const rawWear = wearInput ? wearInput.value.trim() : "";
    const parsedWear = rawWear === "" ? 0 : Number(rawWear);
    const previewGarment = {
      ...garment,
      purchase_price_eur:
        parsedPrice !== null && Number.isFinite(parsedPrice) && parsedPrice >= 0
          ? parsedPrice
          : null,
      wear_count: Number.isInteger(parsedWear) && parsedWear >= 0 ? parsedWear : 0,
    };
    const previewLastWorn = previewGarment.wear_count === 0 ? null : garment.last_worn_at;
    cpwSummaryEl.textContent = `${formatLastWornSummary(previewLastWorn)} · ${formatWearCpwBadge(previewGarment)}`;
  };

  if (priceInput) priceInput.addEventListener("input", updateModalCpwPreview, { signal });
  if (wearInput) wearInput.addEventListener("input", updateModalCpwPreview, { signal });

  const saveChanges = async ({ markOk }) => {
    try {
      const fd = new FormData(form);
      const rawPriceStr = String(fd.get("purchase_price_eur") || "").trim();
      let parsedPriceEur = null;
      if (rawPriceStr !== "") {
        const numericPrice = Number(rawPriceStr);
        if (!Number.isFinite(numericPrice) || numericPrice < 0) {
          throw new Error("Цената в EUR трябва да е валидно неотрицателно число.");
        }
        parsedPriceEur = numericPrice;
      }

      const rawPurchaseDate = String(fd.get("purchase_date") || "").trim();
      let parsedPurchaseDate = null;
      if (rawPurchaseDate !== "") {
        if (!isValidIsoDateOnly(rawPurchaseDate)) {
          throw new Error("Датата на покупка трябва да е валидна (YYYY-MM-DD).");
        }
        parsedPurchaseDate = rawPurchaseDate;
      }

      const rawWearStr = String(fd.get("wear_count") || "").trim();
      const parsedWearCount = Number(rawWearStr);
      if (rawWearStr === "" || !Number.isInteger(parsedWearCount) || parsedWearCount < 0) {
        throw new Error("Броят носения трябва да е цяло неотрицателно число.");
      }

      const updated = validateGarment({
        ...garment,
        category: String(fd.get("category")),
        season: String(fd.get("season")),
        style: String(fd.get("style")),
        status: String(fd.get("status")),
        color_primary: String(fd.get("color_primary") || ""),
        notes: String(fd.get("notes") || ""),
        purchase_price_eur: parsedPriceEur,
        purchase_date: parsedPurchaseDate,
        wear_count: parsedWearCount,
        last_worn_at: parsedWearCount === 0 ? null : garment.last_worn_at,
        review_state: markOk ? "ok" : garment.review_state,
        review_reason: markOk ? null : garment.review_reason,
        updated_at: utcNowIso(),
      });
      await dbApi.putGarment(updated);
      if (updated.status !== "active" && Array.isArray(garments)) {
        const currentLaundry = normalizeLaundryState(await dbApi.getMeta(LAUNDRY_META_KEY));
        const updatedList = garments.map((item) => (item.id === updated.id ? updated : item));
        await dbApi.setMeta(LAUNDRY_META_KEY, pruneLaundryState(currentLaundry, updatedList));
      }
      closeModal();
      await actions.reloadData({
        toast: markOk ? "Дрехата е потвърдена (OK) и запазена." : "Промените са запазени.",
        toastType: "success",
      });
    } catch (err) {
      actions.showToast(`Невалидни данни: ${err.message}`, "error");
    }
  };

  form.addEventListener(
    "submit",
    (event) => {
      event.preventDefault();
      saveChanges({ markOk: false });
    },
    { signal },
  );

  const toggleLaundryBtn = modalRoot.querySelector("[data-toggle-laundry-manual]");
  if (toggleLaundryBtn) {
    toggleLaundryBtn.addEventListener(
      "click",
      async () => {
        try {
          const currentLaundry = normalizeLaundryState(await dbApi.getMeta(LAUNDRY_META_KEY));
          const nextInLaundry = !isGarmentInLaundry(currentLaundry, garment.id);
          const nextLaundry = toggleLaundryManual(
            currentLaundry,
            garment.id,
            nextInLaundry,
            utcNowIso(),
          );
          await dbApi.setMeta(LAUNDRY_META_KEY, nextLaundry);
          closeModal();
          await actions.reloadData({
            toast: nextInLaundry
              ? "Дрехата е преместена в коша за пране."
              : "Дрехата е извадена от коша (изпрана).",
            toastType: "success",
          });
        } catch (err) {
          actions.showToast(`Грешка при промяна на коша: ${err.message}`, "error");
        }
      },
      { signal },
    );
  }

  const confirmOkBtn = modalRoot.querySelector("[data-confirm-ok]");
  if (confirmOkBtn) {
    confirmOkBtn.addEventListener(
      "click",
      () => {
        saveChanges({ markOk: true });
      },
      { signal },
    );
  }

  modalRoot
    .querySelector("[data-modal-close]")
    .addEventListener("click", () => closeModal(), { signal });
  modalRoot.addEventListener(
    "click",
    (event) => {
      if (event.target === modalRoot) {
        closeModal();
      }
    },
    { signal },
  );

  return closeModal;
}
