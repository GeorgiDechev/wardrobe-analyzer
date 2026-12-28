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
import { LAUNDRY_META_KEY, normalizeLaundryState } from "./laundry.js";
import { SAVED_OUTFITS_META_KEY, normalizeSavedOutfits } from "./outfit_advisor.js";
import { PACKING_META_KEY, normalizePackingListState } from "./packing.js";
import { SAVINGS_BUDGET_META_KEY, normalizeSavingsBudgetState } from "./savings_budget.js";
import { utcNowIso } from "./schema.js";
import { MAX_ZIP_FILE_BYTES, extractPhonePackZip, isValidWebpBytes } from "./zip_reader.js";
import { buildStoredZip } from "./zip_writer.js";

export { MAX_ZIP_FILE_BYTES };

export class BackupError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = "BackupError";
    if (cause) {
      this.cause = cause;
    }
  }
}

function resolveTextAndStorage(arg1, arg2) {
  if (typeof arg1 === "string") {
    return { jsonText: arg1, storage: arg2 || dbApi };
  }
  return { jsonText: arg2, storage: arg1 || dbApi };
}

async function readClientStateFromStorage(storage) {
  if (!storage || typeof storage.getMeta !== "function") {
    return {
      laundry_state: normalizeLaundryState(null),
      saved_outfits: [],
      savings_budget_state: normalizeSavingsBudgetState(null),
      active_packing_list: null,
    };
  }
  const [rawLaundry, rawSavedOutfits, rawSavingsBudget, rawPacking] = await Promise.all([
    storage.getMeta(LAUNDRY_META_KEY),
    storage.getMeta(SAVED_OUTFITS_META_KEY),
    storage.getMeta(SAVINGS_BUDGET_META_KEY),
    storage.getMeta(PACKING_META_KEY),
  ]);
  return {
    laundry_state: normalizeLaundryState(rawLaundry),
    saved_outfits: normalizeSavedOutfits(rawSavedOutfits),
    savings_budget_state: normalizeSavingsBudgetState(rawSavingsBudget),
    active_packing_list: normalizePackingListState(rawPacking),
  };
}

/**
 * Restore v2 `client_state` keys through their normalizers.
 * If `clientState` is absent/null (legacy PC export), preserves existing local keys untouched.
 */
async function applyBundleClientState(storage, clientState) {
  if (!clientState || typeof clientState !== "object" || typeof storage.setMeta !== "function") {
    return false;
  }

  const tasks = [];
  if (Object.prototype.hasOwnProperty.call(clientState, "laundry_state")) {
    tasks.push(storage.setMeta(LAUNDRY_META_KEY, normalizeLaundryState(clientState.laundry_state)));
  }
  if (Object.prototype.hasOwnProperty.call(clientState, "saved_outfits")) {
    tasks.push(
      storage.setMeta(SAVED_OUTFITS_META_KEY, normalizeSavedOutfits(clientState.saved_outfits)),
    );
  }
  if (Object.prototype.hasOwnProperty.call(clientState, "savings_budget_state")) {
    tasks.push(
      storage.setMeta(
        SAVINGS_BUDGET_META_KEY,
        normalizeSavingsBudgetState(clientState.savings_budget_state),
      ),
    );
  }
  if (Object.prototype.hasOwnProperty.call(clientState, "active_packing_list")) {
    const normalizedPacking = normalizePackingListState(clientState.active_packing_list);
    if (normalizedPacking !== null) {
      tasks.push(storage.setMeta(PACKING_META_KEY, normalizedPacking));
    } else if (typeof storage.deleteMeta === "function") {
      tasks.push(storage.deleteMeta(PACKING_META_KEY));
    } else {
      tasks.push(storage.setMeta(PACKING_META_KEY, null));
    }
  }
  await Promise.all(tasks);
  return true;
}

/**
 * Pure dirty-state guard comparing existing phone garments against an incoming PC export.
 *
 * Returns `{ hasUnsynced, modifiedCount, localOnlyCount }`.
 * Demo mode or empty wardrobes always return `{ hasUnsynced: false, modifiedCount: 0, localOnlyCount: 0 }`.
 */
