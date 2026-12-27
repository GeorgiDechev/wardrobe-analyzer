/**
 * Mobile Rapid Triage Screen ("Бързо ревю"):
 *   - One-handed card-by-card triage of all `needs_review` garments
 *   - Progress bar and `1 / N` counter with remaining count
 *   - Large WebP garment photo with strict URL.revokeObjectURL lifecycle cleanup
 *   - Translated review reason badge + AI confidence percentage
 *   - Pre-selected 1-tap chips (>= 48px) for Category, Season, Color, Style + note field
 *   - 3 thumb-friendly bottom actions: Confirm (OK), Declutter, Skip
 *   - Completion state with direct buttons to Matrix and Master Backup JSON download
 */

import { exportMasterBackup, triggerJsonDownload } from "../backup.js";
import {
  applyConfirmReview,
  applyDeclutterReview,
  buildReviewQueue,
  skipCurrentInQueue,
  translateReviewReason,
} from "../review_queue.js";
import {
  CATEGORY_LABELS,
  COLOR_PRESETS,
  SEASON_LABELS,
  STYLE_LABELS,
  VALID_CATEGORIES,
  VALID_SEASONS,
  VALID_STYLES,
  utcNowIso,
} from "../schema.js";

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const PLACEHOLDER_SVG = `
  <svg viewBox="0 0 48 48" width="44" height="44" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M24 12a4 4 0 0 0-4 4c0 1.8 1.2 3 3 3.6l1 .4v3"/>
    <path d="M24 23 9 32.5a2 2 0 0 0 1 3.7h28a2 2 0 0 0 1-3.7L24 23Z"/>
  </svg>
`;

