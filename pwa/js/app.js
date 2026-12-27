/**
 * Wardrobe Analyzer PWA bootstrap:
 *   - Initializes IndexedDB and seeds starter 12-row EUR target profile if empty
 *   - Coordinates state, tab routing (5 tabs), and cleanup of Object URLs on view switch
 *   - Registers the offline-first Service Worker
 */

import { dbApi } from "./db.js";
import { calculateWardrobeEconomics } from "./economics.js";
import { analyzeWardrobe, formatEur } from "./engine.js";
import { LAUNDRY_META_KEY, normalizeLaundryState, pruneLaundryState } from "./laundry.js";
import { SAVED_OUTFITS_META_KEY } from "./outfit_advisor.js";
import { utcNowIso } from "./schema.js";
import { renderCaptureView } from "./ui/capture_view.js";
import { renderDataView } from "./ui/data_view.js";
import { renderInventoryView } from "./ui/inventory_view.js";
import { renderMatrixView } from "./ui/matrix_view.js";
import { renderReviewView } from "./ui/review_view.js";
import { renderShoppingView } from "./ui/shopping_view.js";

const DEFAULT_FILTERS = Object.freeze({
  category: "all",
  season: "all",
  status: "all",
  color: "all",
  reviewOnly: false,
  search: "",
});

const state = {
  activeTab: "matrix",
  matrixSubView: "gap",
  shoppingSubView: "list",
  inventorySubView: "inventory",
  antiImpulseDraft: {
    category: "tshirt",
    season: "all_season",
    color_primary: "black",
    style: "casual",
    price_eur: "",
  },
  outfitDraft: {
    temp: "mild",
    rain_wind: false,
    occasion: "casual",
    anchor_garment_id: null,
    include_laundry: false,
    exclude_signatures: [],
  },
  garments: [],
  targetProfile: null,
  mediaCount: 0,
  meta: {},
  laundry: { items: {} },
  savedOutfits: [],
  analysis: null,
  economics: null,
  filters: { ...DEFAULT_FILTERS },
  capturePrefill: null,
};

let activeViewCleanup = null;
let toastTimer = null;

const viewRoot = document.getElementById("view-root");
const modalRoot = document.getElementById("modal-root");
const toastEl = document.getElementById("global-toast");
const headerSubtitleEl = document.getElementById("header-subtitle");
const offlineBadgeEl = document.getElementById("offline-badge");
const navButtons = Array.from(document.querySelectorAll(".nav-btn"));

function showToast(message, type = "info", options = {}) {
  if (!toastEl) return;
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }

  toastEl.innerHTML = "";
  toastEl.className = "toast";
  if (type === "success") toastEl.classList.add("toast-success");
  else if (type === "error") toastEl.classList.add("toast-error");
  else if (type === "warn") toastEl.classList.add("toast-warn");

  const actionLabel = options && options.actionLabel ? String(options.actionLabel) : "";
  const onAction = options && typeof options.onAction === "function" ? options.onAction : null;

  if (actionLabel && onAction) {
    toastEl.classList.add("toast-with-action");
    const msgSpan = document.createElement("span");
    msgSpan.className = "toast-message";
    msgSpan.textContent = message;

    const actionBtn = document.createElement("button");
    actionBtn.type = "button";
    actionBtn.className = "toast-action-btn";
    actionBtn.textContent = actionLabel;
    actionBtn.addEventListener("click", async () => {
      if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      actionBtn.disabled = true;
      toastEl.classList.add("hidden");
      try {
        await onAction();
      } catch (err) {
        showToast(`Грешка при действие „${actionLabel}“: ${err.message}`, "error");
      }
    });

    toastEl.appendChild(msgSpan);
    toastEl.appendChild(actionBtn);
  } else {
    toastEl.textContent = message;
  }

  const durationMs =
    options && Number.isFinite(options.durationMs)
      ? options.durationMs
      : actionLabel && onAction
        ? 6000
        : 4200;

  toastTimer = setTimeout(() => {
    toastEl.classList.add("hidden");
  }, durationMs);
}

