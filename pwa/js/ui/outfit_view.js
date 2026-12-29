/**
 * Daily Outfit Advisor + Manual Builder + Anatomical Mannequin Studio + Lookbook Sub-View
 * (inside "Гардероб" tab -> [Инвентар] | [Визии] | [Раница]):
 *   - Internal mode toggle: [Авто-съветник] | [Сглоби ръчно]
 *   - Anatomical Mannequin Studio with Светло/Тъмно студио, Със/Без яке, Tap-to-Swap, and Share Card
 *   - 2-second morning control panel: Temp (3 chips), Rain/Wind toggle, Occasion (4 chips), Anchor selector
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
  MANNEQUIN_SLOT_ORDER,
  SLOT_CATEGORIES,
  STUDIO_THEME_META_KEY,
  buildMannequinLayout,
  normalizeStudioTheme,
  scoreManualOutfit,
  slotsFromGarments,
  swapGarmentInSlots,
} from "../mannequin.js";
import {
  OCCASION_LABELS,
  SAVED_OUTFITS_META_KEY,
  SLOT_LABELS,
  TEMP_LABELS,
  VALID_OCCASIONS,
  VALID_TEMPS,
  createSavedOutfit,
  evaluateSavedOutfitAvailability,
  recommendOutfits,
} from "../outfit_advisor.js";
import { CATEGORY_LABELS, SEASON_LABELS, STATUS_LABELS, utcNowIso } from "../schema.js";
import {
  mountMannequinStage,
  renderCategorySilhouetteSvg,
  shareOrDownloadMannequinCard,
} from "./mannequin_view.js";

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

const MANUAL_SLOT_LABELS = Object.freeze({
  base_top: "Горнище",
  mid_layer: "Среден слой (по желание)",
  outerwear: "Връхна дреха (по желание)",
  bottom: "Долнище",
  shoes: "Обувки",
});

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

    modalRoot.querySelector("[data-modal-close]").addEventListener("click", () => closeModal(), {
      signal,
    });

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

function createEmptyManualSlots() {
  return {
    base_top: null,
    mid_layer: null,
    outerwear: null,
    bottom: null,
    shoes: null,
  };
}

/**
 * Render the Daily Outfit Advisor + Manual Builder + Anatomical Mannequin Studio + Lookbook sub-view.
 */
