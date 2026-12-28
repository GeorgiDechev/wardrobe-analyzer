/**
 * IndexedDB persistence wrapper for `wardrobe_analyzer_db`.
 *
 * Object stores:
 *   1. `garments` (keyPath: "id")
 *   2. `media`    (keyPath: "image_rel_path") — WebP Blob records for 100% offline display
 *   3. `meta`     (keyPath: "key")            — target_profile, schema_version, timestamps
 */

import {
  SCHEMA_VERSION,
  cloneDefaultTargetProfile,
  validateGarment,
  validateTargetProfile,
} from "./schema.js";

export const DB_NAME = "wardrobe_analyzer_db";
export const DB_VERSION = 1;
export const MEDIA_BATCH_CHUNK_SIZE = 50;

export class DatabaseError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = "DatabaseError";
    if (cause) {
      this.cause = cause;
    }
  }
}

let dbPromise = null;

function wrapRequest(request, errorContext) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      reject(
        new DatabaseError(
          `${errorContext}: ${request.error ? request.error.message : "unknown IndexedDB error"}`,
          request.error,
        ),
      );
    };
  });
}

function awaitTransaction(tx, errorContext) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => {
      reject(
        new DatabaseError(
          `${errorContext}: ${tx.error ? tx.error.message : "transaction error"}`,
          tx.error,
        ),
      );
    };
    tx.onabort = () => {
      reject(
        new DatabaseError(
          `${errorContext}: transaction aborted (${tx.error ? tx.error.message : "aborted"})`,
          tx.error,
        ),
      );
    };
  });
}

/**
 * Open (or upgrade) `wardrobe_analyzer_db` and ensure default target_profile is seeded.
 */
export async function openDatabase() {
  if (!globalThis.indexedDB) {
    throw new DatabaseError("IndexedDB is not supported in this browser environment.");
  }

  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = globalThis.indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("garments")) {
          const garmentStore = db.createObjectStore("garments", { keyPath: "id" });
          garmentStore.createIndex("by_sha256", "file_sha256", { unique: true });
          garmentStore.createIndex("by_status", "status", { unique: false });
          garmentStore.createIndex("by_review_state", "review_state", { unique: false });
          garmentStore.createIndex("by_category", "category", { unique: false });
        }
        if (!db.objectStoreNames.contains("media")) {
          db.createObjectStore("media", { keyPath: "image_rel_path" });
        }
        if (!db.objectStoreNames.contains("meta")) {
          db.createObjectStore("meta", { keyPath: "key" });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        dbPromise = null;
        reject(
          new DatabaseError(
            `Failed to open IndexedDB "${DB_NAME}": ${
              request.error ? request.error.message : "unknown error"
            }`,
            request.error,
          ),
        );
      };
    });
  }

  const db = await dbPromise;
  await ensureInitialMeta(db);
  return db;
}

async function ensureInitialMeta(db) {
  const existingProfile = await getMetaFromDb(db, "target_profile");
  const existingSchema = await getMetaFromDb(db, "schema_version");
  if (existingProfile && existingSchema) {
    return;
  }

  const tx = db.transaction(["meta"], "readwrite");
  const store = tx.objectStore("meta");
  if (!existingProfile) {
    store.put({ key: "target_profile", value: cloneDefaultTargetProfile() });
  }
  if (!existingSchema) {
    store.put({ key: "schema_version", value: SCHEMA_VERSION });
  }
  await awaitTransaction(tx, "Seeding initial metadata");
}

async function getMetaFromDb(db, key) {
  const tx = db.transaction(["meta"], "readonly");
  const record = await wrapRequest(
    tx.objectStore("meta").get(key),
    `Reading meta key "${key}"`,
  );
  return record ? record.value : null;
}

export async function getMeta(key) {
  const db = await openDatabase();
  return getMetaFromDb(db, key);
}