function updateNavActiveState() {
  for (const btn of navButtons) {
    const tab = btn.getAttribute("data-tab");
    const isActive = tab === state.activeTab;
    btn.classList.toggle("active", isActive);
    if (isActive) {
      btn.setAttribute("aria-current", "page");
    } else {
      btn.removeAttribute("aria-current");
    }
  }
}

function updateHeaderSummary() {
  if (!headerSubtitleEl || !state.analysis) return;
  const { kpi } = state.analysis;
  headerSubtitleEl.textContent = `Активни: ${kpi.active_items} • Пазар: ${formatEur(kpi.total_shopping_budget_eur)}`;
}

function renderActiveView({ preserveFocusId = null } = {}) {
  if (typeof activeViewCleanup === "function") {
    activeViewCleanup();
    activeViewCleanup = null;
  }

  updateNavActiveState();
  updateHeaderSummary();

  if (state.activeTab === "matrix") {
    activeViewCleanup = renderMatrixView(viewRoot, {
      analysis: state.analysis,
      economics: state.economics,
      targetProfile: state.targetProfile,
      subView: state.matrixSubView,
      dbApi,
      actions,
    });
  } else if (state.activeTab === "shopping") {
    activeViewCleanup = renderShoppingView(viewRoot, {
      analysis: state.analysis,
      garments: state.garments,
      targetProfile: state.targetProfile,
      subView: state.shoppingSubView,
      antiImpulseDraft: state.antiImpulseDraft,
      dbApi,
      actions,
    });
  } else if (state.activeTab === "inventory") {
    activeViewCleanup = renderInventoryView(viewRoot, {
      garments: state.garments,
      filters: state.filters,
      subView: state.inventorySubView,
      meta: state.meta,
      laundryState: state.laundry,
      savedOutfits: state.savedOutfits,
      outfitDraft: state.outfitDraft,
      dbApi,
      modalRoot,
      actions,
    });
  } else if (state.activeTab === "capture") {
    activeViewCleanup = renderCaptureView(viewRoot, {
      prefill: state.capturePrefill,
      dbApi,
      actions,
    });
  } else if (state.activeTab === "data") {
    activeViewCleanup = renderDataView(viewRoot, {
      garments: state.garments,
      mediaCount: state.mediaCount,
      meta: state.meta,
      dbApi,
      actions,
    });
  } else if (state.activeTab === "review") {
    activeViewCleanup = renderReviewView(viewRoot, {
      garments: state.garments,
      dbApi,
      actions,
    });
  }

  if (preserveFocusId) {
    const input = document.getElementById(preserveFocusId);
    if (input) {
      input.focus();
      const len = input.value.length;
      input.setSelectionRange(len, len);
    }
  }
}

async function syncDataInBackground() {
  const [garments, targetProfile, mediaCount, meta] = await Promise.all([
    dbApi.getAllGarments(),
    dbApi.getTargetProfile(),
    dbApi.getMediaCount(),
    dbApi.getAllMeta(),
  ]);

  state.garments = garments;
  state.targetProfile = targetProfile;
  state.mediaCount = mediaCount;
  state.meta = meta;
  state.laundry = pruneLaundryState(normalizeLaundryState(meta[LAUNDRY_META_KEY]), garments);
  state.savedOutfits = Array.isArray(meta[SAVED_OUTFITS_META_KEY])
    ? meta[SAVED_OUTFITS_META_KEY]
    : [];
  state.analysis = analyzeWardrobe(garments, targetProfile);
  state.economics = calculateWardrobeEconomics(garments, utcNowIso());
  updateHeaderSummary();
}

async function reloadData({
  toast = null,
  toastType = "info",
  toastAction = null,
  switchToTab = null,
} = {}) {
  await syncDataInBackground();

  if (switchToTab) {
    state.activeTab = switchToTab;
  }
  renderActiveView();
  if (toast) {
    showToast(toast, toastType, toastAction || {});
  }
}

