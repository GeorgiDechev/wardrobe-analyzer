/**
 * Daily Outfit Advisor + Anchor-Piece + Smart Laundry Drawer + Lookbook Sub-View
 * (inside "Гардероб" tab -> [Инвентар] | [Визии] | [Раница]):
 *   - 2-second morning control panel: Temp (3 chips), Rain/Wind toggle, Occasion (4 chips), Anchor selector
 *   - Up to 3 color-harmonious outfit cards with WebP thumbnails (strict URL.revokeObjectURL cleanup)
 *   - 1-tap "Облякох тази визия" (atomic wear + laundry update + Undo toast "Отмени визията")
 *   - 1-tap "Запази любима" + Lookbook section with real-time laundry cleanliness badges
 *   - Shared Smart Laundry Basket banner & modal sheet (used in both "Инвентар" and "Визии")
 */

import { decrementWear, logWear } from "../economics.js";
import {
  LAUNDRY_META_KEY,
  getLaundryIds,
  getLaundryThreshold,
  isGarmentInLaundry,
  normalizeLaundryState,
  recordWearInLaundry,
  washAllLaundry,
  washSelectedItems,
} from "../laundry.js";
import {
  OCCASION_LABELS,
  SAVED_OUTFITS_META_KEY,
  TEMP_LABELS,
  VALID_OCCASIONS,
  VALID_TEMPS,
  createSavedOutfit,
  evaluateSavedOutfitAvailability,
  recommendOutfits,
} from "../outfit_advisor.js";
import { CATEGORY_LABELS, SEASON_LABELS, STATUS_LABELS, utcNowIso } from "../schema.js";

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const PLACEHOLDER_SVG = `
  <svg viewBox="0 0 48 48" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M24 12a4 4 0 0 0-4 4c0 1.8 1.2 3 3 3.6l1 .4v3"/>
    <path d="M24 23 9 32.5a2 2 0 0 0 1 3.7h28a2 2 0 0 0 1-3.7L24 23Z"/>
  </svg>
`;

/**
 * Render the compact interactive Smart Laundry banner/chip shown in "Инвентар" and "Визии".
 */
export function renderLaundryBannerHtml(laundryState, garments) {
  const laundryIds = getLaundryIds(laundryState, garments);
  const count = laundryIds.size;

  if (count > 0) {
    return `
      <button type="button" class="laundry-banner-btn has-items" data-action="open-laundry-modal">
        <span class="laundry-banner-left">
          <span class="pill pill-laundry">Кош за пране (${count})</span>
          <span class="laundry-banner-hint">Изключени от визии и раница</span>
        </span>
        <span class="laundry-banner-cta">Отвори →</span>
      </button>
    `;
  }

  return `
    <div class="laundry-bar-empty">
      <button type="button" class="chip tap-chip" data-action="open-laundry-modal">
        Кош (0) · Всичко е чисто
      </button>
    </div>
  `;
}

/**
 * Open the Smart Laundry Basket modal sheet with WebP thumbnails, 1-tap "Изпрах всичко",
 * and per-item "Изпрана" buttons. Properly revokes all Object URLs on close.
 */