export async function setMeta(key, value) {
  const db = await openDatabase();
  const tx = db.transaction(["meta"], "readwrite");
  tx.objectStore("meta").put({ key, value });
  await awaitTransaction(tx, `Writing meta key "${key}"`);
}

export async function deleteMeta(key) {
  const db = await openDatabase();
  const tx = db.transaction(["meta"], "readwrite");
  tx.objectStore("meta").delete(key);
  await awaitTransaction(tx, `Deleting meta key "${key}"`);
}

export async function getAllMeta() {
  const db = await openDatabase();
  const tx = db.transaction(["meta"], "readonly");
  const rows = await wrapRequest(tx.objectStore("meta").getAll(), "Reading all metadata");
  const result = {};
  for (const row of rows) {
    result[row.key] = row.value;
  }
  return result;
}

export async function getTargetProfile() {
  const stored = await getMeta("target_profile");
  if (stored) {
    return validateTargetProfile(stored);
  }
  const fallback = cloneDefaultTargetProfile();
  await setMeta("target_profile", fallback);
  return fallback;
}

export async function setTargetProfile(targetProfile) {
  const validated = validateTargetProfile(targetProfile);
  await setMeta("target_profile", validated);
  return validated;
}

/**
 * Return all garments ordered deterministically by `id` ascending.
 */
export async function getAllGarments() {
  const db = await openDatabase();
  const tx = db.transaction(["garments"], "readonly");
  const items = await wrapRequest(tx.objectStore("garments").getAll(), "Listing garments");
  items.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return items;
}

export async function getGarmentById(id) {
  const db = await openDatabase();
  const tx = db.transaction(["garments"], "readonly");
  const record = await wrapRequest(tx.objectStore("garments").get(id), `Reading garment "${id}"`);
  return record || null;
}

export async function getGarmentBySha256(fileSha256) {
  const db = await openDatabase();
  const tx = db.transaction(["garments"], "readonly");
  const index = tx.objectStore("garments").index("by_sha256");
  const record = await wrapRequest(
    index.get(fileSha256),
    `Lookup garment by SHA-256 "${fileSha256}"`,
  );
  return record || null;
}

export async function putGarment(garment) {
  const validated = validateGarment(garment);
  const db = await openDatabase();
  const tx = db.transaction(["garments"], "readwrite");
  tx.objectStore("garments").put(validated);
  await awaitTransaction(tx, `Saving garment "${validated.id}"`);
  return validated;
}

/**
 * Atomically save a newly captured garment and its WebP Blob in one transaction.
 */
export async function putGarmentWithMedia(garment, mediaRecord) {
  const validated = validateGarment(garment);
  if (!mediaRecord || !mediaRecord.image_rel_path || !(mediaRecord.blob instanceof Blob)) {
    throw new DatabaseError("putGarmentWithMedia requires a valid mediaRecord with a Blob.");
  }

  const db = await openDatabase();
  const tx = db.transaction(["garments", "media"], "readwrite");
  tx.objectStore("garments").put(validated);
  tx.objectStore("media").put({
    image_rel_path: mediaRecord.image_rel_path,
    blob: mediaRecord.blob,
    mime_type: mediaRecord.mime_type || "image/webp",
    size_bytes: mediaRecord.blob.size,
    updated_at: validated.updated_at,
  });
  await awaitTransaction(tx, `Saving garment "${validated.id}" with WebP media`);
  return validated;
}

/**
 * Atomically replace `garments` and `target_profile` from an already verified bundle.
 * Validation runs BEFORE the transaction opens so any failure leaves IndexedDB untouched.
 */