export function checkUnsyncedLocalChanges(
  existingGarments,
  incomingGarments,
  lastBackupAt,
  isDemoActive,
) {
  if (isDemoActive === true || !Array.isArray(existingGarments) || existingGarments.length === 0) {
    return {
      hasUnsynced: false,
      modifiedCount: 0,
      localOnlyCount: 0,
    };
  }

  const backupCutoff = typeof lastBackupAt === "string" ? lastBackupAt.trim() : "";
  const incomingIds = new Set(
    Array.isArray(incomingGarments)
      ? incomingGarments.map((item) => (item && typeof item.id === "string" ? item.id : "")).filter(Boolean)
      : [],
  );

  let modifiedCount = 0;
  let localOnlyCount = 0;

  for (const garment of existingGarments) {
    if (!garment || typeof garment !== "object") {
      continue;
    }
    const updatedAt = typeof garment.updated_at === "string" ? garment.updated_at.trim() : "";
    if (updatedAt > backupCutoff) {
      modifiedCount += 1;
    }
    if (typeof garment.id === "string" && garment.id && !incomingIds.has(garment.id)) {
      localOnlyCount += 1;
    }
  }

  return {
    hasUnsynced: modifiedCount > 0 || localOnlyCount > 0,
    modifiedCount,
    localOnlyCount,
  };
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
 * Commit an already verified bundle (from `parseAndVerifyBundleText`) into IndexedDB.
 */
export async function commitVerifiedBundle(storage, { bundle, verifiedSha256 }) {
  const importedAt = utcNowIso();

  const summary = await storage.replaceAllFromBundle({
    targetProfile: bundle.target_profile,
    items: bundle.items,
    schemaVersion: bundle.schema_version,
    importTimestamp: importedAt,
  });

  const clientStateRestored = await applyBundleClientState(storage, bundle.client_state);

  if (typeof storage.setMeta === "function") {
    await storage.setMeta("demo_mode_active", false);
  }

  return {
    itemCount: summary.itemCount,
    targetCount: summary.targetCount,
    bundleSha256: verifiedSha256,
    clientStateRestored,
    importedAt,
  };
}

/**
 * Import a PC-exported `wardrobe_bundle.json` after fail-closed SHA-256 verification.
 * Accepts either `(jsonText, storage)` or `(storage, jsonText)`.
 */
export async function importPcBundleText(arg1, arg2 = dbApi) {
  const { jsonText, storage } = resolveTextAndStorage(arg1, arg2);
  const verified = await parseAndVerifyBundleText(jsonText);
  return commitVerifiedBundle(storage, verified);
}

export const importBundleText = importPcBundleText;

/**
 * Restore the phone Master database from a verified backup JSON (fail-closed).
 * Existing IndexedDB data is NEVER modified if validation or checksum fails.
 * Accepts either `(jsonText, storage)` or `(storage, jsonText)`.
 */
export async function restoreMasterBackupText(arg1, arg2 = dbApi) {
  const { jsonText, storage } = resolveTextAndStorage(arg1, arg2);
  const verified = await parseAndVerifyBundleText(jsonText);
  const committed = await commitVerifiedBundle(storage, verified);

  return {
    itemCount: committed.itemCount,
    targetCount: committed.targetCount,
    bundleSha256: committed.bundleSha256,
    clientStateRestored: committed.clientStateRestored,
    restoredAt: committed.importedAt,
  };
}

function assertZipFileSizeAllowed(fileOrBuffer) {
  const byteSize =
    fileOrBuffer && typeof fileOrBuffer.size === "number"
      ? fileOrBuffer.size
      : fileOrBuffer && typeof fileOrBuffer.byteLength === "number"
        ? fileOrBuffer.byteLength
        : null;
  if (byteSize !== null && byteSize > MAX_ZIP_FILE_BYTES) {
    const sizeMb = (byteSize / (1024 * 1024)).toFixed(1);
    const maxMb = Math.round(MAX_ZIP_FILE_BYTES / (1024 * 1024));
    throw new BackupError(
      `ZIP файлът е твърде голям (${sizeMb} MB). Максималният допустим размер е ${maxMb} MB.`,
    );
  }
}

/**
 * Commit an already extracted & verified phone pack ZIP into IndexedDB.
 */
export async function commitExtractedPhonePackZip(storage, extracted, options = {}) {
  const onProgress =
    options && typeof options.onProgress === "function" ? options.onProgress : null;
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
    let reportedMediaProgress = false;
    if (onProgress) {
      onProgress("saving_media", 0, mediaRecords.length);
    }
    mediaLoadedCount = await storage.putMediaBatch(mediaRecords, {
      onProgress: (done, total) => {
        reportedMediaProgress = true;
        if (onProgress) {
          onProgress("saving_media", done, total);
        }
      },
    });
    if (onProgress && !reportedMediaProgress) {
      onProgress("saving_media", mediaLoadedCount, mediaRecords.length);
    }
  }

  const clientStateRestored = await applyBundleClientState(
    storage,
    extracted.bundle.client_state,
  );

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
    clientStateRestored,
  };
}

