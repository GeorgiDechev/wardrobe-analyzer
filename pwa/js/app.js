/**
 * Wardrobe Analyzer PWA bootstrap:
 *   - Initializes IndexedDB and seeds starter 12-row EUR target profile if empty
 *   - Coordinates state, tab routing (5 tabs), and cleanup of Object URLs on view switch
 *   - Registers the offline-first Service Worker
 */

import { exportMasterBackupZip, triggerBlobDownload } from "./backup.js";
import { dbApi } from "./db.js";
import {
  DEMO_MODE_META_KEY,
  canLoadDemoSafely,
  clearDemoData,
  loadDemoMode,
} from "./demo_mode.js";
import { calculateWardrobeEconomics } from "./economics.js";
import { analyzeWardrobe, formatEur } from "./engine.js";
import { calculateWardrobeHealthScore } from "./health_score.js";
import { LAUNDRY_META_KEY, normalizeLaundryState, pruneLaundryState } from "./laundry.js";
import { SAVED_OUTFITS_META_KEY, normalizeSavedOutfits } from "./outfit_advisor.js";
import {
  SAVINGS_BUDGET_META_KEY,
  calculateYearFinancialSummary,
  createEmptySavingsBudgetState,
  normalizeSavingsBudgetState,
} from "./savings_budget.js";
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
  sortBy: "recent",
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
    mode: "advisor",
    temp: "mild",
    rain_wind: false,
    occasion: "casual",
    anchor_garment_id: null,
    include_laundry: false,
    exclude_signatures: [],
    manual_slots: {
      base_top: null,
      mid_layer: null,
      outerwear: null,
      bottom: null,
      shoes: null,
    },
  },
  garments: [],
  targetProfile: null,
  mediaCount: 0,
  meta: {},
  demoModeActive: false,
  laundry: { items: {} },
  savedOutfits: [],
  savingsBudget: createEmptySavingsBudgetState(),
  yearSummary: null,
  analysis: null,
  economics: null,
  healthScore: null,
  filters: { ...DEFAULT_FILTERS },
  capturePrefill: null,
  dataFeedback: null,
};

let activeViewCleanup = null;
let toastTimer = null;
let activeModalOverlayClose = null;
let tabBeforeReview = "inventory";
let suppressNextPopstateCount = 0;

function hasActiveOverlayHistoryEntry() {
  return Boolean(window.history && window.history.state && window.history.state.wardrobeOverlay);
}

function pushOverlayHistoryState() {
  if (!window.history || typeof window.history.pushState !== "function") {
    return;
  }
  if (hasActiveOverlayHistoryEntry()) {
    return;
  }
  window.history.pushState({ wardrobeOverlay: true }, "");
}

function popOverlayHistoryStateIfNeeded() {
  if (!window.history || typeof window.history.back !== "function") {
    return;
  }
  if (hasActiveOverlayHistoryEntry()) {
    suppressNextPopstateCount += 1;
    window.history.back();
  }
}

const viewRoot = document.getElementById("view-root");
const modalRoot = document.getElementById("modal-root");
const toastEl = document.getElementById("global-toast");
const demoBannerEl = document.getElementById("demo-mode-banner");
const demoBannerClearBtn = document.getElementById("demo-banner-clear-btn");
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

function updateDemoBanner() {
  if (!demoBannerEl) return;
  demoBannerEl.classList.toggle("hidden", !state.demoModeActive);
  document.body.classList.toggle("demo-mode-on", state.demoModeActive);
}

