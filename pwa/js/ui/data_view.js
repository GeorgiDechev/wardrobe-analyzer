/**
 * Data Tab ("Данни"):
 *   - Local IndexedDB status + last_import_at / last_backup_at indicators
 *   - 1-tap Import PC Phone Pack (`wardrobe_phone_pack.zip`, fail-closed CRC-32 + SHA-256 + WebP)
 *   - Advanced / split Import PC Bundle (`wardrobe_bundle.json`) & WebP media files
 *   - Export Master Backup JSON (`wardrobe_backup_YYYYMMDD_HHMMSS.json`, Python merge-backup compatible)
 *   - Fail-Closed Restore from Backup JSON
 */

import {
  exportMasterBackup,
  importPcBundleText,
  importPhonePackZip,
  importWebpMediaFiles,
  restoreMasterBackupText,
  triggerJsonDownload,
} from "../backup.js";
import { renderTargetEditorSection } from "./target_editor_view.js";

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatTimestamp(isoString) {
  if (!isoString) {
    return "Няма запис";
  }
  return isoString.replace("T", " ").replace("Z", " UTC");
}

export function renderDataView(
  container,
  {
    garments,
    targetProfile = null,
    mediaCount,
    meta,
    demoModeActive = false,
    feedback: initialFeedback = null,
    dbApi,
    actions,
  },
) {
  let feedback = initialFeedback;

  const setFeedback = (next) => {
    feedback = next;
    if (typeof actions.setDataFeedback === "function") {
      actions.setDataFeedback(next);
    }
  };

  const paint = () => {
    const feedbackBannerClass = feedback
      ? feedback.warn
        ? "warn"
        : feedback.ok
          ? "ok"
          : "err"
      : "";
    const feedbackHtml = feedback
      ? `<div class="status-banner ${feedbackBannerClass}" role="status">${escapeHtml(feedback.text)}</div>`
      : "";

    const backupReminderHtml = !meta.last_backup_at
      ? `<div class="status-banner err">Още не е правен Master Backup от този телефон. Препоръчително е да експортираш след промени.</div>`
      : "";

    const reviewTotalCount = garments.filter((g) => g.review_state === "needs_review").length;
    const reviewBannerHtml =
      reviewTotalCount > 0
        ? `
          <button type="button" class="review-banner-btn" data-action="open-review-queue">
            <span class="review-banner-title">За ревю (${reviewTotalCount})</span>
            <span class="review-banner-cta">Бърз преглед →</span>
          </button>
        `
        : "";

    container.innerHTML = `
      ${reviewBannerHtml}
      ${feedbackHtml}
      ${backupReminderHtml}

      <section class="card">
        <div class="section-header">
          <h2 class="section-title">Локална база (Phone Master)</h2>
          <span class="pill pill-blue">v${escapeHtml(meta.schema_version || "1.0")}</span>
        </div>
        <div class="meta-grid">
          <div class="meta-cell">
            <div class="meta-key">Записани дрехи</div>
            <div class="meta-val">${garments.length} бр.</div>
          </div>
          <div class="meta-cell">
            <div class="meta-key">Кеширани WebP снимки</div>
            <div class="meta-val">${mediaCount} файла</div>
          </div>
          <div class="meta-cell">
            <div class="meta-key">Последен импорт</div>
            <div class="meta-val mono">${escapeHtml(formatTimestamp(meta.last_import_at))}</div>
          </div>
          <div class="meta-cell">
            <div class="meta-key">Последен Master Backup</div>
            <div class="meta-val mono">${escapeHtml(formatTimestamp(meta.last_backup_at))}</div>
          </div>
        </div>
      </section>

      <section class="card action-stack">
        <div>
          <h2 class="section-title">1. Импорт от PC бач (Layer A)</h2>
          <p class="section-hint">
            Препоръчано за Android (1 тап): избери единичния файл <code>wardrobe_phone_pack.zip</code>
            — зарежда едновременно дрехите (с fail-closed SHA-256 проверка) и всички WebP снимки.
          </p>
        </div>

        <input
          id="import-zip-pack-input"
          class="file-input-hidden"
          type="file"
          accept=".zip,application/zip,application/x-zip-compressed,application/octet-stream"
        >
        <label for="import-zip-pack-input" class="btn btn-zip-primary btn-full">
          Импортирай пакет от PC (.zip)
        </label>

        <details class="advanced-import-details">
          <summary class="advanced-import-summary">Разширен / разделен импорт</summary>
          <div class="advanced-import-body action-stack">
            <p class="section-hint">
              Резервна опция: импортирай отделно <code>wardrobe_bundle.json</code> и WebP файловете от
              <code>data/exports/media_webp/</code>.
            </p>

            <input id="import-bundle-input" class="file-input-hidden" type="file" accept=".json,application/json">
            <label for="import-bundle-input" class="btn btn-blue btn-full">
              Импортирай wardrobe_bundle.json
            </label>

            <input id="import-webp-files-input" class="file-input-hidden" type="file" accept=".webp,application/octet-stream,*/*" multiple>
            <label for="import-webp-files-input" class="btn btn-full">
              Импортирай WebP снимки (файлове)
            </label>

            <input id="import-webp-dir-input" class="file-input-hidden" type="file" webkitdirectory multiple>
            <label for="import-webp-dir-input" class="btn btn-full">
              Импортирай папка media_webp/
            </label>
          </div>
        </details>
      </section>

      <section class="card action-stack">
        <div>
          <h2 class="section-title">2. Master Backup (SHA-256 EUR)</h2>
          <p class="section-hint">
            Експортира пълния гардероб + таргет профил с валиден каноничен SHA-256.
            100% съвместим с <code>python -m cli.main merge-backup --backup ...</code>.
          </p>
        </div>

        <button id="export-backup-btn" type="button" class="btn btn-primary btn-full">
          Експортирай Master Backup (JSON)
        </button>
      </section>

      <section class="card action-stack">
        <div>
          <h2 class="section-title">3. Restore от Backup (Fail-Closed)</h2>
          <p class="section-hint">
            При грешен SHA-256, повредена структура или невалидна схема възстановяването се
            отказва напълно и текущите данни в IndexedDB остават непокътнати.
          </p>
        </div>

        <input id="restore-backup-input" class="file-input-hidden" type="file" accept=".json,application/json">
        <label for="restore-backup-input" class="btn btn-danger btn-full">
          Възстанови от Backup JSON
        </label>
      </section>

      <div id="target-editor-mount"></div>

      <section class="card action-stack">
        <div class="section-header" style="margin-bottom: 0;">
          <div>
            <h2 class="section-title">Демо режим (100% офлайн)</h2>
            <p class="section-hint">
              ${
                demoModeActive
                  ? "В момента разглеждаш 16 примерни дрехи. Изчисти ги с 1 тап, за да импортираш реалния си гардероб."
                  : "Зареди реалистичен примерен гардероб (16 дрехи + пране + бюджет + Dust Detector), за да тестваш всички функции веднага."
              }
            </p>
          </div>
          <span class="pill ${demoModeActive ? "pill-surplus" : "pill-neutral"}">
            ${demoModeActive ? "Активен" : "Изключен"}
          </span>
        </div>

        ${
          demoModeActive
            ? `
              <button id="data-clear-demo-btn" type="button" class="btn btn-danger btn-full">
                Изчисти Демо данните
              </button>
            `
            : `
              <button id="data-load-demo-btn" type="button" class="btn btn-blue btn-full">
                Зареди Демо гардероб (16 дрехи)
              </button>
            `
        }
      </section>
    `;

    const targetEditorMount = container.querySelector("#target-editor-mount");
    if (targetEditorMount && targetProfile) {
      renderTargetEditorSection(targetEditorMount, { targetProfile, dbApi, actions });
    }

    wireEvents();
  };

  const wireEvents = () => {
    const openReviewQueueBtn = container.querySelector('[data-action="open-review-queue"]');
    if (openReviewQueueBtn) {
      openReviewQueueBtn.addEventListener("click", () => {
        actions.openReviewQueue();
      });
    }

    const zipPackInput = container.querySelector("#import-zip-pack-input");
    if (zipPackInput) {
      zipPackInput.addEventListener("change", async (event) => {
        const file = event.target.files && event.target.files[0];
        event.target.value = "";
        if (!file) return;
        try {
          const summary = await importPhonePackZip(dbApi, file);
          const hasMissing = summary.missingMediaIds.length > 0;
          const missingNote = hasMissing
            ? ` Внимание: липсват ${summary.missingMediaIds.length} WebP снимки в ZIP пакета.`
            : "";
          const message = `Заредени ${summary.itemCount} дрехи и ${summary.mediaLoadedCount}/${summary.itemCount} WebP снимки (SHA-256 валиден).${missingNote}`;
          setFeedback({
            ok: true,
            warn: hasMissing,
            text: message,
          });
          await actions.reloadData({
            toast: message,
            toastType: hasMissing ? "warn" : "success",
            stayOnCurrentTab: true,
          });
        } catch (err) {
          setFeedback({
            ok: false,
            text: `ZIP импортът е отхвърлен (fail-closed — базата НЕ е променена): ${err.message}`,
          });
          actions.showToast(`ZIP импортът е отхвърлен: ${err.message}`, "error");
          paint();
        }
      });
    }

    const bundleInput = container.querySelector("#import-bundle-input");
    if (bundleInput) {
      bundleInput.addEventListener("change", async (event) => {
        const file = event.target.files && event.target.files[0];
        event.target.value = "";
        if (!file) return;
        try {
          const text = await file.text();
          const summary = await importPcBundleText(text, dbApi);
          setFeedback({
            ok: true,
            text: `Успешен импорт на ${summary.itemCount} дрехи. SHA-256 потвърден (${summary.bundleSha256.slice(0, 12)}…).`,
          });
          await actions.reloadData({
            toast: `Импортирани ${summary.itemCount} дрехи (SHA-256 OK).`,
            toastType: "success",
            stayOnCurrentTab: true,
          });
        } catch (err) {
          setFeedback({
            ok: false,
            text: `Импортът е отхвърлен (fail-closed): ${err.message}`,
          });
          actions.showToast(`Импортът е отхвърлен: ${err.message}`, "error");
          paint();
        }
      });
    }

    const handleWebpImport = async (event) => {
      const files = event.target.files;
      event.target.value = "";
      if (!files || files.length === 0) return;
      try {
        const summary = await importWebpMediaFiles(files, dbApi);
        const skipNote =
          summary.skippedNonWebp > 0 ? ` (пропуснати ${summary.skippedNonWebp} не-WebP файла)` : "";
        setFeedback({
          ok: true,
          text: `Записани ${summary.importedCount} WebP снимки в локалния кеш${skipNote}.`,
        });
        await actions.reloadData({
          toast: `Заредени ${summary.importedCount} WebP снимки.`,
          toastType: "success",
          stayOnCurrentTab: true,
        });
      } catch (err) {
        setFeedback({
          ok: false,
          text: `Грешка при импорт на WebP: ${err.message}`,
        });
        actions.showToast(`Грешка при WebP импорт: ${err.message}`, "error");
        paint();
      }
    };

    const webpFilesInput = container.querySelector("#import-webp-files-input");
    if (webpFilesInput) {
      webpFilesInput.addEventListener("change", handleWebpImport);
    }

    const webpDirInput = container.querySelector("#import-webp-dir-input");
    if (webpDirInput) {
      webpDirInput.addEventListener("change", handleWebpImport);
    }

    const exportBtn = container.querySelector("#export-backup-btn");
    if (exportBtn) {
      exportBtn.addEventListener("click", async () => {
        try {
          const result = await exportMasterBackup(dbApi);
          triggerJsonDownload(result.filename, result.jsonText);
          setFeedback({
            ok: true,
            text: `Свален бекъп ${result.filename} (${result.bundle.items.length} дрехи, SHA-256: ${result.bundle.bundle_sha256.slice(0, 12)}…).`,
          });
          await actions.reloadData({
            toast: `Експортиран Master Backup: ${result.filename}`,
            toastType: "success",
            stayOnCurrentTab: true,
          });
        } catch (err) {
          setFeedback({
            ok: false,
            text: `Грешка при експорт на бекъп: ${err.message}`,
          });
          actions.showToast(`Грешка при експорт: ${err.message}`, "error");
          paint();
        }
      });
    }

    const restoreInput = container.querySelector("#restore-backup-input");
    if (restoreInput) {
      restoreInput.addEventListener("change", async (event) => {
        const file = event.target.files && event.target.files[0];
        event.target.value = "";
        if (!file) return;
        try {
          const text = await file.text();
          const summary = await restoreMasterBackupText(text, dbApi);
          setFeedback({
            ok: true,
            text: `Базата е възстановена успешно (${summary.itemCount} дрехи, SHA-256: ${summary.bundleSha256.slice(0, 12)}…).`,
          });
          await actions.reloadData({
            toast: `Възстановени ${summary.itemCount} дрехи от бекъп.`,
            toastType: "success",
            stayOnCurrentTab: true,
          });
        } catch (err) {
          setFeedback({
            ok: false,
            text: `Възстановяването е отхвърлено (fail-closed — текущите данни НЕ са променени): ${err.message}`,
          });
          actions.showToast(`Restore отхвърлен: ${err.message}`, "error");
          paint();
        }
      });
    }

    const loadDemoBtn = container.querySelector("#data-load-demo-btn");
    if (loadDemoBtn && typeof actions.startDemoMode === "function") {
      loadDemoBtn.addEventListener("click", () => {
        actions.startDemoMode();
      });
    }

    const clearDemoBtn = container.querySelector("#data-clear-demo-btn");
    if (clearDemoBtn && typeof actions.clearDemoMode === "function") {
      clearDemoBtn.addEventListener("click", () => {
        actions.clearDemoMode();
      });
    }
  };

  paint();
  return () => {};
}