export function renderReviewView(container, { garments, dbApi, actions }) {
  const garmentMap = new Map(garments.map((g) => [g.id, g]));
  let queueIds = buildReviewQueue(garments).map((g) => g.id);
  const initialTotal = queueIds.length;

  let confirmedCount = 0;
  let declutteredCount = 0;
  let currentDraft = null;
  let activeObjectUrl = null;
  let photoLoadToken = 0;
  let disposed = false;
  let isBusy = false;

  const revokeCurrentPhoto = () => {
    if (activeObjectUrl) {
      URL.revokeObjectURL(activeObjectUrl);
      activeObjectUrl = null;
    }
  };

  const cleanup = () => {
    disposed = true;
    photoLoadToken += 1;
    revokeCurrentPhoto();
  };

  const loadDraftForCurrentCard = () => {
    const currentId = queueIds[0];
    if (!currentId) {
      currentDraft = null;
      return;
    }
    const garment = garmentMap.get(currentId);
    if (!garment) {
      currentDraft = null;
      return;
    }
    if (!currentDraft || currentDraft.id !== garment.id) {
      currentDraft = {
        id: garment.id,
        category: garment.category,
        season: garment.season,
        color_primary: garment.color_primary,
        style: garment.style,
        notes: garment.notes || "",
      };
    }
  };

  const hydratePhoto = (garment) => {
    photoLoadToken += 1;
    const token = photoLoadToken;
    revokeCurrentPhoto();

    if (!garment || !garment.image_rel_path) {
      return;
    }

    dbApi
      .getMediaBlob(garment.image_rel_path)
      .then((blob) => {
        if (!blob) {
          return;
        }
        if (disposed || token !== photoLoadToken) {
          return;
        }
        const photoBox = container.querySelector("#review-photo-box");
        if (!photoBox) {
          return;
        }
        const url = URL.createObjectURL(blob);
        activeObjectUrl = url;
        const img = document.createElement("img");
        img.src = url;
        img.alt = "Снимка на дрехата за ревю";
        img.className = "review-photo-img";
        photoBox.innerHTML = "";
        photoBox.appendChild(img);
      })
      .catch((err) => {
        console.error(`Failed to load review WebP photo for ${garment.image_rel_path}:`, err);
      });
  };

  const renderDoneScreen = () => {
    photoLoadToken += 1;
    revokeCurrentPhoto();

    const processedTotal = confirmedCount + declutteredCount;
    const summaryText =
      processedTotal > 0
        ? `Обработени в тази сесия: ${confirmedCount} потвърдени (OK) и ${declutteredCount} за разчистване.`
        : "Няма чакащи дрехи за ревю в локалната база.";

    container.innerHTML = `
      <section class="card review-done-card">
        <div class="review-done-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="9"/>
            <path d="m8.5 12.5 2.4 2.4 4.8-5.2"/>
          </svg>
        </div>
        <h2 class="section-title review-done-title">Всички дрехи са проверени!</h2>
        <p class="section-hint">${escapeHtml(summaryText)}</p>
        <div class="action-stack" style="width:100%; margin-top: 8px;">
          <button type="button" id="review-go-matrix-btn" class="btn btn-primary btn-full review-action-btn">
            Към Матрицата
          </button>
          <button type="button" id="review-download-backup-btn" class="btn btn-blue btn-full review-action-btn">
            Свали Backup (JSON)
          </button>
        </div>
      </section>
    `;

    const matrixBtn = container.querySelector("#review-go-matrix-btn");
    if (matrixBtn) {
      matrixBtn.addEventListener("click", () => {
        actions.switchTab("matrix");
      });
    }

    const backupBtn = container.querySelector("#review-download-backup-btn");
    if (backupBtn) {
      backupBtn.addEventListener("click", async () => {
        if (isBusy) return;
        isBusy = true;
        backupBtn.disabled = true;
        try {
          const result = await exportMasterBackup(dbApi);
          triggerJsonDownload(result.filename, result.jsonText);
          await actions.syncDataInBackground();
          actions.showToast(`Експортиран Master Backup: ${result.filename}`, "success");
        } catch (err) {
          actions.showToast(`Грешка при експорт на бекъп: ${err.message}`, "error");
        } finally {
          isBusy = false;
          if (!disposed && backupBtn) {
            backupBtn.disabled = false;
          }
        }
      });
    }
  };

  const paint = ({ reloadPhoto = true } = {}) => {
    if (queueIds.length === 0) {
      renderDoneScreen();
      return;
    }

    loadDraftForCurrentCard();
    const garment = currentDraft ? garmentMap.get(currentDraft.id) : null;
    if (!garment || !currentDraft) {
      queueIds.shift();
      paint({ reloadPhoto: true });
      return;
    }

    const remainingCount = queueIds.length;
    const completedCount = Math.max(0, initialTotal - remainingCount);
    const currentStep = Math.min(initialTotal, completedCount + 1);
    const progressPct =
      initialTotal > 0 ? Math.min(100, Math.round((completedCount / initialTotal) * 100)) : 100;

    const reasonText = translateReviewReason(garment.review_reason);
    const confidenceBadge =
      typeof garment.ai_confidence === "number" && Number.isFinite(garment.ai_confidence)
        ? `<span class="pill pill-neutral">AI увереност: ${Math.round(garment.ai_confidence * 100)}%</span>`
        : "";

    const existingImgHtml =
      !reloadPhoto && activeObjectUrl
        ? `<img src="${escapeHtml(activeObjectUrl)}" alt="Снимка на дрехата за ревю" class="review-photo-img">`
        : PLACEHOLDER_SVG;

    container.innerHTML = `
      <section class="card review-progress-card">
        <div class="review-topbar">
          <button type="button" class="btn review-back-btn" data-review-back>← Гардероб</button>
          <div class="review-counter-group">
            <span class="review-counter-main">${currentStep} / ${initialTotal}</span>
            <span class="pill pill-review">Остават: ${remainingCount}</span>
          </div>
        </div>
        <div class="progress-track" aria-hidden="true">
          <div class="progress-fill optimal" style="width: ${progressPct}%"></div>
        </div>
      </section>

      <section class="card review-card">
        <div id="review-photo-box" class="review-photo-box">
          ${existingImgHtml}
        </div>

        <div class="review-reason-row">
          <span class="pill pill-review">${escapeHtml(reasonText)}</span>
          ${confidenceBadge}
        </div>

        <div class="review-section">
          <div class="chip-group-label">Категория</div>
          <div class="tap-grid tap-grid-3">
            ${VALID_CATEGORIES.map(
              (cat) => `
                <button
                  type="button"
                  class="tap-option ${currentDraft.category === cat ? "selected" : ""}"
                  data-review-category="${escapeHtml(cat)}"
                >
                  ${escapeHtml(CATEGORY_LABELS[cat])}
                </button>
              `,
            ).join("")}
          </div>
        </div>

        <div class="review-section">
          <div class="chip-group-label">Сезон</div>
          <div class="tap-grid">
            ${VALID_SEASONS.map(
              (season) => `
                <button
                  type="button"
                  class="tap-option ${currentDraft.season === season ? "selected" : ""}"
                  data-review-season="${escapeHtml(season)}"
                >
                  ${escapeHtml(SEASON_LABELS[season])}
                </button>
              `,
            ).join("")}
          </div>
        </div>

        <div class="review-section">
          <div class="chip-group-label">Цвят</div>
          <div class="tap-grid tap-grid-3">
            ${COLOR_PRESETS.map(
              (preset) => `
                <button
                  type="button"
                  class="tap-option ${currentDraft.color_primary === preset.key ? "selected" : ""}"
                  data-review-color="${escapeHtml(preset.key)}"
                >
                  <span class="color-swatch" style="background:${escapeHtml(preset.swatch)};"></span>
                  <span>${escapeHtml(preset.label)}</span>
                </button>
              `,
            ).join("")}
          </div>
          <input
            id="review-color-input"
            type="text"
            class="text-input"
            maxlength="64"
            placeholder="Друг цвят (напр. charcoal, indigo)…"
            value="${escapeHtml(currentDraft.color_primary)}"
            aria-label="Основен цвят"
          >
        </div>

        <div class="review-section">
          <div class="chip-group-label">Стил</div>
          <div class="tap-grid">
            ${VALID_STYLES.map(
              (style) => `
                <button
                  type="button"
                  class="tap-option ${currentDraft.style === style ? "selected" : ""}"
                  data-review-style="${escapeHtml(style)}"
                >
                  ${escapeHtml(STYLE_LABELS[style])}
                </button>
              `,
            ).join("")}
          </div>
        </div>

        <label class="form-field">
          <span class="form-label">Кратка бележка</span>
          <input
            id="review-notes-input"
            type="text"
            class="text-input"
            maxlength="500"
            placeholder="Марка, размер, бележка…"
            value="${escapeHtml(currentDraft.notes)}"
          >
        </label>
      </section>

      <section class="review-actions-bar" aria-label="Действия за ревю">
        <button
          type="button"
          id="review-confirm-btn"
          class="btn btn-primary btn-full review-action-primary"
          ${isBusy ? "disabled" : ""}
        >
          Потвърди (OK)
        </button>
        <div class="review-action-row">
          <button
            type="button"
            id="review-declutter-btn"
            class="btn btn-danger review-action-btn"
            ${isBusy ? "disabled" : ""}
          >
            За разчистване
          </button>
          <button
            type="button"
            id="review-skip-btn"
            class="btn review-action-btn"
            ${isBusy ? "disabled" : ""}
          >
            Прескочи
          </button>
        </div>
      </section>
    `;

    wireEvents(garment);
    if (reloadPhoto) {
      hydratePhoto(garment);
    }
  };

  const wireEvents = (garment) => {
    const backBtn = container.querySelector("[data-review-back]");
    if (backBtn) {
      backBtn.addEventListener("click", () => {
        actions.switchTab("inventory");
      });
    }

    container.querySelectorAll("[data-review-category]").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentDraft.category = btn.getAttribute("data-review-category");
        paint({ reloadPhoto: false });
      });
    });

    container.querySelectorAll("[data-review-season]").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentDraft.season = btn.getAttribute("data-review-season");
        paint({ reloadPhoto: false });
      });
    });

    container.querySelectorAll("[data-review-color]").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentDraft.color_primary = btn.getAttribute("data-review-color");
        paint({ reloadPhoto: false });
      });
    });

    container.querySelectorAll("[data-review-style]").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentDraft.style = btn.getAttribute("data-review-style");
        paint({ reloadPhoto: false });
      });
    });

    const colorInput = container.querySelector("#review-color-input");
    if (colorInput) {
      colorInput.addEventListener("input", (event) => {
        currentDraft.color_primary = event.target.value;
      });
    }

    const notesInput = container.querySelector("#review-notes-input");
    if (notesInput) {
      notesInput.addEventListener("input", (event) => {
        currentDraft.notes = event.target.value;
      });
    }

    const confirmBtn = container.querySelector("#review-confirm-btn");
    if (confirmBtn) {
      confirmBtn.addEventListener("click", async () => {
        if (isBusy) return;
        isBusy = true;
        try {
          const updated = applyConfirmReview(
            garment,
            {
              category: currentDraft.category,
              season: currentDraft.season,
              color_primary: currentDraft.color_primary,
              style: currentDraft.style,
              notes: currentDraft.notes,
            },
            utcNowIso(),
          );
          await dbApi.putGarment(updated);
          garmentMap.set(updated.id, updated);
          queueIds = queueIds.filter((id) => id !== updated.id);
          currentDraft = null;
          confirmedCount += 1;
          await actions.syncDataInBackground();
          actions.showToast("Дрехата е потвърдена (OK).", "success");
          isBusy = false;
          if (!disposed) {
            paint({ reloadPhoto: true });
            window.scrollTo({ top: 0, behavior: "instant" });
          }
        } catch (err) {
          isBusy = false;
          actions.showToast(`Невалидни данни: ${err.message}`, "error");
        }
      });
    }

    const declutterBtn = container.querySelector("#review-declutter-btn");
    if (declutterBtn) {
      declutterBtn.addEventListener("click", async () => {
        if (isBusy) return;
        isBusy = true;
        try {
          const updated = applyDeclutterReview(garment, utcNowIso());
          await dbApi.putGarment(updated);
          garmentMap.set(updated.id, updated);
          queueIds = queueIds.filter((id) => id !== updated.id);
          currentDraft = null;
          declutteredCount += 1;
          await actions.syncDataInBackground();
          actions.showToast("Маркирана за разчистване (OK).", "warn");
          isBusy = false;
          if (!disposed) {
            paint({ reloadPhoto: true });
            window.scrollTo({ top: 0, behavior: "instant" });
          }
        } catch (err) {
          isBusy = false;
          actions.showToast(`Грешка при запис: ${err.message}`, "error");
        }
      });
    }

    const skipBtn = container.querySelector("#review-skip-btn");
    if (skipBtn) {
      skipBtn.addEventListener("click", () => {
        if (isBusy) return;
        queueIds = skipCurrentInQueue(queueIds, garment.id);
        currentDraft = null;
        paint({ reloadPhoto: true });
        window.scrollTo({ top: 0, behavior: "instant" });
      });
    }
  };

  paint({ reloadPhoto: true });
  return cleanup;
}