function openDemoConfirmModal(safetyReason) {
  if (!modalRoot) return;
  if (typeof activeModalOverlayClose === "function") {
    activeModalOverlayClose({ fromPopstate: true });
  }
  const modalAbort = new AbortController();
  const { signal } = modalAbort;
  let modalClosed = false;

  modalRoot.innerHTML = "";
  const sheet = document.createElement("div");
  sheet.className = "modal-sheet";

  const header = document.createElement("div");
  header.className = "modal-header";
  const title = document.createElement("h2");
  title.id = "modal-title";
  title.className = "section-title text-surplus";
  title.textContent = "Внимание: ще замениш реални данни";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "btn";
  closeBtn.textContent = "Затвори";
  header.appendChild(title);
  header.appendChild(closeBtn);

  const warningBox = document.createElement("div");
  warningBox.className = "status-banner err";
  warningBox.textContent = safetyReason;

  const backupBtn = document.createElement("button");
  backupBtn.type = "button";
  backupBtn.className = "btn btn-blue btn-full";
  backupBtn.textContent = "Първо свали Master Backup (.zip)";

  const confirmBtn = document.createElement("button");
  confirmBtn.type = "button";
  confirmBtn.className = "btn btn-danger btn-full";
  confirmBtn.textContent = "Потвърди и зареди Демо гардероб (16 дрехи)";

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "btn btn-full";
  cancelBtn.textContent = "Отказ";

  const closeModal = ({ fromPopstate = false } = {}) => {
    if (modalClosed) {
      return;
    }
    modalClosed = true;
    modalAbort.abort();
    document.body.classList.remove("modal-open");
    modalRoot.classList.add("hidden");
    modalRoot.innerHTML = "";
    actions.unregisterModalOverlay(closeModal, { fromPopstate });
  };

  closeBtn.addEventListener("click", () => closeModal(), { signal });
  cancelBtn.addEventListener("click", () => closeModal(), { signal });
  modalRoot.addEventListener(
    "click",
    (event) => {
      if (event.target === modalRoot) {
        closeModal();
      }
    },
    { signal },
  );

  backupBtn.addEventListener(
    "click",
    async () => {
      try {
        const result = await exportMasterBackupZip(dbApi);
        triggerBlobDownload(result.filename, result.blob);
        showToast(`Свален Master Backup: ${result.filename}`, "success");
      } catch (err) {
        showToast(`Грешка при бекъп: ${err.message}`, "error");
      }
    },
    { signal },
  );

  confirmBtn.addEventListener(
    "click",
    async () => {
      confirmBtn.disabled = true;
      try {
        const summary = await loadDemoMode(dbApi, { force: true });
        closeModal();
        await reloadData({
          toast: `Зареден Демо гардероб (${summary.garmentCount} дрехи).`,
          toastType: "success",
          switchToTab: "matrix",
        });
      } catch (err) {
        confirmBtn.disabled = false;
        showToast(`Грешка при зареждане на Демо режим: ${err.message}`, "error");
      }
    },
    { signal },
  );

  sheet.appendChild(header);
  sheet.appendChild(warningBox);
  sheet.appendChild(backupBtn);
  sheet.appendChild(confirmBtn);
  sheet.appendChild(cancelBtn);
  modalRoot.appendChild(sheet);
  document.body.classList.add("modal-open");
  modalRoot.classList.remove("hidden");
  actions.registerModalOverlay(closeModal);
}