/**
 * Read and validate a `.zip` file/buffer in memory without mutating IndexedDB.
 */
export async function parseAndVerifyPhonePackZip(fileOrBuffer, options = {}) {
  if (!fileOrBuffer) {
    throw new BackupError("Не е избран .zip пакет за импорт.");
  }

  assertZipFileSizeAllowed(fileOrBuffer);
  const onProgress =
    options && typeof options.onProgress === "function" ? options.onProgress : null;
  if (onProgress) {
    onProgress("extracting", 0, 0);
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
  return extractPhonePackZip(arrayBuffer, options);
}

/**
 * Import a 1-file PC-exported `wardrobe_phone_pack.zip` (fail-closed).
 *
 * Validates the ZIP archive, CRC-32 checksums, `wardrobe_bundle.json` SHA-256,
 * and every WebP image signature BEFORE modifying IndexedDB.
 */
export async function importPhonePackZip(db, fileOrBuffer, options = {}) {
  const storage = db || dbApi;
  const extracted = await parseAndVerifyPhonePackZip(fileOrBuffer, options);
  return commitExtractedPhonePackZip(storage, extracted, options);
}

function isZipMagicBytes(bytes) {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 && // P
    bytes[1] === 0x4b && // K
    ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06))
  );
}

/**
 * Restore from either a Master Backup `.zip` or `.json` file (fail-closed).
 */