const actions = {
  switchTab(tabName) {
    if (tabName !== "capture") {
      state.capturePrefill = null;
    }
    state.activeTab = tabName;
    renderActiveView();
    window.scrollTo({ top: 0, behavior: "instant" });
  },
  setMatrixSubView(subView) {
    state.matrixSubView = subView === "economics" ? "economics" : "gap";
    renderActiveView();
  },
  setShoppingSubView(subView) {
    state.shoppingSubView = subView === "anti_impulse" ? "anti_impulse" : "list";
    renderActiveView();
  },
  setInventorySubView(subView) {
    if (subView === "packing" || subView === "outfits") {
      state.inventorySubView = subView;
    } else {
      state.inventorySubView = "inventory";
    }
    renderActiveView();
  },
  updateOutfitDraft(patch) {
    state.outfitDraft = { ...state.outfitDraft, ...patch };
  },
  updateAntiImpulseDraft(patch) {
    state.antiImpulseDraft = { ...state.antiImpulseDraft, ...patch };
  },
  openCaptureWithPrefill({
    category,
    season,
    color_primary = "",
    style = "",
    purchase_price_eur = null,
    source = "shopping",
  }) {
    state.capturePrefill = {
      category,
      season,
      color_primary,
      style,
      purchase_price_eur,
      source,
    };
    state.activeTab = "capture";
    renderActiveView();
    window.scrollTo({ top: 0, behavior: "instant" });
  },
  clearCapturePrefill() {
    state.capturePrefill = null;
  },
  openReviewQueue() {
    state.capturePrefill = null;
    state.activeTab = "review";
    renderActiveView();
    window.scrollTo({ top: 0, behavior: "instant" });
  },
  openInventoryReviewOnly() {
    state.inventorySubView = "inventory";
    state.filters = { ...DEFAULT_FILTERS, reviewOnly: true };
    state.activeTab = "inventory";
    renderActiveView();
    window.scrollTo({ top: 0, behavior: "instant" });
  },
  updateInventoryFilter(patch, opts = {}) {
    state.filters = { ...state.filters, ...patch };
    renderActiveView({ preserveFocusId: opts.preserveFocusId || null });
  },
  resetInventoryFilters() {
    state.filters = { ...DEFAULT_FILTERS };
    renderActiveView();
  },
  syncDataInBackground,
  reloadData,
  showToast,
};

async function registerOfflineServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    if (offlineBadgeEl) {
      offlineBadgeEl.textContent = "Без SW";
    }
    return;
  }
  try {
    await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    if (offlineBadgeEl) {
      offlineBadgeEl.textContent = navigator.onLine ? "Офлайн кеш OK" : "Офлайн режим";
      offlineBadgeEl.className = "pill pill-optimal";
    }
  } catch (err) {
    console.error("Service Worker registration failed:", err);
    if (offlineBadgeEl) {
      offlineBadgeEl.textContent = "SW грешка";
      offlineBadgeEl.className = "pill pill-surplus";
    }
  }
}

function wireConnectivityIndicator() {
  const refreshBadge = () => {
    if (!offlineBadgeEl) return;
    if (!navigator.onLine) {
      offlineBadgeEl.textContent = "Офлайн режим";
      offlineBadgeEl.className = "pill pill-optimal";
    } else {
      offlineBadgeEl.textContent = "Офлайн кеш OK";
      offlineBadgeEl.className = "pill pill-optimal";
    }
  };
  window.addEventListener("online", refreshBadge);
  window.addEventListener("offline", refreshBadge);
}

async function bootstrap() {
  for (const btn of navButtons) {
    btn.addEventListener("click", () => {
      const targetTab = btn.getAttribute("data-tab");
      if (targetTab) {
        actions.switchTab(targetTab);
      }
    });
  }

  wireConnectivityIndicator();

  try {
    await dbApi.openDatabase();
    await reloadData();
  } catch (err) {
    console.error("Fatal PWA bootstrap error:", err);
    viewRoot.innerHTML = "";
    const card = document.createElement("section");
    card.className = "card";
    const title = document.createElement("h2");
    title.className = "section-title text-gap";
    title.textContent = "Грешка при стартиране на локалната база";
    const msg = document.createElement("p");
    msg.className = "section-hint";
    msg.textContent = String(err.message || err);
    card.appendChild(title);
    card.appendChild(msg);
    viewRoot.appendChild(card);
    showToast(`Грешка при инициализация: ${err.message}`, "error");
  }

  await registerOfflineServiceWorker();
}

bootstrap();
