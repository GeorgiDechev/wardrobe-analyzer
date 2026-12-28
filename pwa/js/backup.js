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
import { extractPhonePackZip, isValidWebpBytes } from "./zip_reader.js";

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
 * Import a 1-file PC-exported `wardrobe_phone_pack.zip` (fail-closed).
 *
 * Validates the ZIP archive, CRC-32 checksums, `wardrobe_bundle.json` SHA-256,
 * and every WebP image signature BEFORE modifying IndexedDB.
 */
export async function importPhonePackZip(db, fileOrBuffer) {
  const storage = db || dbApi;
  if (!fileOrBuffer) {
    throw new BackupError("Не е избран .zip пакет за импорт.");
  }

  let arrayBuffer;
  if (typeof fileOrBuffer.arrayBuffer === "function") {
    arrayBuffer = await fileOrBuffer.arrayBuffer();
  } else if (fileOrBuffer instanceof ArrayBuffer || ArrayBuffer.isView(fileOrBuffer)) {
    arrayBuffer = fileOrBuffer;
  } else {
    throw new BackupError("Невалиден входен формат за .zip пакет.");
  }

  // Fail-closed: extract & verify everything BEFORE touching IndexedDB.
  const extracted = await extractPhonePackZip(arrayBuffer);
  const importedAt = utcNowIso();

  const mediaRecords = extracted.mediaEntries.map((entry) => {
    const blob =
      entry.blob ||
      (typeof Blob === "function" ? new Blob([entry.bytes], { type: "image/webp" }) : null);
    if (!blob || blob.size === 0) {
      throw new BackupError(`Невалиден WebP blob за снимка ${entry.filename}.`);
    }
    return {
      image_rel_path: `media_webp/${entry.filename}`,
      blob,
      mime_type: "image/webp",
      updated_at: importedAt,
    };
  });

  const summary = await storage.replaceAllFromBundle({
    targetProfile: extracted.bundle.target_profile,
    items: extracted.bundle.items,
    schemaVersion: extracted.bundle.schema_version,
    importTimestamp: importedAt,
  });

  let mediaLoadedCount = 0;
  if (mediaRecords.length > 0) {
    mediaLoadedCount = await storage.putMediaBatch(mediaRecords);
  }

  if (typeof storage.setMeta === "function") {
    const wasDemoActive =
      typeof storage.getMeta === "function"
        ? Boolean(await storage.getMeta("demo_mode_active"))
        : true;
    if (wasDemoActive) {
      await storage.setMeta("demo_mode_active", false);
    }
  }

  return {
    itemCount: summary.itemCount,
    mediaLoadedCount,
    missingMediaIds: extracted.missingMediaIds,
    orphanMediaFiles: extracted.orphanMediaFiles,
    computedSha256: extracted.computedSha256,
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
    if (typeof file.slice === "function" && typeof file.slice(0, 12).arrayBuffer === "function") {
      const headerBuffer = await file.slice(0, 12).arrayBuffer();
      if (!isValidWebpBytes(headerBuffer)) {
        throw new BackupError(
          `Повреден WebP файл (липсва RIFF/WEBP сигнатура): ${baseName}`,
        );
      }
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

  if (typeof storage.getAllGarments === "function") {
    const existingGarments = await storage.getAllGarments();
    if (Array.isArray(existingGarments) && existingGarments.length > 0) {
      const knownPaths = new Set(
        existingGarments.map((g) => g.image_rel_path).filter(Boolean),
      );
      const knownIds = new Set(existingGarments.map((g) => g.id));
      let matchedCount = 0;
      for (const rec of validRecords) {
        const baseName = rec.image_rel_path.slice("media_webp/".length);
        const garmentId = baseName.slice(0, -5);
        if (knownPaths.has(rec.image_rel_path) || knownIds.has(garmentId)) {
          matchedCount += 1;
        }
      }
      if (matchedCount === 0) {
        throw new BackupError(
          "Избраните WebP файлове не съвпадат с никое garment ID в базата (Android често преименува файловете през галерията). Използвай 1-тап бутона „Импортирай пакет от PC (.zip)“ с файла wardrobe_phone_pack.zip.",
        );
      }
    }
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
