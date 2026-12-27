/**
 * Data Tab ("Данни"):
 *   - Local IndexedDB status + last_import_at / last_backup_at indicators
 *   - Import PC Bundle (`wardrobe_bundle.json`, fail-closed SHA-256 verification)
 *   - Import WebP media files (`multiple` or `webkitdirectory` folder)
 *   - Export Master Backup JSON (`wardrobe_backup_YYYYMMDD_HHMMSS.json`, Python merge-backup compatible)
 *   - Fail-Closed Restore from Backup JSON
 */

import {
  exportMasterBackup,
  importPcBundleText,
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
  { garments, targetProfile = null, mediaCount, meta, demoModeActive = false, dbApi, actions },
) {
  let feedback = null;

  const paint = () => {
    const feedbackHtml = feedback
      ? `<div class="status-banner ${feedback.ok ? "ok" : "err"}" role="status">${escapeHtml(feedback.text)}</div>`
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
            Първо импортирай <code>wardrobe_bundle.json</code> (проверява се SHA-256 fail-closed),
            а след това зареди WebP снимките от <code>data/exports/media_webp/</code>.
          </p>
        </div>

        <input id="import-bundle-input" class="file-input-hidden" type="file" accept=".json,application/json">
        <label for="import-bundle-input" class="btn btn-blue btn-full">
          Импортирай wardrobe_bundle.json
        </label>

        <input id="import-webp-files-input" class="file-input-hidden" type="file" accept=".webp,image/webp" multiple>
        <label for="import-webp-files-input" class="btn btn-full">
          Импортирай WebP снимки (файлове)
        </label>

        <input id="import-webp-dir-input" class="file-input-hidden" type="file" webkitdirectory multiple>
        <label for="import-webp-dir-input" class="btn btn-full">
          Импортирай папка media_webp/
        </label>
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

    const bundleInput = container.querySelector("#import-bundle-input");
    if (bundleInput) {
      bundleInput.addEventListener("change", async (event) => {
        const file = event.target.files && event.target.files[0];
        event.target.value = "";
        if (!file) return;
        try {
          const text = await file.text();
          const summary = await importPcBundleText(text, dbApi);
          feedback = {
            ok: true,
            text: `Успешен импорт на ${summary.itemCount} дрехи. SHA-256 потвърден (${summary.bundleSha256.slice(0, 12)}…).`,
          };
          await actions.reloadData({
            toast: `Импортирани ${summary.itemCount} дрехи (SHA-256 OK).`,
            toastType: "success",
            stayOnCurrentTab: true,
          });
        } catch (err) {
          feedback = {
            ok: false,
            text: `Импортът е отхвърлен (fail-closed): ${err.message}`,
          };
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
        feedback = {
          ok: true,
          text: `Записани ${summary.importedCount} WebP снимки в локалния кеш${skipNote}.`,
        };
        await actions.reloadData({
          toast: `Заредени ${summary.importedCount} WebP снимки.`,
          toastType: "success",
          stayOnCurrentTab: true,
        });
      } catch (err) {
        feedback = {
          ok: false,
          text: `Грешка при импорт на WebP: ${err.message}`,
        };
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
          feedback = {
            ok: true,
            text: `Свален бекъп ${result.filename} (${result.bundle.items.length} дрехи, SHA-256: ${result.bundle.bundle_sha256.slice(0, 12)}…).`,
          };
          await actions.reloadData({
            toast: `Експортиран Master Backup: ${result.filename}`,
            toastType: "success",
            stayOnCurrentTab: true,
          });
        } catch (err) {
          feedback = {
            ok: false,
            text: `Грешка при експорт на бекъп: ${err.message}`,
          };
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
          feedback = {
            ok: true,
            text: `Базата е възстановена успешно (${summary.itemCount} дрехи, SHA-256: ${summary.bundleSha256.slice(0, 12)}…).`,
          };
          await actions.reloadData({
            toast: `Възстановени ${summary.itemCount} дрехи от бекъп.`,
            toastType: "success",
            stayOnCurrentTab: true,
          });
        } catch (err) {
          feedback = {
            ok: false,
            text: `Възстановяването е отхвърлено (fail-closed — текущите данни НЕ са променени): ${err.message}`,
          };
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