function renderActiveView({ preserveFocusId = null } = {}) {
  if (typeof activeViewCleanup === "function") {
    activeViewCleanup();
    activeViewCleanup = null;
  }

  updateNavActiveState();
  updateHeaderSummary();
  updateDemoBanner();

  if (state.activeTab === "matrix") {
    activeViewCleanup = renderMatrixView(viewRoot, {
      analysis: state.analysis,
      economics: state.economics,
      healthScore: state.healthScore,
      yearSummary: state.yearSummary,
      savingsBudget: state.savingsBudget,
      garments: state.garments,
      targetProfile: state.targetProfile,
      demoModeActive: state.demoModeActive,
      subView: state.matrixSubView,
      dbApi,
      modalRoot,
      actions,
    });
  } else if (state.activeTab === "shopping") {
    activeViewCleanup = renderShoppingView(viewRoot, {
      analysis: state.analysis,
      garments: state.garments,
      targetProfile: state.targetProfile,
      savingsBudget: state.savingsBudget,
      yearSummary: state.yearSummary,
      subView: state.shoppingSubView,
      antiImpulseDraft: state.antiImpulseDraft,
      laundryState: state.laundry,
      meta: state.meta,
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
      targetProfile: state.targetProfile,
      mediaCount: state.mediaCount,
      meta: state.meta,
      demoModeActive: state.demoModeActive,
      feedback: state.dataFeedback,
      dbApi,
      modalRoot,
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

  const nowIso = utcNowIso();
  state.garments = garments;
  state.targetProfile = targetProfile;
  state.mediaCount = mediaCount;
  state.meta = meta;
  state.demoModeActive = Boolean(meta[DEMO_MODE_META_KEY]);
  state.laundry = pruneLaundryState(normalizeLaundryState(meta[LAUNDRY_META_KEY]), garments);
  state.savedOutfits = normalizeSavedOutfits(meta[SAVED_OUTFITS_META_KEY]);
  state.savingsBudget = normalizeSavingsBudgetState(meta[SAVINGS_BUDGET_META_KEY]);
  state.analysis = analyzeWardrobe(garments, targetProfile);
  state.economics = calculateWardrobeEconomics(garments, nowIso);
  state.healthScore = calculateWardrobeHealthScore(garments, targetProfile, state.economics, nowIso);
  state.yearSummary = calculateYearFinancialSummary(garments, state.savingsBudget);
  updateHeaderSummary();
  updateDemoBanner();
}

async function reloadData({
  toast = null,
  toastType = "info",
  toastAction = null,
  switchToTab = null,
  stayOnCurrentTab = false,
} = {}) {
  await syncDataInBackground();

  if (switchToTab && !stayOnCurrentTab) {
    state.activeTab = switchToTab;
  }
  renderActiveView();
  if (toast) {
    showToast(toast, toastType, toastAction || {});
  }
}

const actions = {
  registerModalOverlay(closeFn) {
    if (typeof closeFn !== "function") {
      return;
    }
    activeModalOverlayClose = closeFn;
    pushOverlayHistoryState();
  },
  unregisterModalOverlay(closeFn, { fromPopstate = false } = {}) {
    if (activeModalOverlayClose === closeFn) {
      activeModalOverlayClose = null;
    }
    if (!fromPopstate && state.activeTab !== "review") {
      popOverlayHistoryStateIfNeeded();
    }
  },
  switchTab(tabName) {
    const leavingReview = state.activeTab === "review" && tabName !== "review";
    if (tabName !== "capture") {
      state.capturePrefill = null;
    }
    if (tabName !== "data") {
      state.dataFeedback = null;
    }
    state.activeTab = tabName;
    if (leavingReview) {
      popOverlayHistoryStateIfNeeded();
    }
    renderActiveView();
    window.scrollTo({ top: 0, behavior: "instant" });
  },
  setDataFeedback(feedback) {
    state.dataFeedback = feedback;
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
  navigateToTarget(tabName, subView = null) {
    if (tabName !== "capture") {
      state.capturePrefill = null;
    }
    if (tabName === "matrix" && subView) {
      state.matrixSubView = subView === "economics" ? "economics" : "gap";
    } else if (tabName === "shopping" && subView) {
      state.shoppingSubView = subView === "anti_impulse" ? "anti_impulse" : "list";
    } else if (tabName === "inventory" && subView) {
      if (subView === "packing" || subView === "outfits") {
        state.inventorySubView = subView;
      } else {
        state.inventorySubView = "inventory";
      }
    }
    state.activeTab = tabName;
    renderActiveView();
    window.scrollTo({ top: 0, behavior: "instant" });
  },
  async startDemoMode() {
    const safety = canLoadDemoSafely(state.garments, state.demoModeActive);
    if (safety.requiresConfirmation || !safety.allowed) {
      openDemoConfirmModal(safety.reason);
      return;
    }
    try {
      const summary = await loadDemoMode(dbApi, { force: false });
      await reloadData({
        toast: `Зареден Демо гардероб (${summary.garmentCount} дрехи).`,
        toastType: "success",
        switchToTab: "matrix",
      });
    } catch (err) {
      showToast(`Грешка при зареждане на Демо режим: ${err.message}`, "error");
    }
  },
  async clearDemoMode() {
    try {
      await clearDemoData(dbApi);
      await reloadData({
        toast: "Демо данните са изчистени. Базата е готова за твоя реален гардероб.",
        toastType: "info",
        switchToTab: "matrix",
      });
    } catch (err) {
      showToast(`Грешка при изчистване на Демо режим: ${err.message}`, "error");
    }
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
    if (state.activeTab !== "review") {
      tabBeforeReview = state.activeTab;
    }
    state.capturePrefill = null;
    state.activeTab = "review";
    pushOverlayHistoryState();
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
  const hadInitialController = Boolean(navigator.serviceWorker.controller);
  let updateToastShown = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadInitialController || updateToastShown) {
      return;
    }
    updateToastShown = true;
    showToast("Налична е нова версия на приложението.", "info", {
      actionLabel: "Обнови",
      durationMs: 12000,
      onAction: () => {
        window.location.reload();
      },
    });
  });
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

function wirePopstateOverlayHandler() {
  window.addEventListener("popstate", () => {
    if (suppressNextPopstateCount > 0) {
      suppressNextPopstateCount -= 1;
      return;
    }
    if (typeof activeModalOverlayClose === "function") {
      const closeModal = activeModalOverlayClose;
      activeModalOverlayClose = null;
      closeModal({ fromPopstate: true });
      return;
    }
    if (state.activeTab === "review") {
      state.activeTab = tabBeforeReview || "inventory";
      renderActiveView();
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  });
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

  if (demoBannerClearBtn) {
    demoBannerClearBtn.addEventListener("click", () => {
      actions.clearDemoMode();
    });
  }

  wireConnectivityIndicator();
  wirePopstateOverlayHandler();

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
