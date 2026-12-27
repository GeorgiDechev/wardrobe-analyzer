/**
 * Fail-closed Import, Master Backup Export, and Restore workflows.
 *
 * Guarantees:
 *   - Any invalid JSON, schema violation, or SHA-256 mismatch aborts BEFORE touching IndexedDB.
 *   - Exported Master backup JSON is 100% compatible with `python -m cli.main merge-backup`.
 */

import {
  buildSignedBundle,
  serializeBundleForExport,
  verifyBundleIntegrity,
} from "./crypto.js";
import { dbApi } from "./db.js";
import { utcNowIso } from "./schema.js";

export class BackupError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = "BackupError";
    if (cause) {
      this.cause = cause;
    }
  }
}

/**
 * Parse raw JSON text and verify schema + canonical SHA-256 checksum (fail-closed).
 */
export async function parseAndVerifyBundleText(jsonText) {
  if (typeof jsonText !== "string" || jsonText.trim().length === 0) {
    throw new BackupError("JSON файлът е празен.");
  }

  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    throw new BackupError(`Повреден JSON формат: ${err.message}`, err);
  }

  const { bundle, computedSha256 } = await verifyBundleIntegrity(parsed);
  return { bundle, verifiedSha256: computedSha256 };
}

/**
 * Import a PC-exported `wardrobe_bundle.json` after fail-closed SHA-256 verification.
 */
export async function importPcBundleText(jsonText, storage = dbApi) {
  const { bundle, verifiedSha256 } = await parseAndVerifyBundleText(jsonText);
  const importedAt = utcNowIso();

  const summary = await storage.replaceAllFromBundle({
    targetProfile: bundle.target_profile,
    items: bundle.items,
    schemaVersion: bundle.schema_version,
    importTimestamp: importedAt,
  });

  if (typeof storage.setMeta === "function") {
    await storage.setMeta("demo_mode_active", false);
  }

  return {
    itemCount: summary.itemCount,
    targetCount: summary.targetCount,
    bundleSha256: verifiedSha256,
    importedAt,
  };
}

/**
 * Restore the phone Master database from a verified backup JSON (fail-closed).
 * Existing IndexedDB data is NEVER modified if validation or checksum fails.
 */
export async function restoreMasterBackupText(jsonText, storage = dbApi) {
  const { bundle, verifiedSha256 } = await parseAndVerifyBundleText(jsonText);
  const restoredAt = utcNowIso();

  const summary = await storage.replaceAllFromBundle({
    targetProfile: bundle.target_profile,
    items: bundle.items,
    schemaVersion: bundle.schema_version,
    importTimestamp: restoredAt,
  });

  if (typeof storage.setMeta === "function") {
    await storage.setMeta("demo_mode_active", false);
  }

  return {
    itemCount: summary.itemCount,
    targetCount: summary.targetCount,
    bundleSha256: verifiedSha256,
    restoredAt,
  };
}

/**
 * Import selected WebP files (or `media_webp/` folder) into IndexedDB `media` store.
 */
export async function importWebpMediaFiles(fileList, storage = dbApi) {
  const files = Array.from(fileList || []);
  if (files.length === 0) {
    throw new BackupError("Не са избрани WebP файлове за импорт.");
  }

  const now = utcNowIso();
  const validRecords = [];
  let skippedNonWebp = 0;

  for (const file of files) {
    const rawName = file.name || "";
    const baseName = rawName.split(/[\\/]/).pop() || "";
    if (!baseName.toLowerCase().endsWith(".webp")) {
      skippedNonWebp += 1;
      continue;
    }
    if (file.size === 0) {
      throw new BackupError(`Открит е празен (0 B) WebP файл: ${baseName}`);
    }
    validRecords.push({
      image_rel_path: `media_webp/${baseName}`,
      blob: file,
      mime_type: "image/webp",
      updated_at: now,
    });
  }

  if (validRecords.length === 0) {
    throw new BackupError("Сред избраните файлове няма валидни .webp изображения.");
  }

  const importedCount = await storage.putMediaBatch(validRecords);
  return {
    importedCount,
    skippedNonWebp,
  };
}

/**
 * Build filename `wardrobe_backup_YYYYMMDD_HHMMSS.json` in UTC.
 */
export function buildBackupFilename(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  const yyyy = date.getUTCFullYear();
  const mm = pad(date.getUTCMonth() + 1);
  const dd = pad(date.getUTCDate());
  const hh = pad(date.getUTCHours());
  const mi = pad(date.getUTCMinutes());
  const ss = pad(date.getUTCSeconds());
  return `wardrobe_backup_${yyyy}${mm}${dd}_${hh}${mi}${ss}.json`;
}

/**
 * Export the current phone Master state as a SHA-256-signed JSON backup.
 * Updates `meta.last_backup_at` after generating the verified backup.
 */
export async function exportMasterBackup(storage = dbApi, nowDate = new Date()) {
  const targetProfile = await storage.getTargetProfile();
  const items = await storage.getAllGarments();
  const exportedAt = utcNowIso(nowDate);

  const bundle = await buildSignedBundle({
    targetProfile,
    items,
    exportedAt,
  });

  const jsonText = serializeBundleForExport(bundle);
  await storage.setMeta("last_backup_at", exportedAt);

  return {
    filename: buildBackupFilename(nowDate),
    jsonText,
    bundle,
    exportedAt,
  };
}

/**
 * Trigger an offline browser file download for a JSON backup string.
 */
export function triggerJsonDownload(filename, jsonText) {
  const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    // Release object URL after browser schedules the download
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