export function openLaundryModal({ garments, laundryState, dbApi, modalRoot, actions }) {
  const activeUrls = new Set();
  const modalAbort = new AbortController();
  const { signal } = modalAbort;
  let closed = false;
  let mutatedInModal = false;

  const revokeAll = () => {
    for (const url of activeUrls) {
      URL.revokeObjectURL(url);
    }
    activeUrls.clear();
  };

  const closeModal = ({ skipReload = false, fromPopstate = false } = {}) => {
    if (closed) {
      return;
    }
    closed = true;
    modalAbort.abort();
    revokeAll();
    document.body.classList.remove("modal-open");
    modalRoot.classList.add("hidden");
    modalRoot.innerHTML = "";
    if (actions && typeof actions.unregisterModalOverlay === "function") {
      actions.unregisterModalOverlay(closeModal, { fromPopstate });
    }
    if (mutatedInModal && !skipReload) {
      mutatedInModal = false;
      actions.reloadData();
    }
  };

  let currentLaundry = normalizeLaundryState(laundryState);
  const activeGarments = garments.filter((g) => g && g.status === "active");

  const renderModalBody = () => {
    revokeAll();
    const laundryIds = getLaundryIds(currentLaundry, activeGarments);
    const dirtyGarments = activeGarments.filter((g) => laundryIds.has(g.id));

    const listHtml =
      dirtyGarments.length === 0
        ? `
          <div class="empty-state" style="padding: 20px 10px;">
            <h3 class="section-title">Кошът за пране е празен</h3>
            <p class="section-hint">
              Автоматичен праг: Тениски/Ризи/Спорт след 1 носене, Пуловери след 3, Дънки/Къси панталони след 4.
              Можеш да сложиш всяка дреха ръчно от детайлите ѝ в Инвентар.
            </p>
          </div>
        `
        : `
          <button type="button" class="btn btn-primary btn-full" data-laundry-wash-all>
            Изпрах всичко (Освободи коша · ${dirtyGarments.length})
          </button>

          <div class="laundry-list">
            ${dirtyGarments
              .map((g) => {
                const entry = currentLaundry.items[g.id] || { wears_since_wash: 0 };
                const threshold = getLaundryThreshold(g.category);
                const wearSummary =
                  threshold !== null
                    ? `${entry.wears_since_wash} / ${threshold} носения от пране`
                    : `${entry.wears_since_wash} носения (ръчно добавена)`;
                const catLabel = CATEGORY_LABELS[g.category] || g.category;

                return `
                  <article class="laundry-row">
                    <div class="packing-thumb" data-laundry-thumb="${escapeHtml(g.image_rel_path || "")}">
                      ${PLACEHOLDER_SVG}
                    </div>
                    <div class="laundry-row-info">
                      <div class="packing-slot">${escapeHtml(catLabel)}</div>
                      <div class="garment-meta">Цвят: <strong>${escapeHtml(g.color_primary)}</strong></div>
                      <div class="garment-meta">${escapeHtml(wearSummary)}</div>
                    </div>
                    <button
                      type="button"
                      class="btn btn-wear laundry-item-btn"
                      data-laundry-wash-one="${escapeHtml(g.id)}"
                    >
                      Изпрана
                    </button>
                  </article>
                `;
              })
              .join("")}
          </div>
        `;

    modalRoot.innerHTML = `
      <div class="modal-sheet">
        <div class="modal-header">
          <h2 id="modal-title" class="section-title">Кош за пране (${dirtyGarments.length})</h2>
          <button type="button" class="btn" data-modal-close>Затвори</button>
        </div>
        ${listHtml}
      </div>
    `;

    modalRoot
      .querySelector("[data-modal-close]")
      .addEventListener("click", () => closeModal(), { signal });

    const washAllBtn = modalRoot.querySelector("[data-laundry-wash-all]");
    if (washAllBtn) {
      washAllBtn.addEventListener(
        "click",
        async () => {
          try {
            currentLaundry = washAllLaundry(currentLaundry);
            await dbApi.setMeta(LAUNDRY_META_KEY, currentLaundry);
            closeModal({ skipReload: true });
            await actions.reloadData({
              toast: "Пералнята е пусната — всички дрехи в коша са чисти!",
              toastType: "success",
            });
          } catch (err) {
            actions.showToast(`Грешка при изчистване на коша: ${err.message}`, "error");
          }
        },
        { signal },
      );
    }

    modalRoot.querySelectorAll("[data-laundry-wash-one]").forEach((btn) => {
      btn.addEventListener(
        "click",
        async () => {
          const garmentId = btn.getAttribute("data-laundry-wash-one");
          if (!garmentId) return;
          try {
            currentLaundry = washSelectedItems(currentLaundry, [garmentId]);
            await dbApi.setMeta(LAUNDRY_META_KEY, currentLaundry);
            mutatedInModal = true;
            if (actions && typeof actions.syncDataInBackground === "function") {
              await actions.syncDataInBackground();
            }
            const remaining = getLaundryIds(currentLaundry, activeGarments).size;
            if (remaining === 0) {
              closeModal({ skipReload: true });
              await actions.reloadData({
                toast: "Дрехата е изпрана — кошът е празен.",
                toastType: "success",
              });
            } else {
              renderModalBody();
              actions.showToast("Дрехата е отбелязана като изпрана.", "success");
            }
          } catch (err) {
            actions.showToast(`Грешка при актуализация на коша: ${err.message}`, "error");
          }
        },
        { signal },
      );
    });

    // Hydrate WebP thumbnails inside the modal
    modalRoot.querySelectorAll("[data-laundry-thumb]").forEach((thumbEl) => {
      const relPath = thumbEl.getAttribute("data-laundry-thumb");
      if (!relPath) return;
      dbApi
        .getMediaBlob(relPath)
        .then((blob) => {
          if (closed || !blob || !thumbEl.isConnected) return;
          const url = URL.createObjectURL(blob);
          activeUrls.add(url);
          const img = document.createElement("img");
          img.src = url;
          img.alt = "Снимка на дреха в коша";
          img.loading = "lazy";
          thumbEl.innerHTML = "";
          thumbEl.appendChild(img);
        })
        .catch((err) => {
          console.error(`Failed to load laundry thumbnail for ${relPath}:`, err);
        });
    });
  };

  document.body.classList.add("modal-open");
  modalRoot.classList.remove("hidden");
  renderModalBody();
  if (actions && typeof actions.registerModalOverlay === "function") {
    actions.registerModalOverlay(closeModal);
  }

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

function normalizeSavedOutfitsList(rawList) {
  if (!Array.isArray(rawList)) {
    return [];
  }
  return rawList.filter(
    (entry) =>
      entry &&
      typeof entry === "object" &&
      typeof entry.id === "string" &&
      Array.isArray(entry.garment_ids) &&
      entry.garment_ids.length > 0,
  );
}

/**
 * Render the Daily Outfit Advisor + Anchor-Piece + Lookbook sub-view.
 */
export function renderOutfitView(
  container,
  {
    headerHtml = "",
    garments,
    laundryState,
    savedOutfits = [],
    outfitDraft,
    dbApi,
    modalRoot,
    actions,
  },
) {
  const activeObjectUrls = new Set();
  let disposed = false;
  let activeModalClose = null;

  const revokeAllUrls = () => {
    for (const url of activeObjectUrls) {
      URL.revokeObjectURL(url);
    }
    activeObjectUrls.clear();
  };

  const cleanup = () => {
    disposed = true;
    if (typeof activeModalClose === "function") {
      const closeFn = activeModalClose;
      activeModalClose = null;
      closeFn({ skipReload: true, fromPopstate: true });
    }
    revokeAllUrls();
  };

  const normLaundry = normalizeLaundryState(laundryState);
  const normalizedSavedOutfits = normalizeSavedOutfitsList(savedOutfits);
  const garmentById = new Map(garments.map((g) => [g.id, g]));

  const draft = {
    temp: VALID_TEMPS.includes(outfitDraft && outfitDraft.temp) ? outfitDraft.temp : "mild",
    rain_wind: Boolean(outfitDraft && outfitDraft.rain_wind),
    occasion: VALID_OCCASIONS.includes(outfitDraft && outfitDraft.occasion)
      ? outfitDraft.occasion
      : "casual",
    anchor_garment_id:
      outfitDraft && typeof outfitDraft.anchor_garment_id === "string"
        ? outfitDraft.anchor_garment_id
        : null,
    include_laundry: Boolean(outfitDraft && outfitDraft.include_laundry),
    exclude_signatures: Array.isArray(outfitDraft && outfitDraft.exclude_signatures)
      ? [...outfitDraft.exclude_signatures]
      : [],
  };

  const syncDraft = () => {
    if (actions && typeof actions.updateOutfitDraft === "function") {
      actions.updateOutfitDraft({ ...draft, exclude_signatures: [...draft.exclude_signatures] });
    }
  };

  const hydrateThumbs = (scopeEl) => {
    scopeEl.querySelectorAll("[data-outfit-thumb]").forEach((thumbEl) => {
      const relPath = thumbEl.getAttribute("data-outfit-thumb");
      if (!relPath) return;
      dbApi
        .getMediaBlob(relPath)
        .then((blob) => {
          if (disposed || !blob || !thumbEl.isConnected) return;
          const imgUrl = URL.createObjectURL(blob);
          activeObjectUrls.add(imgUrl);
          const img = document.createElement("img");
          img.src = imgUrl;
          img.alt = "Снимка на дреха във визия";
          img.loading = "lazy";
          thumbEl.innerHTML = "";
          thumbEl.appendChild(img);
        })
        .catch((err) => {
          console.error(`Failed to load outfit thumbnail for ${relPath}:`, err);
        });
    });
  };

  const wearWholeOutfit = async (outfitGarments, labelText) => {
    const validGarments = outfitGarments.filter((g) => g && g.status === "active");
    if (validGarments.length === 0) {
      actions.showToast("Няма активни дрехи за отбелязване.", "warn");
      return;
    }

    const nowIso = utcNowIso();
    const prevSnapshots = validGarments.map((g) => ({
      id: g.id,
      previousLastWornAt: g.last_worn_at,
    }));
    const rawPreLaundry = await dbApi.getMeta(LAUNDRY_META_KEY);
    const prevLaundryState = normalizeLaundryState(rawPreLaundry);

    try {
      let nextLaundry = prevLaundryState;
      let movedToLaundryCount = 0;

      for (const garment of validGarments) {
        const worn = logWear(garment, nowIso);
        await dbApi.putGarment(worn);
        const laundryRes = recordWearInLaundry(nextLaundry, worn, nowIso);
        nextLaundry = laundryRes.nextState;
        if (laundryRes.movedToLaundry) {
          movedToLaundryCount += 1;
        }
      }

      await dbApi.setMeta(LAUNDRY_META_KEY, nextLaundry);

      const laundrySuffix =
        movedToLaundryCount > 0
          ? ` • ${movedToLaundryCount} ${movedToLaundryCount === 1 ? "дреха влезе" : "дрехи влязоха"} в коша`
          : "";

      await actions.reloadData({
        toast: `${labelText}: отбелязани ${validGarments.length} дрехи (+1)${laundrySuffix}`,
        toastType: "success",
        toastAction: {
          actionLabel: "Отмени визията",
          onAction: async () => {
            const undoIso = utcNowIso();
            for (const snap of prevSnapshots) {
              const latest = await dbApi.getGarmentById(snap.id);
              if (!latest) continue;
              const reverted = decrementWear(latest, snap.previousLastWornAt, undoIso);
              await dbApi.putGarment(reverted);
            }
            await dbApi.setMeta(LAUNDRY_META_KEY, prevLaundryState);
            await actions.reloadData({
              toast: "Отменено обличане на визията (възстановени носения и кош).",
              toastType: "info",
            });
          },
        },
      });
    } catch (err) {
      actions.showToast(`Грешка при запис на визията: ${err.message}`, "error");
    }
  };

  const renderAnchorSelectOptionsHtml = () => {
    const activeEligible = garments
      .filter(
        (g) =>
          g &&
          g.status === "active" &&
          (draft.include_laundry || !isGarmentInLaundry(normLaundry, g.id)),
      )
      .sort((a, b) => {
        const catA = CATEGORY_LABELS[a.category] || a.category;
        const catB = CATEGORY_LABELS[b.category] || b.category;
        if (catA !== catB) return catA.localeCompare(catB, "bg");
        return a.color_primary.localeCompare(b.color_primary, "bg");
      });

    // Keep selected anchor visible even if it moved to laundry so user sees warning
    const anchorMissingFromList =
      draft.anchor_garment_id && !activeEligible.some((g) => g.id === draft.anchor_garment_id);
    const extraAnchorGarment = anchorMissingFromList
      ? garmentById.get(draft.anchor_garment_id)
      : null;

    const optionsList = [
      `<option value="">— Без котва (свободен подбор) —</option>`,
      ...(extraAnchorGarment
        ? [
            `<option value="${escapeHtml(extraAnchorGarment.id)}" selected>${escapeHtml(
              CATEGORY_LABELS[extraAnchorGarment.category] || extraAnchorGarment.category,
            )} • ${escapeHtml(extraAnchorGarment.color_primary)} (${
              isGarmentInLaundry(normLaundry, extraAnchorGarment.id)
                ? "в коша"
                : escapeHtml(STATUS_LABELS[extraAnchorGarment.status] || extraAnchorGarment.status)
            })</option>`,
          ]
        : []),
      ...activeEligible.map((g) => {
        const catLabel = CATEGORY_LABELS[g.category] || g.category;
        const seasonLabel = SEASON_LABELS[g.season] || g.season;
        const dirtyTag = isGarmentInLaundry(normLaundry, g.id) ? " · В коша" : "";
        const selected = draft.anchor_garment_id === g.id ? "selected" : "";
        return `<option value="${escapeHtml(g.id)}" ${selected}>${escapeHtml(catLabel)} • ${escapeHtml(g.color_primary)} (${escapeHtml(seasonLabel)}${dirtyTag})</option>`;
      }),
    ];

    return optionsList.join("");
  };

  const renderResultsAndLookbookHtml = () => {
    const result = recommendOutfits(
      {
        temp: draft.temp,
        rain_wind: draft.rain_wind,
        occasion: draft.occasion,
        anchor_garment_id: draft.anchor_garment_id,
        exclude_signatures: draft.exclude_signatures,
        max_variants: 3,
        include_laundry: draft.include_laundry,
        now_iso: utcNowIso(),
      },
      garments,
      normLaundry,
    );

    const savedSignatureSet = new Set(normalizedSavedOutfits.map((s) => s.signature));

    const warningsHtml =
      result.warnings.length > 0
        ? `
          <section class="card out-of-profile-card">
            <div class="section-header" style="margin-bottom: 6px;">
              <h3 class="section-title text-surplus">Внимание</h3>
              <span class="pill pill-surplus">${result.warnings.length}</span>
            </div>
            <ul class="verdict-reasons">
              ${result.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}
            </ul>
          </section>
        `
        : "";

    const laundryNoticeHtml =
      !draft.include_laundry && result.laundry_blocked_count > 0
        ? `
          <div class="status-banner outfit-laundry-notice">
            <span>
              <strong>${result.laundry_blocked_count}</strong> подходящи ${
                result.laundry_blocked_count === 1 ? "дреха е" : "дрехи са"
              } в коша за пране.
            </span>
            <button type="button" class="btn" data-outfit-include-laundry="true">
              Включи и дрехите от коша
            </button>
          </div>
        `
        : draft.include_laundry
          ? `
            <div class="status-banner outfit-laundry-notice">
              <span>Включени са и дрехите от коша за пране.</span>
              <button type="button" class="btn" data-outfit-include-laundry="false">
                Скрий коша
              </button>
            </div>
          `
          : "";

    const variantsHtml =
      result.variants.length === 0
        ? `
          <section class="card empty-state action-stack">
            <h3 class="section-title">
              ${
                draft.exclude_signatures.length > 0
                  ? "Показани са всички налични комбинации"
                  : "Няма достатъчно дрехи за комбинация"
              }
            </h3>
            <p class="section-hint">
              ${
                draft.exclude_signatures.length > 0
                  ? "Натисни „Започни отначало“, за да видиш отново най-добрите варианти."
                  : "Добави активни горнища и долнища или включи дрехите от коша за пране."
              }
            </p>
            ${
              draft.exclude_signatures.length > 0
                ? `<button type="button" class="btn btn-blue btn-full" data-outfit-reset-cycle>Започни отначало</button>`
                : ""
            }
          </section>
        `
        : `
          <div class="outfit-variants-list">
            ${result.variants
              .map((variant, idx) => {
                const isAlreadySaved = savedSignatureSet.has(variant.signature);
                const scoreClass =
                  variant.score_pct >= 80
                    ? "pill-optimal"
                    : variant.score_pct >= 65
                      ? "pill-blue"
                      : "pill-surplus";

                return `
                  <article class="card outfit-card" data-variant-index="${idx}">
                    <div class="outfit-card-head">
                      <div>
                        <h3 class="section-title">Вариант #${idx + 1}</h3>
                        <p class="section-hint" style="margin: 2px 0 0;">
                          ${escapeHtml(OCCASION_LABELS[draft.occasion])} • ${escapeHtml(TEMP_LABELS[draft.temp])}${draft.rain_wind ? " • Дъжд/вятър" : ""}
                        </p>
                      </div>
                      <div class="outfit-score-badges">
                        <span class="pill ${scoreClass}">${variant.score_pct}% съвпадение</span>
                        <span class="pill pill-neutral">Цвят: ${variant.harmony_pct}%</span>
                      </div>
                    </div>

                    <div class="outfit-strip" role="list" aria-label="Дрехи във визията">
                      ${variant.slots
                        .map((slot) => {
                          const g = slot.garment;
                          const catLabel = CATEGORY_LABELS[g.category] || g.category;
                          const isAnchor = draft.anchor_garment_id === g.id;
                          const isDirty = isGarmentInLaundry(normLaundry, g.id);

                          return `
                            <div class="outfit-piece ${isAnchor ? "is-anchor" : ""}" role="listitem">
                              <div class="outfit-piece-thumb" data-outfit-thumb="${escapeHtml(g.image_rel_path || "")}">
                                ${PLACEHOLDER_SVG}
                              </div>
                              <div class="outfit-piece-slot">${escapeHtml(slot.slot_label)}</div>
                              <div class="outfit-piece-meta">${escapeHtml(catLabel)}</div>
                              <div class="outfit-piece-color">${escapeHtml(g.color_primary)}</div>
                              ${isAnchor ? `<span class="pill pill-blue outfit-mini-pill">Котва</span>` : ""}
                              ${isDirty ? `<span class="pill pill-laundry outfit-mini-pill">В коша</span>` : ""}
                            </div>
                          `;
                        })
                        .join("")}
                    </div>

                    <ul class="verdict-reasons">
                      ${variant.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}
                    </ul>

                    <div class="outfit-card-actions">
                      <button
                        type="button"
                        class="btn btn-primary"
                        data-wear-variant="${idx}"
                      >
                        Облякох тази визия
                      </button>
                      <button
                        type="button"
                        class="btn ${isAlreadySaved ? "btn-saved-star" : ""}"
                        data-save-variant="${idx}"
                        ${isAlreadySaved ? "disabled" : ""}
                      >
                        ${isAlreadySaved ? "★ Запазена" : "☆ Запази любима"}
                      </button>
                    </div>
                  </article>
                `;
              })
              .join("")}
          </div>

          <div class="outfit-pagination-bar">
            ${
              result.has_more
                ? `<button type="button" class="btn btn-blue btn-full" data-outfit-next-batch>Генерирай други варианти</button>`
                : draft.exclude_signatures.length > 0
                  ? `<button type="button" class="btn btn-full" data-outfit-reset-cycle>Започни отначало</button>`
                  : ""
            }
          </div>
        `;

    const lookbookCardsHtml =
      normalizedSavedOutfits.length === 0
        ? `
          <div class="empty-state" style="padding: 16px 8px;">
            <p class="section-hint" style="margin: 0;">
              Нямаш запазени любими визии. Натисни „☆ Запази любима“ на някоя комбинация по-горе.
            </p>
          </div>
        `
        : `
          <div class="action-stack">
            ${normalizedSavedOutfits
              .map((saved) => {
                const avail = evaluateSavedOutfitAvailability(saved, garments, normLaundry);
                const statusPillClass = avail.is_ready
                  ? "pill-optimal"
                  : avail.inactive_or_missing.length > 0
                    ? "pill-gap"
                    : "pill-surplus";
                const occasionLabel = OCCASION_LABELS[saved.occasion] || saved.occasion;
                const canWear =
                  avail.inactive_or_missing.length === 0 &&
                  avail.clean.length + avail.in_laundry.length > 0;

                return `
                  <article class="lookbook-card">
                    <div class="outfit-card-head">
                      <div>
                        <div class="matrix-cat">${escapeHtml(saved.name)}</div>
                        <div class="matrix-season">${escapeHtml(occasionLabel)} • ${saved.garment_ids.length} дрехи</div>
                      </div>
                      <span class="pill ${statusPillClass}">${escapeHtml(avail.status_label)}</span>
                    </div>

                    <div class="outfit-strip">
                      ${saved.garment_ids
                        .map((id) => {
                          const g = garmentById.get(id) || null;
                          if (!g) {
                            return `
                              <div class="outfit-piece">
                                <div class="outfit-piece-thumb">${PLACEHOLDER_SVG}</div>
                                <div class="outfit-piece-slot">Изтрита</div>
                                <div class="outfit-piece-color">${escapeHtml(id.slice(0, 10))}</div>
                              </div>
                            `;
                          }
                          const catLabel = CATEGORY_LABELS[g.category] || g.category;
                          const isDirty = g.status === "active" && isGarmentInLaundry(normLaundry, g.id);
                          const isInactive = g.status !== "active";

                          return `
                            <div class="outfit-piece">
                              <div class="outfit-piece-thumb" data-outfit-thumb="${escapeHtml(g.image_rel_path || "")}">
                                ${PLACEHOLDER_SVG}
                              </div>
                              <div class="outfit-piece-meta">${escapeHtml(catLabel)}</div>
                              <div class="outfit-piece-color">${escapeHtml(g.color_primary)}</div>
                              ${isDirty ? `<span class="pill pill-laundry outfit-mini-pill">В коша</span>` : ""}
                              ${isInactive ? `<span class="pill pill-gap outfit-mini-pill">${escapeHtml(STATUS_LABELS[g.status] || g.status)}</span>` : ""}
                            </div>
                          `;
                        })
                        .join("")}
                    </div>

                    <div class="outfit-card-actions">
                      <button
                        type="button"
                        class="btn btn-wear"
                        data-wear-saved="${escapeHtml(saved.id)}"
                        ${canWear ? "" : "disabled"}
                      >
                        Облякох тази визия
                      </button>
                      <button
                        type="button"
                        class="btn btn-danger"
                        data-delete-saved="${escapeHtml(saved.id)}"
                      >
                        Изтрий
                      </button>
                    </div>
                  </article>
                `;
              })
              .join("")}
          </div>
        `;

    return {
      result,
      html: `
        ${warningsHtml}
        ${laundryNoticeHtml}
        ${variantsHtml}

        <section class="card action-stack">
          <div class="section-header" style="margin-bottom: 0;">
            <div>
              <h2 class="section-title">Любими визии (Lookbook)</h2>
              <p class="section-hint">Запазени локално офлайн с проверка за коша за пране</p>
            </div>
            <span class="pill pill-neutral">${normalizedSavedOutfits.length} бр.</span>
          </div>
          ${lookbookCardsHtml}
        </section>
      `,
    };
  };

  let latestResult = null;

  const wireDynamicResultEvents = (scopeEl) => {
    scopeEl.querySelectorAll("[data-outfit-include-laundry]").forEach((btn) => {
      btn.addEventListener("click", () => {
        draft.include_laundry = btn.getAttribute("data-outfit-include-laundry") === "true";
        draft.exclude_signatures = [];
        syncDraft();
        paint();
      });
    });

    scopeEl.querySelectorAll("[data-wear-variant]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const idx = Number(btn.getAttribute("data-wear-variant"));
        if (!latestResult || !latestResult.variants[idx]) return;
        const variant = latestResult.variants[idx];
        await wearWholeOutfit(
          variant.slots.map((s) => s.garment),
          `Вариант #${idx + 1}`,
        );
      });
    });

    scopeEl.querySelectorAll("[data-save-variant]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const idx = Number(btn.getAttribute("data-save-variant"));
        if (!latestResult || !latestResult.variants[idx]) return;
        const variant = latestResult.variants[idx];
        const garmentIds = variant.slots.map((s) => s.garment.id);
        const topSlot = variant.slots.find((s) => s.slot_key === "base_top");
        const bottomSlot = variant.slots.find((s) => s.slot_key === "bottom");
        const defaultName =
          topSlot && bottomSlot
            ? `${OCCASION_LABELS[draft.occasion]}: ${topSlot.garment.color_primary} + ${bottomSlot.garment.color_primary}`
            : `${OCCASION_LABELS[draft.occasion]} визия`;

        try {
          const entry = createSavedOutfit({
            name: defaultName,
            occasion: draft.occasion,
            garmentIds,
            nowIso: utcNowIso(),
          });
          const existing = normalizeSavedOutfitsList(await dbApi.getMeta(SAVED_OUTFITS_META_KEY));
          if (existing.some((item) => item.signature === entry.signature)) {
            actions.showToast("Тази визия вече е в любими.", "info");
            return;
          }
          const nextSaved = [entry, ...existing];
          await dbApi.setMeta(SAVED_OUTFITS_META_KEY, nextSaved);
          await actions.reloadData({
            toast: `Запазена в Lookbook: „${entry.name}“.`,
            toastType: "success",
          });
        } catch (err) {
          actions.showToast(`Грешка при запазване на визия: ${err.message}`, "error");
        }
      });
    });

    const nextBatchBtn = scopeEl.querySelector("[data-outfit-next-batch]");
    if (nextBatchBtn) {
      nextBatchBtn.addEventListener("click", () => {
        if (latestResult && latestResult.variants.length > 0) {
          const nextExcludes = new Set(draft.exclude_signatures);
          for (const v of latestResult.variants) {
            nextExcludes.add(v.signature);
          }
          draft.exclude_signatures = Array.from(nextExcludes);
          syncDraft();
          refreshResultsOnly();
        }
      });
    }

    const resetCycleBtn = scopeEl.querySelector("[data-outfit-reset-cycle]");
    if (resetCycleBtn) {
      resetCycleBtn.addEventListener("click", () => {
        draft.exclude_signatures = [];
        syncDraft();
        refreshResultsOnly();
      });
    }

    scopeEl.querySelectorAll("[data-wear-saved]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const savedId = btn.getAttribute("data-wear-saved");
        const saved = normalizedSavedOutfits.find((item) => item.id === savedId);
        if (!saved) return;
        const outfitGarments = saved.garment_ids
          .map((id) => garmentById.get(id))
          .filter((g) => g && g.status === "active");
        await wearWholeOutfit(outfitGarments, saved.name);
      });
    });

    scopeEl.querySelectorAll("[data-delete-saved]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const savedId = btn.getAttribute("data-delete-saved");
        if (!savedId) return;
        try {
          const existing = normalizeSavedOutfitsList(await dbApi.getMeta(SAVED_OUTFITS_META_KEY));
          const nextSaved = existing.filter((item) => item.id !== savedId);
          await dbApi.setMeta(SAVED_OUTFITS_META_KEY, nextSaved);
          await actions.reloadData({
            toast: "Визията е премахната от Lookbook.",
            toastType: "info",
          });
        } catch (err) {
          actions.showToast(`Грешка при изтриване на визия: ${err.message}`, "error");
        }
      });
    });
  };

  const refreshResultsOnly = () => {
    const resultRoot = container.querySelector("#outfit-result-root");
    if (!resultRoot) return;
    revokeAllUrls();
    const rendered = renderResultsAndLookbookHtml();
    latestResult = rendered.result;
    resultRoot.innerHTML = rendered.html;
    wireDynamicResultEvents(resultRoot);
    hydrateThumbs(resultRoot);
  };

  const paint = () => {
    revokeAllUrls();
    const rendered = renderResultsAndLookbookHtml();
    latestResult = rendered.result;

    container.innerHTML = `
      ${headerHtml}
      ${renderLaundryBannerHtml(normLaundry, garments)}

      <section class="card action-stack">
        <div class="section-header" style="margin-bottom: 0;">
          <div>
            <h2 class="section-title">Дневен съветник за визии</h2>
            <p class="section-hint">Избери време, повод и опционална котва — 100% офлайн</p>
          </div>
        </div>

        <div>
          <div class="chip-group-label">Температура</div>
          <div class="tap-grid tap-grid-3">
            ${VALID_TEMPS.map(
              (temp) => `
                <button
                  type="button"
                  class="tap-option ${draft.temp === temp ? "selected" : ""}"
                  data-outfit-temp="${escapeHtml(temp)}"
                >
                  ${escapeHtml(TEMP_LABELS[temp])}
                </button>
              `,
            ).join("")}
          </div>
        </div>

        <label class="toggle-row">
          <span>
            <strong>Дъжд / Вятър</strong>
            <span class="section-hint" style="display:block; margin: 2px 0 0;">
              Добавя връхна дреха и предпочита затворени обувки
            </span>
          </span>
          <input
            id="outfit-rain-toggle"
            type="checkbox"
            class="toggle-checkbox"
            ${draft.rain_wind ? "checked" : ""}
          >
        </label>

        <div>
          <div class="chip-group-label">Повод</div>
          <div class="tap-grid">
            ${VALID_OCCASIONS.map(
              (occ) => `
                <button
                  type="button"
                  class="tap-option ${draft.occasion === occ ? "selected" : ""}"
                  data-outfit-occasion="${escapeHtml(occ)}"
                >
                  ${escapeHtml(OCCASION_LABELS[occ])}
                </button>
              `,
            ).join("")}
          </div>
        </div>

        <div class="action-stack" style="gap: 8px;">
          <label class="form-field">
            <span class="form-label">Котва (по желание): Облечи ме около…</span>
            <select id="outfit-anchor-select" class="select-input">
              ${renderAnchorSelectOptionsHtml()}
            </select>
          </label>
          ${
            draft.anchor_garment_id
              ? `<button type="button" class="btn" id="outfit-clear-anchor-btn">Изчисти котва</button>`
              : ""
          }
        </div>
      </section>

      <div id="outfit-result-root" class="action-stack">
        ${rendered.html}
      </div>
    `;

    // Wire laundry modal button
    const laundryBtn = container.querySelector('[data-action="open-laundry-modal"]');
    if (laundryBtn) {
      laundryBtn.addEventListener("click", () => {
        activeModalClose = openLaundryModal({
          garments,
          laundryState: normLaundry,
          dbApi,
          modalRoot,
          actions,
        });
      });
    }

    // Wire segmented header switch inside paint() if re-painted after include_laundry toggle
    container.querySelectorAll("[data-inventory-subview]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextSubView = btn.getAttribute("data-inventory-subview");
        if (nextSubView && nextSubView !== "outfits") {
          actions.setInventorySubView(nextSubView);
        }
      });
    });

    // Wire temp chips
    container.querySelectorAll("[data-outfit-temp]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextTemp = btn.getAttribute("data-outfit-temp");
        if (!nextTemp || nextTemp === draft.temp) return;
        draft.temp = nextTemp;
        draft.exclude_signatures = [];
        syncDraft();
        container
          .querySelectorAll("[data-outfit-temp]")
          .forEach((el) => el.classList.toggle("selected", el === btn));
        refreshResultsOnly();
      });
    });

    // Wire rain/wind toggle
    const rainToggle = container.querySelector("#outfit-rain-toggle");
    if (rainToggle) {
      rainToggle.addEventListener("change", (event) => {
        draft.rain_wind = Boolean(event.target.checked);
        draft.exclude_signatures = [];
        syncDraft();
        refreshResultsOnly();
      });
    }

    // Wire occasion chips
    container.querySelectorAll("[data-outfit-occasion]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextOcc = btn.getAttribute("data-outfit-occasion");
        if (!nextOcc || nextOcc === draft.occasion) return;
        draft.occasion = nextOcc;
        draft.exclude_signatures = [];
        syncDraft();
        container
          .querySelectorAll("[data-outfit-occasion]")
          .forEach((el) => el.classList.toggle("selected", el === btn));
        refreshResultsOnly();
      });
    });

    // Wire anchor select & clear button
    const anchorSelect = container.querySelector("#outfit-anchor-select");
    if (anchorSelect) {
      anchorSelect.addEventListener("change", (event) => {
        const val = String(event.target.value || "").trim();
        draft.anchor_garment_id = val || null;
        draft.exclude_signatures = [];
        syncDraft();
        paint();
      });
    }

    const clearAnchorBtn = container.querySelector("#outfit-clear-anchor-btn");
    if (clearAnchorBtn) {
      clearAnchorBtn.addEventListener("click", () => {
        draft.anchor_garment_id = null;
        draft.exclude_signatures = [];
        syncDraft();
        paint();
      });
    }

    const resultRoot = container.querySelector("#outfit-result-root");
    if (resultRoot) {
      wireDynamicResultEvents(resultRoot);
      hydrateThumbs(resultRoot);
    }
  };

  paint();
  return cleanup;
}
