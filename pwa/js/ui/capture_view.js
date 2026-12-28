/**
 * Capture Tab ("+ Нова"):
 *   - Camera / gallery file input (<input type="file" accept="image/*" capture="environment">)
 *   - Client-side resize <= 1024px -> WebP (0.80) -> SHA-256 deterministic ID & duplicate check
 *   - 4-Tap tagging workflow: 1) Category -> 2) Season -> 3) Color -> 4) Style
 *   - Optional note + purchase price (EUR) -> Atomic IndexedDB save (garments + media)
 */

import { processImageFileToWebp } from "../image_capture.js";
import {
  CATEGORY_LABELS,
  COLOR_PRESETS,
  SEASON_LABELS,
  STYLE_LABELS,
  VALID_CATEGORIES,
  VALID_SEASONS,
  VALID_STYLES,
  createPhoneGarment,
  formatLocalIsoDate,
  isValidIsoDateOnly,
} from "../schema.js";

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderCaptureView(container, { prefill, dbApi, actions }) {
  const hasPrefillPrice =
    prefill &&
    prefill.purchase_price_eur !== undefined &&
    prefill.purchase_price_eur !== null &&
    String(prefill.purchase_price_eur).trim() !== "";

  const draft = {
    processedImage: null,
    duplicateGarment: null,
    category: prefill && prefill.category ? prefill.category : "",
    season: prefill && prefill.season ? prefill.season : "",
    color_primary: prefill && prefill.color_primary ? String(prefill.color_primary) : "",
    style: prefill && prefill.style ? prefill.style : "",
    notes: "",
    purchase_price_eur: hasPrefillPrice ? String(prefill.purchase_price_eur) : "",
    purchase_date: prefill ? formatLocalIsoDate() : "",
    economicsOpen: Boolean(hasPrefillPrice || prefill),
  };

  let previewObjectUrl = null;
  let isProcessing = false;

  const revokePreview = () => {
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = null;
    }
  };

  const paint = (errorMessage = "") => {
    const prefillParts = [];
    if (prefill && prefill.category) {
      prefillParts.push(CATEGORY_LABELS[prefill.category] || prefill.category);
    }
    if (prefill && prefill.season) {
      prefillParts.push(SEASON_LABELS[prefill.season] || prefill.season);
    }
    if (prefill && prefill.color_primary) {
      prefillParts.push(String(prefill.color_primary));
    }
    if (prefill && prefill.style) {
      prefillParts.push(STYLE_LABELS[prefill.style] || prefill.style);
    }
    if (hasPrefillPrice) {
      prefillParts.push(`€${Number(prefill.purchase_price_eur).toFixed(2)}`);
    }
    const prefillSourceLabel =
      prefill && prefill.source === "anti_impulse" ? "От Anti-Impulse" : "От Shopping List";

    const prefillBanner =
      prefillParts.length > 0
        ? `
          <div class="status-banner ok">
            ${escapeHtml(prefillSourceLabel)}: предварително попълнени
            <strong>${escapeHtml(prefillParts.join(" • "))}</strong>
          </div>
        `
        : "";

    const errorBanner = errorMessage
      ? `<div class="status-banner err" role="alert">${escapeHtml(errorMessage)}</div>`
      : "";

    const duplicateBanner = draft.duplicateGarment
      ? `
        <div class="status-banner err" role="alert">
          Тази снимка вече съществува в гардероба (ID: <span class="mono">${escapeHtml(draft.duplicateGarment.id)}</span>,
          ${escapeHtml(CATEGORY_LABELS[draft.duplicateGarment.category] || draft.duplicateGarment.category)}).
          Идемпотентна защита: дубликатите не се записват повторно.
        </div>
      `
      : "";

    const imageMetaHtml = draft.processedImage
      ? `
        <img src="${previewObjectUrl}" alt="Преглед на WebP снимка" class="capture-preview-img">
        <div class="section-hint mono">
          ID: ${escapeHtml(draft.processedImage.id)} • ${draft.processedImage.width}×${draft.processedImage.height}px •
          ${Math.max(1, Math.round(draft.processedImage.size_bytes / 1024))} KB WebP
        </div>
      `
      : `
        <p class="section-hint" style="margin:0;">
          Снимай дрехата с камерата на телефона или избери снимка от галерията.<br>
          Автоматичен локален ресайз ≤ 1024px → WebP (0.80) + SHA-256 ID.
        </p>
      `;

    const canSave =
      Boolean(draft.processedImage) &&
      !draft.duplicateGarment &&
      Boolean(draft.category) &&
      Boolean(draft.season) &&
      Boolean(draft.color_primary.trim()) &&
      Boolean(draft.style) &&
      !isProcessing;

    container.innerHTML = `
      ${prefillBanner}
      ${errorBanner}
      ${duplicateBanner}

      <section class="card">
        <div class="section-header">
          <h2 class="section-title">Снимка (Камера / Галерия)</h2>
          <span class="pill pill-neutral">WebP ≤ 1024px</span>
        </div>
        <div class="capture-dropzone">
          ${imageMetaHtml}
          <input
            id="camera-file-input"
            class="file-input-hidden"
            type="file"
            accept="image/*"
            capture="environment"
          >
          <label for="camera-file-input" class="btn btn-blue btn-full">
            ${isProcessing ? "Обработка на WebP…" : draft.processedImage ? "Смени снимката" : "Снимай / Избери снимка"}
          </label>
        </div>
      </section>

      <section class="tap-step">
        <h3 class="tap-step-title"><span class="step-num">1</span> Категория</h3>
        <div class="tap-grid tap-grid-3">
          ${VALID_CATEGORIES.map(
            (cat) => `
              <button type="button" class="tap-option ${draft.category === cat ? "selected" : ""}" data-tap-category="${escapeHtml(cat)}">
                ${escapeHtml(CATEGORY_LABELS[cat])}
              </button>
            `,
          ).join("")}
        </div>
      </section>

      <section class="tap-step">
        <h3 class="tap-step-title"><span class="step-num">2</span> Сезон</h3>
        <div class="tap-grid">
          ${VALID_SEASONS.map(
            (season) => `
              <button type="button" class="tap-option ${draft.season === season ? "selected" : ""}" data-tap-season="${escapeHtml(season)}">
                ${escapeHtml(SEASON_LABELS[season])}
              </button>
            `,
          ).join("")}
        </div>
      </section>

      <section class="tap-step">
        <h3 class="tap-step-title"><span class="step-num">3</span> Цвят</h3>
        <div class="tap-grid tap-grid-3">
          ${COLOR_PRESETS.map(
            (preset) => `
              <button type="button" class="tap-option ${draft.color_primary === preset.key ? "selected" : ""}" data-tap-color="${escapeHtml(preset.key)}">
                <span class="color-swatch" style="background:${escapeHtml(preset.swatch)};"></span>
                <span>${escapeHtml(preset.label)}</span>
              </button>
            `,
          ).join("")}
        </div>
        <input
          id="custom-color-input"
          type="text"
          class="text-input"
          maxlength="64"
          placeholder="Или въведи друг цвят (напр. sky_blue, charcoal)…"
          value="${escapeHtml(draft.color_primary)}"
          aria-label="Свободен текст за цвят"
        >
      </section>

      <section class="tap-step">
        <h3 class="tap-step-title"><span class="step-num">4</span> Стил</h3>
        <div class="tap-grid">
          ${VALID_STYLES.map(
            (style) => `
              <button type="button" class="tap-option ${draft.style === style ? "selected" : ""}" data-tap-style="${escapeHtml(style)}">
                ${escapeHtml(STYLE_LABELS[style])}
              </button>
            `,
          ).join("")}
        </div>
      </section>

      <section class="card action-stack">
        <details id="capture-economics-details" class="collapsible-section" ${draft.economicsOpen ? "open" : ""}>
          <summary class="collapsible-summary">Цена и дата (EUR, по желание)</summary>
          <div class="collapsible-body form-grid-2">
            <label class="form-field">
              <span class="form-label">Цена (EUR)</span>
              <input
                id="capture-price-input"
                type="number"
                inputmode="decimal"
                step="0.01"
                min="0"
                class="text-input"
                placeholder="напр. 39.90"
                value="${escapeHtml(draft.purchase_price_eur)}"
              >
            </label>
            <label class="form-field">
              <span class="form-label">Дата на покупка</span>
              <input
                id="capture-purchase-date-input"
                type="date"
                class="text-input"
                value="${escapeHtml(draft.purchase_date)}"
              >
            </label>
          </div>
        </details>

        <label class="form-field">
          <span class="form-label">Бележка (по избор)</span>
          <textarea id="capture-notes-input" class="textarea-input" maxlength="500" placeholder="Марка, размер, материя…">${escapeHtml(draft.notes)}</textarea>
        </label>

        <button
          id="save-capture-btn"
          type="button"
          class="btn btn-primary btn-full"
          ${canSave ? "" : "disabled"}
        >
          Запази дрехата в гардероба
        </button>
      </section>
    `;

    wireEvents();
  };

  const wireEvents = () => {
    const fileInput = container.querySelector("#camera-file-input");
    if (fileInput) {
      fileInput.addEventListener("change", async (event) => {
        const selectedFile = event.target.files && event.target.files[0];
        if (!selectedFile) {
          return;
        }
        isProcessing = true;
        draft.duplicateGarment = null;
        paint();

        try {
          const processed = await processImageFileToWebp(selectedFile);
          revokePreview();
          previewObjectUrl = URL.createObjectURL(processed.blob);
          draft.processedImage = processed;

          // Check idempotency against IndexedDB by id and file_sha256
          const existingById = await dbApi.getGarmentById(processed.id);
          const existingBySha = existingById || (await dbApi.getGarmentBySha256(processed.file_sha256));
          draft.duplicateGarment = existingBySha || null;
          isProcessing = false;
          paint();
        } catch (err) {
          isProcessing = false;
          draft.processedImage = null;
          revokePreview();
          paint(`Грешка при обработка на снимката: ${err.message}`);
        }
      });
    }

    container.querySelectorAll("[data-tap-category]").forEach((btn) => {
      btn.addEventListener("click", () => {
        draft.category = btn.getAttribute("data-tap-category");
        paint();
      });
    });

    container.querySelectorAll("[data-tap-season]").forEach((btn) => {
      btn.addEventListener("click", () => {
        draft.season = btn.getAttribute("data-tap-season");
        paint();
      });
    });

    container.querySelectorAll("[data-tap-color]").forEach((btn) => {
      btn.addEventListener("click", () => {
        draft.color_primary = btn.getAttribute("data-tap-color");
        paint();
      });
    });

    container.querySelectorAll("[data-tap-style]").forEach((btn) => {
      btn.addEventListener("click", () => {
        draft.style = btn.getAttribute("data-tap-style");
        paint();
      });
    });

    const customColorInput = container.querySelector("#custom-color-input");
    if (customColorInput) {
      customColorInput.addEventListener("input", (event) => {
        draft.color_primary = event.target.value;
        const saveBtn = container.querySelector("#save-capture-btn");
        if (saveBtn) {
          saveBtn.disabled = !(
            draft.processedImage &&
            !draft.duplicateGarment &&
            draft.category &&
            draft.season &&
            draft.color_primary.trim() &&
            draft.style
          );
        }
      });
    }

    const economicsDetails = container.querySelector("#capture-economics-details");
    if (economicsDetails) {
      economicsDetails.addEventListener("toggle", () => {
        draft.economicsOpen = economicsDetails.open;
      });
    }

    const priceInput = container.querySelector("#capture-price-input");
    if (priceInput) {
      priceInput.addEventListener("input", (event) => {
        draft.purchase_price_eur = event.target.value;
        const numericPrice = Number(draft.purchase_price_eur.trim());
        if (
          draft.purchase_price_eur.trim() !== "" &&
          Number.isFinite(numericPrice) &&
          numericPrice > 0 &&
          draft.purchase_date.trim() === ""
        ) {
          const todayLocal = formatLocalIsoDate();
          draft.purchase_date = todayLocal;
          const dateInputEl = container.querySelector("#capture-purchase-date-input");
          if (dateInputEl) {
            dateInputEl.value = todayLocal;
          }
        }
      });
    }

    const purchaseDateInput = container.querySelector("#capture-purchase-date-input");
    if (purchaseDateInput) {
      purchaseDateInput.addEventListener("input", (event) => {
        draft.purchase_date = event.target.value;
      });
    }

    const notesInput = container.querySelector("#capture-notes-input");
    if (notesInput) {
      notesInput.addEventListener("input", (event) => {
        draft.notes = event.target.value;
      });
    }

    const saveBtn = container.querySelector("#save-capture-btn");
    if (saveBtn) {
      saveBtn.addEventListener("click", async () => {
        if (!draft.processedImage) {
          paint("Избери или заснеми снимка преди запис.");
          return;
        }
        try {
          // Double-check duplicate right before save (idempotency)
          const existing =
            (await dbApi.getGarmentById(draft.processedImage.id)) ||
            (await dbApi.getGarmentBySha256(draft.processedImage.file_sha256));
          if (existing) {
            draft.duplicateGarment = existing;
            paint();
            return;
          }

          let parsedPrice = null;
          if (draft.purchase_price_eur.trim() !== "") {
            const numericPrice = Number(draft.purchase_price_eur);
            if (!Number.isFinite(numericPrice) || numericPrice < 0) {
              paint("Цената в EUR трябва да е валидно неотрицателно число.");
              return;
            }
            parsedPrice = numericPrice;
          }

          let purchaseDate = null;
          if (draft.purchase_date.trim() !== "") {
            const trimmedDate = draft.purchase_date.trim();
            if (!isValidIsoDateOnly(trimmedDate)) {
              paint("Датата на покупка трябва да е валидна (YYYY-MM-DD).");
              return;
            }
            purchaseDate = trimmedDate;
          } else if (parsedPrice !== null && parsedPrice > 0) {
            purchaseDate = formatLocalIsoDate();
          }

          const garment = createPhoneGarment({
            id: draft.processedImage.id,
            file_sha256: draft.processedImage.file_sha256,
            image_rel_path: draft.processedImage.image_rel_path,
            category: draft.category,
            season: draft.season,
            color_primary: draft.color_primary,
            style: draft.style,
            notes: draft.notes,
            purchase_price_eur: parsedPrice,
            purchase_date: purchaseDate,
          });

          await dbApi.putGarmentWithMedia(garment, {
            image_rel_path: draft.processedImage.image_rel_path,
            blob: draft.processedImage.blob,
            mime_type: "image/webp",
          });

          revokePreview();
          actions.clearCapturePrefill();
          await actions.reloadData({
            toast: `Добавена нова дреха (${CATEGORY_LABELS[garment.category]}). Матрицата е обновена.`,
            toastType: "success",
            switchToTab: "matrix",
          });
        } catch (err) {
          paint(`Неуспешен запис: ${err.message}`);
        }
      });
    }
  };

  paint();

  return () => {
    revokePreview();
  };
}