export function renderOutfitView(
  container,
  {
    headerHtml = "",
    garments,
    meta = {},
    laundryState,
    savedOutfits = [],
    outfitDraft,
    dbApi,
    modalRoot,
    actions,
  },
) {
  const activeObjectUrls = new Set();
  let mountedMannequins = [];
  let disposed = false;
  let activeModalClose = null;

  let studioTheme = normalizeStudioTheme(meta && meta[STUDIO_THEME_META_KEY]);

  const destroyMannequins = () => {
    for (const ctrl of mountedMannequins) {
      if (ctrl && typeof ctrl.destroy === "function") {
        ctrl.destroy();
      }
    }
    mountedMannequins = [];
  };

  const revokeAllUrls = () => {
    destroyMannequins();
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
  const activeGarments = garments.filter((g) => g && g.status === "active");

  const rawManualSlots =
    outfitDraft && outfitDraft.manual_slots && typeof outfitDraft.manual_slots === "object"
      ? outfitDraft.manual_slots
      : {};
  const validatedManualSlots = createEmptyManualSlots();
  for (const key of MANNEQUIN_SLOT_ORDER) {
    const gid = rawManualSlots[key];
    if (typeof gid === "string" && garmentById.has(gid) && garmentById.get(gid).status === "active") {
      validatedManualSlots[key] = gid;
    }
  }

  const draft = {
    mode: outfitDraft && outfitDraft.mode === "manual" ? "manual" : "advisor",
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
    manual_slots: validatedManualSlots,
  };

  const syncDraft = () => {
    if (actions && typeof actions.updateOutfitDraft === "function") {
      actions.updateOutfitDraft({
        ...draft,
        exclude_signatures: [...draft.exclude_signatures],
        manual_slots: { ...draft.manual_slots },
      });
    }
  };

  const seedManualSlotsIfEmpty = () => {
    const hasAny = MANNEQUIN_SLOT_ORDER.some((key) => Boolean(draft.manual_slots[key]));
    if (hasAny) return;
    const pickFirst = (slotKey) => {
      const allowed = SLOT_CATEGORIES[slotKey];
      const clean = activeGarments.find(
        (g) => allowed.includes(g.category) && !isGarmentInLaundry(normLaundry, g.id),
      );
      if (clean) return clean.id;
      const any = activeGarments.find((g) => allowed.includes(g.category));
      return any ? any.id : null;
    };
    draft.manual_slots.base_top = pickFirst("base_top");
    draft.manual_slots.bottom = pickFirst("bottom");
    draft.manual_slots.shoes = pickFirst("shoes");
    syncDraft();
  };

  const getManualSlotArray = () => {
    const list = [];
    for (const key of MANNEQUIN_SLOT_ORDER) {
      const gid = draft.manual_slots[key];
      if (!gid) continue;
      const g = garmentById.get(gid);
      if (!g || g.status !== "active") continue;
      list.push({
        slot_key: key,
        slot_label: SLOT_LABELS[key] || key,
        garment: g,
      });
    }
    return list;
  };

  const handleStudioThemeChange = async (nextTheme) => {
    studioTheme = normalizeStudioTheme(nextTheme);
    if (meta && typeof meta === "object") {
      meta[STUDIO_THEME_META_KEY] = studioTheme;
    }
    for (const ctrl of mountedMannequins) {
      if (ctrl && typeof ctrl.update === "function") {
        ctrl.update({ studioTheme });
      }
    }
    if (dbApi && typeof dbApi.setMeta === "function") {
      try {
        await dbApi.setMeta(STUDIO_THEME_META_KEY, studioTheme);
      } catch (err) {
        console.warn("Failed to persist studio_theme preference:", err);
      }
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

  const handleShareCard = async ({ slots, showOuterwear, title, subtitle, harmonyPct, slug }) => {
    try {
      const layout = buildMannequinLayout(slots, { showOuterwear });
      const res = await shareOrDownloadMannequinCard({
        layout,
        dbApi,
        studioTheme,
        metaInfo: { title, subtitle, harmonyPct },
        filename: `wardrobe-${slug || "outfit"}.png`,
      });
      if (res.method === "shared") {
        actions.showToast("Картичката е споделена!", "success");
      } else if (res.method === "downloaded") {
        actions.showToast("Картичката е свалена като изображение.", "success");
      }
    } catch (err) {
      actions.showToast(`Грешка при споделяне на картичка: ${err.message}`, "error");
    }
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

  const saveOutfitToLookbook = async (slots, occasionKey) => {
    const garmentIds = slots.map((s) => s.garment.id);
    if (garmentIds.length === 0) {
      actions.showToast("Добави поне 1 дреха, за да запазиш визия.", "warn");
      return;
    }
    const topSlot = slots.find((s) => s.slot_key === "base_top" || s.slot_key === "mid_layer");
    const bottomSlot = slots.find((s) => s.slot_key === "bottom");
    const defaultName =
      topSlot && bottomSlot
        ? `${OCCASION_LABELS[occasionKey]}: ${topSlot.garment.color_primary} + ${bottomSlot.garment.color_primary}`
        : `${OCCASION_LABELS[occasionKey]} визия`;

    try {
      const entry = createSavedOutfit({
        name: defaultName,
        occasion: occasionKey,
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

  const renderLookbookSectionHtml = () => {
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
                const missingNotice =
                  avail.inactive_or_missing.length > 0
                    ? `<p class="section-hint text-gap" style="margin: 0;">${escapeHtml(avail.status_label)}</p>`
                    : "";

                return `
                  <article class="lookbook-card">
                    <div class="outfit-card-head">
                      <div>
                        <div class="matrix-cat">${escapeHtml(saved.name)}</div>
                        <div class="matrix-season">${escapeHtml(occasionLabel)} • ${saved.garment_ids.length} дрехи</div>
                      </div>
                      <span class="pill ${statusPillClass}">${escapeHtml(avail.status_label)}</span>
                    </div>

                    ${missingNotice}
                    <div class="mannequin-mount" data-lookbook-mannequin="${escapeHtml(saved.id)}"></div>

                    <div class="outfit-card-actions-3">
                      <button
                        type="button"
                        class="btn btn-wear"
                        data-wear-saved="${escapeHtml(saved.id)}"
                        ${canWear ? "" : "disabled"}
                      >
                        Облякох
                      </button>
                      <button
                        type="button"
                        class="btn"
                        data-share-saved="${escapeHtml(saved.id)}"
                      >
                        Сподели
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

    return `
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
    `;
  };

  let latestResult = null;
  let liveVariants = [];
  const variantMannequins = new Map();
  const lookbookMannequins = new Map();
  let manualMannequinCtrl = null;

  const mountLookbookMannequins = (scopeEl) => {
    for (const saved of normalizedSavedOutfits) {
      const mountEl = scopeEl.querySelector(`[data-lookbook-mannequin="${CSS.escape(saved.id)}"]`);
      if (!mountEl) continue;
      const presentGarments = saved.garment_ids
        .map((id) => garmentById.get(id))
        .filter((g) => g && g.status === "active");
      const slots = slotsFromGarments(presentGarments);
      const scored = scoreManualOutfit(slots, utcNowIso());
      const ctrl = mountMannequinStage(mountEl, {
        slots,
        studioTheme,
        showOuterwear: true,
        harmonyPct: slots.length > 0 ? scored.harmony_pct : null,
        interactiveSwap: false,
        garments,
        laundryState: normLaundry,
        dbApi,
        onThemeChange: handleStudioThemeChange,
      });
      mountedMannequins.push(ctrl);
      lookbookMannequins.set(saved.id, { ctrl, slots, scored });
    }
  };

  const renderAdvisorResultsHtml = () => {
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

    liveVariants = result.variants.map((v) => ({
      ...v,
      slots: v.slots.map((s) => ({ ...s })),
      reasons: [...v.reasons],
    }));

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
      liveVariants.length === 0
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
            ${liveVariants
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
                      <div class="outfit-score-badges" data-variant-badges="${idx}">
                        <span class="pill ${scoreClass}">${variant.score_pct}% съвпадение</span>
                        <span class="pill pill-neutral">Цвят: ${variant.harmony_pct}%</span>
                      </div>
                    </div>

                    <div class="mannequin-mount" data-variant-mannequin="${idx}"></div>

                    <p class="section-hint" style="margin: 0; font-size: 0.78rem;">
                      Тапни върху която и да е дреха на манекена за моментална смяна (Tap-to-Swap).
                    </p>

                    <ul class="verdict-reasons" data-variant-reasons="${idx}">
                      ${variant.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}
                    </ul>

                    <div class="outfit-card-actions-3">
                      <button
                        type="button"
                        class="btn btn-primary"
                        data-wear-variant="${idx}"
                      >
                        Облякох
                      </button>
                      <button
                        type="button"
                        class="btn ${isAlreadySaved ? "btn-saved-star" : ""}"
                        data-save-variant="${idx}"
                        ${isAlreadySaved ? "disabled" : ""}
                      >
                        ${isAlreadySaved ? "★ Запазена" : "☆ Запази"}
                      </button>
                      <button
                        type="button"
                        class="btn"
                        data-share-variant="${idx}"
                      >
                        Сподели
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

    return {
      result,
      html: `
        ${warningsHtml}
        ${laundryNoticeHtml}
        ${variantsHtml}
        ${renderLookbookSectionHtml()}
      `,
    };
  };

  const updateAdvisorVariantCardLive = (scopeEl, idx) => {
    const variant = liveVariants[idx];
    if (!variant) return;

    const badgesEl = scopeEl.querySelector(`[data-variant-badges="${idx}"]`);
    if (badgesEl) {
      const scoreClass =
        variant.score_pct >= 80
          ? "pill-optimal"
          : variant.score_pct >= 65
            ? "pill-blue"
            : "pill-surplus";
      badgesEl.innerHTML = `
        <span class="pill ${scoreClass}">${variant.score_pct}% съвпадение</span>
        <span class="pill pill-neutral">Цвят: ${variant.harmony_pct}%</span>
      `;
    }

    const reasonsEl = scopeEl.querySelector(`[data-variant-reasons="${idx}"]`);
    if (reasonsEl) {
      reasonsEl.innerHTML = variant.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("");
    }

    const saveBtn = scopeEl.querySelector(`[data-save-variant="${idx}"]`);
    if (saveBtn) {
      const savedSignatureSet = new Set(normalizedSavedOutfits.map((s) => s.signature));
      const isAlreadySaved = savedSignatureSet.has(variant.signature);
      saveBtn.disabled = isAlreadySaved;
      saveBtn.classList.toggle("btn-saved-star", isAlreadySaved);
      saveBtn.textContent = isAlreadySaved ? "★ Запазена" : "☆ Запази";
    }

    const ctrl = variantMannequins.get(idx);
    if (ctrl) {
      ctrl.update({
        slots: variant.slots,
        harmonyPct: variant.harmony_pct,
        studioTheme,
      });
    }
  };

  const wireLookbookEvents = (scopeEl) => {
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

    scopeEl.querySelectorAll("[data-share-saved]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const savedId = btn.getAttribute("data-share-saved");
        const saved = normalizedSavedOutfits.find((item) => item.id === savedId);
        const info = lookbookMannequins.get(savedId);
        if (!saved || !info) return;
        await handleShareCard({
          slots: info.slots,
          showOuterwear: info.ctrl.getShowOuterwear(),
          title: saved.name,
          subtitle: OCCASION_LABELS[saved.occasion] || saved.occasion,
          harmonyPct: info.scored.harmony_pct,
          slug: saved.id.slice(0, 18),
        });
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

  const wireAdvisorResultEvents = (scopeEl) => {
    variantMannequins.clear();
    lookbookMannequins.clear();

    const lockedSet = draft.anchor_garment_id ? new Set([draft.anchor_garment_id]) : new Set();

    liveVariants.forEach((variant, idx) => {
      const mountEl = scopeEl.querySelector(`[data-variant-mannequin="${idx}"]`);
      if (!mountEl) return;
      const ctrl = mountMannequinStage(mountEl, {
        slots: variant.slots,
        studioTheme,
        showOuterwear: true,
        harmonyPct: variant.harmony_pct,
        interactiveSwap: true,
        lockedGarmentIds: lockedSet,
        garments,
        laundryState: normLaundry,
        includeLaundry: draft.include_laundry,
        dbApi,
        onThemeChange: handleStudioThemeChange,
        onSwapGarment: (slotKey, nextGarment) => {
          const current = liveVariants[idx];
          if (!current) return;
          const swapped = swapGarmentInSlots(current.slots, slotKey, nextGarment, utcNowIso());
          liveVariants[idx] = {
            ...current,
            slots: swapped.slots,
            signature: swapped.signature,
            harmony_pct: swapped.harmony_pct,
            score_pct: swapped.score_pct,
            reasons: swapped.reasons,
          };
          updateAdvisorVariantCardLive(scopeEl, idx);
        },
      });
      mountedMannequins.push(ctrl);
      variantMannequins.set(idx, ctrl);
    });

    mountLookbookMannequins(scopeEl);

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
        const variant = liveVariants[idx];
        if (!variant) return;
        await wearWholeOutfit(
          variant.slots.map((s) => s.garment),
          `Вариант #${idx + 1}`,
        );
      });
    });

    scopeEl.querySelectorAll("[data-save-variant]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const idx = Number(btn.getAttribute("data-save-variant"));
        const variant = liveVariants[idx];
        if (!variant) return;
        await saveOutfitToLookbook(variant.slots, draft.occasion);
      });
    });

    scopeEl.querySelectorAll("[data-share-variant]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const idx = Number(btn.getAttribute("data-share-variant"));
        const variant = liveVariants[idx];
        const ctrl = variantMannequins.get(idx);
        if (!variant || !ctrl) return;
        await handleShareCard({
          slots: variant.slots,
          showOuterwear: ctrl.getShowOuterwear(),
          title: `Вариант #${idx + 1} • ${OCCASION_LABELS[draft.occasion]}`,
          subtitle: TEMP_LABELS[draft.temp],
          harmonyPct: variant.harmony_pct,
          slug: `variant-${idx + 1}`,
        });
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
          refreshAdvisorResultsOnly();
        }
      });
    }

    const resetCycleBtn = scopeEl.querySelector("[data-outfit-reset-cycle]");
    if (resetCycleBtn) {
      resetCycleBtn.addEventListener("click", () => {
        draft.exclude_signatures = [];
        syncDraft();
        refreshAdvisorResultsOnly();
      });
    }

    wireLookbookEvents(scopeEl);
  };

  const refreshAdvisorResultsOnly = () => {
    const resultRoot = container.querySelector("#outfit-result-root");
    if (!resultRoot) return;
    revokeAllUrls();
    const rendered = renderAdvisorResultsHtml();
    latestResult = rendered.result;
    resultRoot.innerHTML = rendered.html;
    wireAdvisorResultEvents(resultRoot);
    hydrateThumbs(resultRoot);
  };

  const refreshManualScoreAndMannequin = () => {
    const slots = getManualSlotArray();
    const scored = scoreManualOutfit(slots, utcNowIso());
    const scoreBadgesEl = container.querySelector("#manual-score-badges");
    if (scoreBadgesEl) {
      const scoreClass =
        scored.harmony_pct >= 80
          ? "pill-optimal"
          : scored.harmony_pct >= 65
            ? "pill-blue"
            : "pill-surplus";
      scoreBadgesEl.innerHTML = `
        <span class="pill ${scoreClass}">${scored.harmony_pct}% цвят</span>
        <span class="pill ${scored.isComplete ? "pill-optimal" : "pill-neutral"}">
          ${scored.isComplete ? "Пълна визия" : "Непълна"}
        </span>
      `;
    }

    const reasonsEl = container.querySelector("#manual-score-reasons");
    if (reasonsEl) {
      reasonsEl.innerHTML = scored.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("");
    }

    const wearBtn = container.querySelector("[data-manual-wear]");
    if (wearBtn) wearBtn.disabled = slots.length === 0;
    const saveBtn = container.querySelector("[data-manual-save]");
    if (saveBtn) {
      const savedSignatureSet = new Set(normalizedSavedOutfits.map((s) => s.signature));
      const alreadySaved = slots.length > 0 && savedSignatureSet.has(scored.signature);
      saveBtn.disabled = slots.length === 0 || alreadySaved;
      saveBtn.classList.toggle("btn-saved-star", alreadySaved);
      saveBtn.textContent = alreadySaved ? "★ Запазена" : "☆ Запази";
    }
    const shareBtn = container.querySelector("[data-manual-share]");
    if (shareBtn) shareBtn.disabled = slots.length === 0;

    if (manualMannequinCtrl) {
      manualMannequinCtrl.update({
        slots,
        harmonyPct: slots.length > 0 ? scored.harmony_pct : null,
        studioTheme,
      });
    }

    // Highlight selected chips
    for (const key of MANNEQUIN_SLOT_ORDER) {
      const selectedId = draft.manual_slots[key] || "";
      container.querySelectorAll(`[data-manual-slot="${key}"]`).forEach((btn) => {
        const gid = btn.getAttribute("data-manual-gid") || "";
        btn.classList.toggle("selected", gid === selectedId);
      });
    }
  };

  const renderModeSwitchHtml = () => `
    <div class="segmented-control outfit-mode-switch" role="tablist" aria-label="Режим на Визии">
      <button
        type="button"
        role="tab"
        class="segmented-btn ${draft.mode === "advisor" ? "active" : ""}"
        data-outfit-mode="advisor"
        aria-selected="${draft.mode === "advisor" ? "true" : "false"}"
      >
        Авто-съветник
      </button>
      <button
        type="button"
        role="tab"
        class="segmented-btn ${draft.mode === "manual" ? "active" : ""}"
        data-outfit-mode="manual"
        aria-selected="${draft.mode === "manual" ? "true" : "false"}"
      >
        Сглоби ръчно
      </button>
    </div>
  `;

  const paintManualMode = () => {
    seedManualSlotsIfEmpty();
    const initialSlots = getManualSlotArray();
    const scored = scoreManualOutfit(initialSlots, utcNowIso());
    const savedSignatureSet = new Set(normalizedSavedOutfits.map((s) => s.signature));
    const alreadySaved = initialSlots.length > 0 && savedSignatureSet.has(scored.signature);

    const stripsHtml = MANNEQUIN_SLOT_ORDER.map((slotKey) => {
      const allowed = SLOT_CATEGORIES[slotKey];
      const slotGarments = activeGarments
        .filter((g) => allowed.includes(g.category))
        .sort((a, b) => {
          const dirtyA = isGarmentInLaundry(normLaundry, a.id) ? 1 : 0;
          const dirtyB = isGarmentInLaundry(normLaundry, b.id) ? 1 : 0;
          if (dirtyA !== dirtyB) return dirtyA - dirtyB;
          return a.color_primary.localeCompare(b.color_primary, "bg");
        });
      const currentId = draft.manual_slots[slotKey] || "";

      return `
        <div class="manual-slot-group">
          <div class="chip-group-label">${escapeHtml(MANUAL_SLOT_LABELS[slotKey])} (${slotGarments.length})</div>
          <div class="manual-slot-scroll">
            <button
              type="button"
              class="manual-slot-chip manual-slot-chip--none ${currentId === "" ? "selected" : ""}"
              data-manual-slot="${escapeHtml(slotKey)}"
              data-manual-gid=""
            >
              — Без —
            </button>
            ${slotGarments
              .map((g) => {
                const isDirty = isGarmentInLaundry(normLaundry, g.id);
                const isSelected = currentId === g.id;
                return `
                  <button
                    type="button"
                    class="manual-slot-chip ${isSelected ? "selected" : ""}"
                    data-manual-slot="${escapeHtml(slotKey)}"
                    data-manual-gid="${escapeHtml(g.id)}"
                  >
                    <span class="manual-slot-thumb" data-outfit-thumb="${escapeHtml(g.image_rel_path || "")}">
                      ${renderCategorySilhouetteSvg(g.category, g.color_primary)}
                    </span>
                    <span class="manual-slot-color">${escapeHtml(g.color_primary)}</span>
                    ${isDirty ? `<span class="mannequin-pill mannequin-pill--laundry">В коша</span>` : ""}
                  </button>
                `;
              })
              .join("")}
          </div>
        </div>
      `;
    }).join("");

    container.innerHTML = `
      ${headerHtml}
      ${renderLaundryBannerHtml(normLaundry, garments)}
      ${renderModeSwitchHtml()}

      <section class="card action-stack">
        <div class="outfit-card-head">
          <div>
            <h2 class="section-title">Ръчен конструктор на визии</h2>
            <p class="section-hint">Избери дрехи по слотове или тапни върху манекена за смяна</p>
          </div>
          <div class="outfit-score-badges" id="manual-score-badges">
            <span class="pill ${scored.harmony_pct >= 80 ? "pill-optimal" : scored.harmony_pct >= 65 ? "pill-blue" : "pill-surplus"}">${scored.harmony_pct}% цвят</span>
            <span class="pill ${scored.isComplete ? "pill-optimal" : "pill-neutral"}">
              ${scored.isComplete ? "Пълна визия" : "Непълна"}
            </span>
          </div>
        </div>

        <div id="manual-mannequin-mount"></div>

        <ul class="verdict-reasons" id="manual-score-reasons">
          ${scored.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}
        </ul>

        <div class="outfit-card-actions-3">
          <button type="button" class="btn btn-primary" data-manual-wear ${initialSlots.length === 0 ? "disabled" : ""}>
            Облякох
          </button>
          <button type="button" class="btn ${alreadySaved ? "btn-saved-star" : ""}" data-manual-save ${initialSlots.length === 0 || alreadySaved ? "disabled" : ""}>
            ${alreadySaved ? "★ Запазена" : "☆ Запази"}
          </button>
          <button type="button" class="btn" data-manual-share ${initialSlots.length === 0 ? "disabled" : ""}>
            Сподели
          </button>
        </div>
      </section>

      <section class="card action-stack">
        <div class="section-header" style="margin-bottom: 0;">
          <h3 class="section-title">Гардероб по слотове</h3>
          <button type="button" class="btn" data-manual-clear style="padding: 6px 12px; font-size: 0.8rem;">
            Изчисти
          </button>
        </div>
        ${stripsHtml}
      </section>

      <div id="manual-lookbook-root" class="action-stack">
        ${renderLookbookSectionHtml()}
      </div>
    `;

    const manualMount = container.querySelector("#manual-mannequin-mount");
    if (manualMount) {
      manualMannequinCtrl = mountMannequinStage(manualMount, {
        slots: initialSlots,
        studioTheme,
        showOuterwear: true,
        harmonyPct: initialSlots.length > 0 ? scored.harmony_pct : null,
        interactiveSwap: true,
        garments,
        laundryState: normLaundry,
        includeLaundry: false,
        dbApi,
        onThemeChange: handleStudioThemeChange,
        onSwapGarment: (slotKey, nextGarment) => {
          if (MANNEQUIN_SLOT_ORDER.includes(slotKey) && nextGarment) {
            draft.manual_slots[slotKey] = nextGarment.id;
            syncDraft();
            refreshManualScoreAndMannequin();
          }
        },
      });
      mountedMannequins.push(manualMannequinCtrl);
    }

    container.querySelectorAll("[data-manual-slot]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const slotKey = btn.getAttribute("data-manual-slot");
        const gid = btn.getAttribute("data-manual-gid") || null;
        if (!slotKey || !MANNEQUIN_SLOT_ORDER.includes(slotKey)) return;
        draft.manual_slots[slotKey] = gid;
        syncDraft();
        refreshManualScoreAndMannequin();
      });
    });

    const clearBtn = container.querySelector("[data-manual-clear]");
    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        draft.manual_slots = createEmptyManualSlots();
        syncDraft();
        refreshManualScoreAndMannequin();
      });
    }

    const wearBtn = container.querySelector("[data-manual-wear]");
    if (wearBtn) {
      wearBtn.addEventListener("click", async () => {
        const slots = getManualSlotArray();
        await wearWholeOutfit(
          slots.map((s) => s.garment),
          "Ръчна визия",
        );
      });
    }

    const saveBtn = container.querySelector("[data-manual-save]");
    if (saveBtn) {
      saveBtn.addEventListener("click", async () => {
        await saveOutfitToLookbook(getManualSlotArray(), draft.occasion);
      });
    }

    const shareBtn = container.querySelector("[data-manual-share]");
    if (shareBtn) {
      shareBtn.addEventListener("click", async () => {
        const slots = getManualSlotArray();
        if (slots.length === 0 || !manualMannequinCtrl) return;
        const sc = scoreManualOutfit(slots, utcNowIso());
        await handleShareCard({
          slots,
          showOuterwear: manualMannequinCtrl.getShowOuterwear(),
          title: "Моята ръчна визия",
          subtitle: OCCASION_LABELS[draft.occasion],
          harmonyPct: sc.harmony_pct,
          slug: "manual-outfit",
        });
      });
    }

    const lookbookRoot = container.querySelector("#manual-lookbook-root");
    if (lookbookRoot) {
      lookbookMannequins.clear();
      mountLookbookMannequins(lookbookRoot);
      wireLookbookEvents(lookbookRoot);
    }

    hydrateThumbs(container);
  };

  const wireCommonHeaderEvents = () => {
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

    container.querySelectorAll("[data-inventory-subview]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextSubView = btn.getAttribute("data-inventory-subview");
        if (nextSubView && nextSubView !== "outfits") {
          actions.setInventorySubView(nextSubView);
        }
      });
    });

    container.querySelectorAll("[data-outfit-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextMode = btn.getAttribute("data-outfit-mode");
        if (!nextMode || nextMode === draft.mode) return;
        draft.mode = nextMode === "manual" ? "manual" : "advisor";
        syncDraft();
        paint();
      });
    });
  };

  const paint = () => {
    revokeAllUrls();
    manualMannequinCtrl = null;

    if (draft.mode === "manual") {
      paintManualMode();
      wireCommonHeaderEvents();
      return;
    }

    const rendered = renderAdvisorResultsHtml();
    latestResult = rendered.result;

    container.innerHTML = `
      ${headerHtml}
      ${renderLaundryBannerHtml(normLaundry, garments)}
      ${renderModeSwitchHtml()}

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

    wireCommonHeaderEvents();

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
        refreshAdvisorResultsOnly();
      });
    });

    // Wire rain/wind toggle
    const rainToggle = container.querySelector("#outfit-rain-toggle");
    if (rainToggle) {
      rainToggle.addEventListener("change", (event) => {
        draft.rain_wind = Boolean(event.target.checked);
        draft.exclude_signatures = [];
        syncDraft();
        refreshAdvisorResultsOnly();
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
        refreshAdvisorResultsOnly();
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
      wireAdvisorResultEvents(resultRoot);
      hydrateThumbs(resultRoot);
    }
  };

  paint();
  return cleanup;
}