export async function restoreMasterBackupFile(db, fileOrBuffer, options = {}) {
  const storage = db || dbApi;
  if (!fileOrBuffer) {
    throw new BackupError("Не е избран backup файл (.zip или .json).");
  }

  assertZipFileSizeAllowed(fileOrBuffer);
  const onProgress =
    options && typeof options.onProgress === "function" ? options.onProgress : null;

  const fileName = typeof fileOrBuffer.name === "string" ? fileOrBuffer.name.toLowerCase() : "";
  if (fileName.endsWith(".zip")) {
    const result = await importPhonePackZip(storage, fileOrBuffer, options);
    return {
      format: "zip",
      itemCount: result.itemCount,
      mediaLoadedCount: result.mediaLoadedCount,
      missingMediaIds: result.missingMediaIds,
      bundleSha256: result.computedSha256,
      clientStateRestored: result.clientStateRestored,
    };
  }

  let rawBuffer;
  if (typeof fileOrBuffer.arrayBuffer === "function") {
    rawBuffer = await fileOrBuffer.arrayBuffer();
  } else if (fileOrBuffer instanceof ArrayBuffer || ArrayBuffer.isView(fileOrBuffer)) {
    rawBuffer = fileOrBuffer;
  } else {
    throw new BackupError("Невалиден входен формат за backup файл.");
  }

  const bytes =
    rawBuffer instanceof Uint8Array
      ? rawBuffer
      : rawBuffer instanceof ArrayBuffer
        ? new Uint8Array(rawBuffer)
        : new Uint8Array(rawBuffer.buffer, rawBuffer.byteOffset, rawBuffer.byteLength);

  if (isZipMagicBytes(bytes)) {
    const result = await importPhonePackZip(storage, bytes, options);
    return {
      format: "zip",
      itemCount: result.itemCount,
      mediaLoadedCount: result.mediaLoadedCount,
      missingMediaIds: result.missingMediaIds,
      bundleSha256: result.computedSha256,
      clientStateRestored: result.clientStateRestored,
    };
  }

  if (onProgress) {
    onProgress("extracting", 0, 0);
  }
  let jsonText;
  try {
    jsonText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (err) {
    throw new BackupError(`Backup файлът не е валиден UTF-8 JSON: ${err.message}`, err);
  }
  const result = await restoreMasterBackupText(jsonText, storage);
  return {
    format: "json",
    itemCount: result.itemCount,
    mediaLoadedCount: 0,
    missingMediaIds: [],
    bundleSha256: result.bundleSha256,
    clientStateRestored: result.clientStateRestored,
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
 * Build filename `wardrobe_master_backup_YYYYMMDD.zip` in UTC.
 */
export function buildMasterBackupZipFilename(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  const yyyy = date.getUTCFullYear();
  const mm = pad(date.getUTCMonth() + 1);
  const dd = pad(date.getUTCDate());
  return `wardrobe_master_backup_${yyyy}${mm}${dd}.zip`;
}

/**
 * Export the current phone Master state (incl. v2 `client_state`) as a SHA-256-signed JSON backup.
 * Updates `meta.last_backup_at` after generating the verified backup.
 */
export async function exportMasterBackup(storage = dbApi, nowDate = new Date()) {
  const targetProfile = await storage.getTargetProfile();
  const items = await storage.getAllGarments();
  const clientState = await readClientStateFromStorage(storage);
  const exportedAt = utcNowIso(nowDate);

  const bundle = await buildSignedBundle({
    targetProfile,
    items,
    exportedAt,
    clientState,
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
 * Export the complete phone Master archive `wardrobe_master_backup_YYYYMMDD.zip`:
 *   - `wardrobe_bundle.json` (incl. `target_profile`, `items`, `client_state`, SHA-256)
 *   - `media_webp/<id>.webp` for all existing garments with stored WebP blobs in IndexedDB
 * Updates `meta.last_backup_at` and returns `{ blob, zipBytes, filename, itemCount, mediaCount, sha256 }`.
 */
export async function exportMasterBackupZip(storage = dbApi, nowDate = new Date()) {
  const targetProfile = await storage.getTargetProfile();
  const items = await storage.getAllGarments();
  const clientState = await readClientStateFromStorage(storage);
  const exportedAt = utcNowIso(nowDate);

  const bundle = await buildSignedBundle({
    targetProfile,
    items,
    exportedAt,
    clientState,
  });

  const jsonText = serializeBundleForExport(bundle);
  const entries = [
    {
      name: "wardrobe_bundle.json",
      bytes: new TextEncoder().encode(jsonText),
    },
  ];

  let mediaCount = 0;
  const seenMediaNames = new Set();
  if (typeof storage.getMediaBlob === "function") {
    for (const item of bundle.items) {
      const lookupPath = item.image_rel_path || `media_webp/${item.id}.webp`;
      const mediaBlob = await storage.getMediaBlob(lookupPath);
      if (!mediaBlob || typeof mediaBlob.arrayBuffer !== "function") {
        continue;
      }
      const mediaBytes = new Uint8Array(await mediaBlob.arrayBuffer());
      if (!isValidWebpBytes(mediaBytes)) {
        throw new BackupError(
          `Повредена WebP снимка в локалния кеш (липсва RIFF/WEBP): ${item.id}`,
        );
      }
      const arcName = `media_webp/${item.id}.webp`;
      if (seenMediaNames.has(arcName)) {
        continue;
      }
      seenMediaNames.add(arcName);
      entries.push({
        name: arcName,
        bytes: mediaBytes,
      });
      mediaCount += 1;
    }
  }

  const zipBytes = buildStoredZip(entries);
  const filename = buildMasterBackupZipFilename(nowDate);
  const blob =
    typeof Blob === "function" ? new Blob([zipBytes], { type: "application/zip" }) : null;

  await storage.setMeta("last_backup_at", exportedAt);

  return {
    blob,
    zipBytes,
    filename,
    itemCount: bundle.items.length,
    mediaCount,
    sha256: bundle.bundle_sha256,
    exportedAt,
    bundle,
  };
}

/**
 * Trigger an offline browser file download for any Blob payload.
 */
export function triggerBlobDownload(filename, blob) {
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

/**
 * Check whether the current browser supports Web Share API Level 2 file sharing.
 */
export function canShareBackupFile(filename = "wardrobe_master_backup.zip") {
  if (
    typeof navigator === "undefined" ||
    typeof navigator.share !== "function" ||
    typeof navigator.canShare !== "function" ||
    typeof File !== "function"
  ) {
    return false;
  }
  try {
    const probe = new File([new Uint8Array([0x50, 0x4b, 0x05, 0x06])], filename, {
      type: "application/zip",
    });
    return Boolean(navigator.canShare({ files: [probe] }));
  } catch (err) {
    console.warn("navigator.canShare probe failed:", err);
    return false;
  }
}

/**
 * Share a Master Backup `.zip` via native share sheet when supported, or download directly.
 * Returns `{ method: "shared" | "downloaded" | "cancelled" }`.
 */
export async function shareOrDownloadBackupZip({ blob, filename }) {
  if (canShareBackupFile(filename) && typeof File === "function") {
    const file = new File([blob], filename, { type: "application/zip" });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          files: [file],
          title: filename,
          text: "Wardrobe Analyzer Master Backup (.zip)",
        });
        return { method: "shared" };
      } catch (err) {
        if (err && err.name === "AbortError") {
          return { method: "cancelled" };
        }
        console.warn("navigator.share failed, falling back to direct download:", err);
      }
    }
  }
  triggerBlobDownload(filename, blob);
  return { method: "downloaded" };
}

/**
 * Trigger an offline browser file download for a JSON backup string.
 */
export function triggerJsonDownload(filename, jsonText) {
  const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
  triggerBlobDownload(filename, blob);
}