export async function replaceAllFromBundle({
  targetProfile,
  items,
  schemaVersion = SCHEMA_VERSION,
  importTimestamp,
}) {
  const validatedProfile = validateTargetProfile(targetProfile);
  const validatedItems = items.map((item, idx) => validateGarment(item, `items[${idx}]`));

  const db = await openDatabase();
  const tx = db.transaction(["garments", "meta"], "readwrite");
  const garmentStore = tx.objectStore("garments");
  const metaStore = tx.objectStore("meta");

  garmentStore.clear();
  for (const garment of validatedItems) {
    garmentStore.put(garment);
  }
  metaStore.put({ key: "target_profile", value: validatedProfile });
  metaStore.put({ key: "schema_version", value: schemaVersion });
  if (importTimestamp) {
    metaStore.put({ key: "last_import_at", value: importTimestamp });
  }

  await awaitTransaction(tx, "Replacing wardrobe from verified bundle");
  return {
    itemCount: validatedItems.length,
    targetCount: validatedProfile.targets.length,
  };
}

export async function putMediaBatch(dbOrRecords, maybeRecords, maybeOptions = {}) {
  const hasExplicitDb = !Array.isArray(dbOrRecords) && dbOrRecords !== null && dbOrRecords !== undefined;
  const records = hasExplicitDb ? maybeRecords : dbOrRecords;
  const options = hasExplicitDb ? maybeOptions : maybeRecords || {};

  if (!Array.isArray(records) || records.length === 0) {
    return 0;
  }

  for (const rec of records) {
    if (!rec || !rec.image_rel_path || !(rec.blob instanceof Blob) || rec.blob.size === 0) {
      throw new DatabaseError(`Invalid media record for "${String(rec && rec.image_rel_path)}".`);
    }
  }

  const chunkSize =
    options && Number.isInteger(options.chunkSize) && options.chunkSize > 0
      ? options.chunkSize
      : MEDIA_BATCH_CHUNK_SIZE;
  const onProgress =
    options && typeof options.onProgress === "function" ? options.onProgress : null;

  const db = hasExplicitDb ? dbOrRecords : await openDatabase();
  const total = records.length;
  let done = 0;

  for (let start = 0; start < total; start += chunkSize) {
    const chunk = records.slice(start, start + chunkSize);
    const tx = db.transaction(["media"], "readwrite");
    const store = tx.objectStore("media");
    for (const rec of chunk) {
      store.put({
        image_rel_path: rec.image_rel_path,
        blob: rec.blob,
        mime_type: rec.mime_type || "image/webp",
        size_bytes: rec.blob.size,
        updated_at: rec.updated_at,
      });
    }
    await awaitTransaction(tx, `Saving WebP media chunk (${done + 1}..${done + chunk.length}/${total})`);
    done += chunk.length;
    if (onProgress) {
      onProgress(done, total);
    }
  }
  return done;
}

export async function getMediaBlob(imageRelPath) {
  if (!imageRelPath) {
    return null;
  }
  const db = await openDatabase();
  const tx = db.transaction(["media"], "readonly");
  const record = await wrapRequest(
    tx.objectStore("media").get(imageRelPath),
    `Reading media "${imageRelPath}"`,
  );
  return record && record.blob instanceof Blob ? record.blob : null;
}

export async function getMediaCount() {
  const db = await openDatabase();
  const tx = db.transaction(["media"], "readonly");
  return wrapRequest(tx.objectStore("media").count(), "Counting stored WebP media");
}

export async function clearGarments() {
  const db = await openDatabase();
  const tx = db.transaction(["garments"], "readwrite");
  tx.objectStore("garments").clear();
  await awaitTransaction(tx, "Clearing all garments");
}

export async function clearMedia() {
  const db = await openDatabase();
  const tx = db.transaction(["media"], "readwrite");
  tx.objectStore("media").clear();
  await awaitTransaction(tx, "Clearing all WebP media");
}

export const dbApi = Object.freeze({
  openDatabase,
  getMeta,
  setMeta,
  deleteMeta,
  getAllMeta,
  getTargetProfile,
  setTargetProfile,
  getAllGarments,
  getGarmentById,
  getGarmentBySha256,
  putGarment,
  putGarmentWithMedia,
  replaceAllFromBundle,
  putMediaBatch,
  getMediaBlob,
  getMediaCount,
  clearGarments,
  clearMedia,
});
