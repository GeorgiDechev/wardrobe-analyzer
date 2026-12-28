import assert from "node:assert/strict";
import test from "node:test";
import zlib from "node:zlib";

import { BackupError, importPhonePackZip, importWebpMediaFiles } from "../js/backup.js";
import {
  ChecksumMismatchError,
  buildSignedBundle,
  serializeBundleForExport,
} from "../js/crypto.js";
import { cloneDefaultTargetProfile, createPhoneGarment } from "../js/schema.js";
import {
  MAX_ZIP_FILE_BYTES,
  ZipReadError,
  crc32,
  extractPhonePackZip,
  isValidWebpBytes,
  parseZipArchive,
} from "../js/zip_reader.js";

/**
 * Minimal pure-JS ZIP builder for deterministic Node unit tests (STORED and DEFLATE).
 */
function buildTestZip(entries) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const rawData =
      entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data);
    const method = entry.method ?? 0;
    const useDataDescriptor = Boolean(entry.useDataDescriptor);
    const lfhFlag = 0x0800 | (useDataDescriptor ? 0x0008 : 0);
    const payload =
      method === 8
        ? new Uint8Array(zlib.deflateRawSync(rawData))
        : rawData;
    const entryCrc = entry.crcOverride !== undefined ? entry.crcOverride : crc32(rawData);
    const compSize = entry.compSizeOverride ?? payload.byteLength;
    const uncompSize = entry.uncompSizeOverride ?? rawData.byteLength;

    // Local File Header (30 bytes + name)
    const lfh = new Uint8Array(30 + nameBytes.byteLength);
    const lfhView = new DataView(lfh.buffer);
    lfhView.setUint32(0, 0x04034b50, true);
    lfhView.setUint16(4, 20, true); // version needed
    lfhView.setUint16(6, lfhFlag, true); // UTF-8 flag (+ optional Bit 3 Data Descriptor)
    lfhView.setUint16(8, method, true);
    lfhView.setUint16(10, 0, true);
    lfhView.setUint16(12, 0, true);
    lfhView.setUint32(14, useDataDescriptor ? 0 : entryCrc >>> 0, true);
    lfhView.setUint32(18, useDataDescriptor ? 0 : compSize >>> 0, true);
    lfhView.setUint32(22, useDataDescriptor ? 0 : uncompSize >>> 0, true);
    lfhView.setUint16(26, nameBytes.byteLength, true);
    lfhView.setUint16(28, 0, true);
    lfh.set(nameBytes, 30);

    localParts.push(lfh, payload);
    let dataDescLength = 0;
    if (useDataDescriptor) {
      const dd = new Uint8Array(16);
      const ddView = new DataView(dd.buffer);
      ddView.setUint32(0, 0x08074b50, true);
      ddView.setUint32(4, entryCrc >>> 0, true);
      ddView.setUint32(8, compSize >>> 0, true);
      ddView.setUint32(12, uncompSize >>> 0, true);
      localParts.push(dd);
      dataDescLength = dd.byteLength;
    }

    // Central Directory Header (46 bytes + name)
    const cdh = new Uint8Array(46 + nameBytes.byteLength);
    const cdhView = new DataView(cdh.buffer);
    cdhView.setUint32(0, 0x02014b50, true);
    cdhView.setUint16(4, 20, true);
    cdhView.setUint16(6, 20, true);
    cdhView.setUint16(8, lfhFlag, true);
    cdhView.setUint16(10, method, true);
    cdhView.setUint16(12, 0, true);
    cdhView.setUint16(14, 0, true);
    cdhView.setUint32(16, entryCrc >>> 0, true);
    cdhView.setUint32(20, compSize >>> 0, true);
    cdhView.setUint32(24, uncompSize >>> 0, true);
    cdhView.setUint16(28, nameBytes.byteLength, true);
    cdhView.setUint16(30, 0, true);
    cdhView.setUint16(32, 0, true);
    cdhView.setUint16(34, 0, true);
    cdhView.setUint16(36, 0, true);
    cdhView.setUint32(38, 0, true);
    cdhView.setUint32(42, offset >>> 0, true);
    cdh.set(nameBytes, 46);

    centralParts.push(cdh);
    offset += lfh.byteLength + payload.byteLength + dataDescLength;
  }

  const cdOffset = offset;
  let cdSize = 0;
  for (const part of centralParts) {
    cdSize += part.byteLength;
  }

  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(4, 0, true);
  eocdView.setUint16(6, 0, true);
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, cdSize >>> 0, true);
  eocdView.setUint32(16, cdOffset >>> 0, true);
  eocdView.setUint16(20, 0, true);

  const totalSize = cdOffset + cdSize + eocd.byteLength;
  const archive = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    archive.set(part, cursor);
    cursor += part.byteLength;
  }
  return archive.buffer;
}

function makeFakeWebp(payloadTag = "TEST") {
  const tagBytes = new TextEncoder().encode(payloadTag);
  const bytes = new Uint8Array(12 + tagBytes.byteLength);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  bytes.set([0x10, 0x00, 0x00, 0x00], 4);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  bytes.set(tagBytes, 12);
  return bytes;
}

async function buildSampleSignedBundle() {
  const sha1 = "a1".repeat(32);
  const id1 = sha1.slice(0, 16);
  const sha2 = "b2".repeat(32);
  const id2 = sha2.slice(0, 16);

  const items = [
    createPhoneGarment({
      id: id1,
      file_sha256: sha1,
      image_rel_path: `media_webp/${id1}.webp`,
      category: "tshirt",
      season: "all_season",
      color_primary: "white",
      style: "casual",
      notes: "Тениска ZIP тест",
      purchase_price_eur: 20.0,
      now: "2026-12-28T10:00:00Z",
    }),
    createPhoneGarment({
      id: id2,
      file_sha256: sha2,
      image_rel_path: `media_webp/${id2}.webp`,
      category: "shoes",
      season: "winter",
      color_primary: "black",
      style: "smart_casual",
      notes: "Зимни обувки ZIP тест",
      purchase_price_eur: 125.5,
      now: "2026-12-28T10:05:00Z",
    }),
  ];

  const bundle = await buildSignedBundle({
    targetProfile: cloneDefaultTargetProfile(),
    items,
    exportedAt: "2026-12-28T10:10:00Z",
  });
  const jsonBytes = new TextEncoder().encode(serializeBundleForExport(bundle));
  return { bundle, jsonBytes, id1, id2 };
}

test("CRC-32 matches standard IEEE 802.3 test vector ('123456789' -> 0xCBF43926)", () => {
  const bytes = new TextEncoder().encode("123456789");
  assert.equal(crc32(bytes), 0xcbf43926);
});

test("extractPhonePackZip extracts valid STORED ZIP with 0 missingMediaIds", async () => {
  const { bundle, jsonBytes, id1, id2 } = await buildSampleSignedBundle();
  const webp1 = makeFakeWebp("IMG1");
  const webp2 = makeFakeWebp("IMG2");

  const zipBuffer = buildTestZip([
    { name: "wardrobe_bundle.json", data: jsonBytes, method: 0 },
    { name: `media_webp/${id1}.webp`, data: webp1, method: 0 },
    { name: `media_webp/${id2}.webp`, data: webp2, method: 0 },
  ]);

  const result = await extractPhonePackZip(zipBuffer);
  assert.equal(result.computedSha256, bundle.bundle_sha256);
  assert.equal(result.bundle.items.length, 2);
  assert.equal(result.mediaEntries.length, 2);
  assert.deepEqual(result.missingMediaIds, []);
  assert.deepEqual(result.orphanMediaFiles, []);

  const byId = new Map(result.mediaEntries.map((entry) => [entry.id, entry]));
  assert.deepEqual(byId.get(id1).bytes, webp1);
  assert.equal(byId.get(id1).byteLength, webp1.byteLength);
  assert.equal(byId.get(id1).blob.type, "image/webp");
  assert.deepEqual(byId.get(id2).bytes, webp2);
});

test("extractPhonePackZip supports DEFLATE (method 8) ZIP archives", async () => {
  const { bundle, jsonBytes, id1, id2 } = await buildSampleSignedBundle();
  const webp1 = makeFakeWebp("DEFLATE_1");
  const webp2 = makeFakeWebp("DEFLATE_2");

  const zipBuffer = buildTestZip([
    { name: "wardrobe_bundle.json", data: jsonBytes, method: 8 },
    { name: `media_webp/${id1}.webp`, data: webp1, method: 8 },
    { name: `media_webp/${id2}.webp`, data: webp2, method: 8 },
  ]);

  const result = await extractPhonePackZip(zipBuffer);
  assert.equal(result.computedSha256, bundle.bundle_sha256);
  assert.equal(result.mediaEntries.length, 2);
  assert.deepEqual(result.missingMediaIds, []);
});

test("extractPhonePackZip reports missingMediaIds and orphanMediaFiles accurately", async () => {
  const { jsonBytes, id1, id2 } = await buildSampleSignedBundle();
  const webp1 = makeFakeWebp("ONLY_ONE");
  const orphanWebp = makeFakeWebp("ORPHAN");

  const zipBuffer = buildTestZip([
    { name: "wardrobe_bundle.json", data: jsonBytes, method: 0 },
    { name: `media_webp/${id1}.webp`, data: webp1, method: 0 },
    { name: "media_webp/ffffffffffffffff.webp", data: orphanWebp, method: 0 },
  ]);

  const result = await extractPhonePackZip(zipBuffer);
  assert.equal(result.mediaEntries.length, 1);
  assert.equal(result.mediaEntries[0].id, id1);
  assert.deepEqual(result.missingMediaIds, [id2]);
  assert.deepEqual(result.orphanMediaFiles, ["media_webp/ffffffffffffffff.webp"]);
});

test("extractPhonePackZip rejects corrupted CRC-32 fail-closed", async () => {
  const { jsonBytes, id1 } = await buildSampleSignedBundle();
  const webp1 = makeFakeWebp("CRC_TEST");

  const zipBuffer = buildTestZip([
    { name: "wardrobe_bundle.json", data: jsonBytes, method: 0 },
    {
      name: `media_webp/${id1}.webp`,
      data: webp1,
      method: 0,
      crcOverride: (crc32(webp1) ^ 0x000000ff) >>> 0,
    },
  ]);

  await assert.rejects(
    () => extractPhonePackZip(zipBuffer),
    (err) => err instanceof ZipReadError && /CRC-32 mismatch/i.test(err.message),
  );
});

test("extractPhonePackZip rejects zip-slip paths fail-closed", async () => {
  const { jsonBytes } = await buildSampleSignedBundle();
  const webp = makeFakeWebp("EVIL");

  for (const evilPath of [
    "../evil.webp",
    "media_webp/../../evil.webp",
    "/etc/passwd",
    "\\windows\\evil.webp",
    "C:/evil.webp",
  ]) {
    const zipBuffer = buildTestZip([
      { name: "wardrobe_bundle.json", data: jsonBytes, method: 0 },
      { name: evilPath, data: webp, method: 0 },
    ]);

    await assert.rejects(
      () => extractPhonePackZip(zipBuffer),
      (err) => err instanceof ZipReadError && /Zip-slip/i.test(err.message),
    );
  }
});

test("extractPhonePackZip rejects ZIP missing wardrobe_bundle.json fail-closed", async () => {
  const zipBuffer = buildTestZip([
    { name: "media_webp/a1a1a1a1a1a1a1a1.webp", data: makeFakeWebp("NO_BUNDLE"), method: 0 },
  ]);

  await assert.rejects(
    () => extractPhonePackZip(zipBuffer),
    (err) => err instanceof ZipReadError && /wardrobe_bundle\.json/i.test(err.message),
  );
});

test("extractPhonePackZip rejects invalid WebP bytes (missing RIFF/WEBP) fail-closed", async () => {
  const { jsonBytes, id1 } = await buildSampleSignedBundle();
  const notWebp = new TextEncoder().encode("NOT_A_VALID_WEBP_PAYLOAD");
  assert.equal(isValidWebpBytes(notWebp), false);

  const zipBuffer = buildTestZip([
    { name: "wardrobe_bundle.json", data: jsonBytes, method: 0 },
    { name: `media_webp/${id1}.webp`, data: notWebp, method: 0 },
  ]);

  await assert.rejects(
    () => extractPhonePackZip(zipBuffer),
    (err) => err instanceof ZipReadError && /RIFF\/WEBP/i.test(err.message),
  );
});

test("extractPhonePackZip rejects tampered bundle_sha256 inside ZIP fail-closed", async () => {
  const { bundle, id1 } = await buildSampleSignedBundle();
  const tampered = structuredClone(bundle);
  tampered.items[0].status = "declutter";
  const tamperedBytes = new TextEncoder().encode(serializeBundleForExport(tampered));

  const zipBuffer = buildTestZip([
    { name: "wardrobe_bundle.json", data: tamperedBytes, method: 0 },
    { name: `media_webp/${id1}.webp`, data: makeFakeWebp("OK_IMG"), method: 0 },
  ]);

  await assert.rejects(
    () => extractPhonePackZip(zipBuffer),
    (err) => err instanceof ChecksumMismatchError,
  );
});

test("importPhonePackZip persists garments/media & clears demo mode, and leaves DB untouched on error", async () => {
  const { bundle, jsonBytes, id1, id2 } = await buildSampleSignedBundle();
  const webp1 = makeFakeWebp("DB1");
  const webp2 = makeFakeWebp("DB2");

  const validZip = buildTestZip([
    { name: "wardrobe_bundle.json", data: jsonBytes, method: 0 },
    { name: `media_webp/${id1}.webp`, data: webp1, method: 0 },
    { name: `media_webp/${id2}.webp`, data: webp2, method: 0 },
  ]);

  const calls = [];
  const metaStore = new Map([["demo_mode_active", true]]);
  const mockDb = {
    async replaceAllFromBundle(payload) {
      calls.push({ op: "replaceAllFromBundle", count: payload.items.length });
      return { itemCount: payload.items.length, targetCount: payload.targetProfile.targets.length };
    },
    async putMediaBatch(records) {
      calls.push({ op: "putMediaBatch", count: records.length });
      return records.length;
    },
    async getMeta(key) {
      return metaStore.get(key) ?? null;
    },
    async setMeta(key, value) {
      calls.push({ op: "setMeta", key, value });
      metaStore.set(key, value);
    },
  };

  const report = await importPhonePackZip(mockDb, validZip);
  assert.equal(report.itemCount, 2);
  assert.equal(report.mediaLoadedCount, 2);
  assert.deepEqual(report.missingMediaIds, []);
  assert.deepEqual(report.orphanMediaFiles, []);
  assert.equal(report.computedSha256, bundle.bundle_sha256);
  assert.equal(metaStore.get("demo_mode_active"), false);
  assert.equal(calls.length, 3);

  // Now verify fail-closed: corrupted ZIP MUST NOT touch IndexedDB at all.
  const untouchedCalls = [];
  const untouchedDb = {
    async replaceAllFromBundle() {
      untouchedCalls.push("replaceAllFromBundle");
    },
    async putMediaBatch() {
      untouchedCalls.push("putMediaBatch");
    },
    async setMeta() {
      untouchedCalls.push("setMeta");
    },
  };
  const badZip = buildTestZip([
    { name: "wardrobe_bundle.json", data: jsonBytes, method: 0, crcOverride: 0x12345678 },
  ]);
  await assert.rejects(() => importPhonePackZip(untouchedDb, badZip), ZipReadError);
  assert.deepEqual(untouchedCalls, []);
});

test("importWebpMediaFiles fails visibly if Android-renamed files match zero garment IDs", async () => {
  const renamedBlob = new Blob([makeFakeWebp("RENAMED")], { type: "image/webp" });
  Object.defineProperty(renamedBlob, "name", { value: "1000048291.webp" });

  let putCalled = false;
  const mockDb = {
    async getAllGarments() {
      return [{ id: "a1a1a1a1a1a1a1a1", image_rel_path: "media_webp/a1a1a1a1a1a1a1a1.webp" }];
    },
    async putMediaBatch() {
      putCalled = true;
      return 1;
    },
  };

  await assert.rejects(
    () => importWebpMediaFiles([renamedBlob], mockDb),
    (err) => err instanceof BackupError && /\.zip/i.test(err.message),
  );
  assert.equal(putCalled, false);
});

test("extractPhonePackZip supports Bit 3 Data Descriptor ZIP entries", async () => {
  const { bundle, jsonBytes, id1, id2 } = await buildSampleSignedBundle();
  const webp1 = makeFakeWebp("BIT3_IMG1");
  const webp2 = makeFakeWebp("BIT3_IMG2");

  const zipBuffer = buildTestZip([
    { name: "wardrobe_bundle.json", data: jsonBytes, method: 8, useDataDescriptor: true },
    { name: `media_webp/${id1}.webp`, data: webp1, method: 0, useDataDescriptor: true },
    { name: `media_webp/${id2}.webp`, data: webp2, method: 8, useDataDescriptor: true },
  ]);

  const result = await extractPhonePackZip(zipBuffer);
  assert.equal(result.computedSha256, bundle.bundle_sha256);
  assert.equal(result.mediaEntries.length, 2);
  assert.deepEqual(result.missingMediaIds, []);
  const byId = new Map(result.mediaEntries.map((entry) => [entry.id, entry]));
  assert.deepEqual(byId.get(id1).bytes, webp1);
  assert.deepEqual(byId.get(id2).bytes, webp2);
});

test("parseZipArchive rejects ZIP64 sentinel values fail-closed", async () => {
  const base = buildTestZip([
    { name: "test.txt", data: new TextEncoder().encode("hello"), method: 0 },
  ]);

  // 1) EOCD totalEntries === 0xFFFF sentinel
  const eocdEntriesSentinel = new Uint8Array(base.slice(0));
  const eocdView1 = new DataView(eocdEntriesSentinel.buffer);
  const eocdOff = eocdEntriesSentinel.byteLength - 22;
  eocdView1.setUint16(eocdOff + 10, 0xffff, true);
  await assert.rejects(
    () => parseZipArchive(eocdEntriesSentinel.buffer),
    (err) => err instanceof ZipReadError && /ZIP64/i.test(err.message),
  );

  // 2) EOCD cdOffset === 0xFFFFFFFF sentinel
  const eocdOffsetSentinel = new Uint8Array(base.slice(0));
  const eocdView2 = new DataView(eocdOffsetSentinel.buffer);
  eocdView2.setUint32(eocdOff + 16, 0xffffffff, true);
  await assert.rejects(
    () => parseZipArchive(eocdOffsetSentinel.buffer),
    (err) => err instanceof ZipReadError && /ZIP64/i.test(err.message),
  );

  // 3) Central Directory uncompressedSize === 0xFFFFFFFF sentinel
  const cdSizeSentinel = new Uint8Array(base.slice(0));
  const cdView = new DataView(cdSizeSentinel.buffer);
  const cdOff = cdView.getUint32(eocdOff + 16, true);
  cdView.setUint32(cdOff + 24, 0xffffffff, true);
  await assert.rejects(
    () => parseZipArchive(cdSizeSentinel.buffer),
    (err) => err instanceof ZipReadError && /ZIP64/i.test(err.message),
  );
});

test("ZIP bomb protection rejects oversized declared size, oversized file, and mid-stream DEFLATE expansion", async () => {
  // 1) importPhonePackZip checks file.size <= MAX_ZIP_FILE_BYTES BEFORE calling arrayBuffer()
  let arrayBufferCalled = false;
  const fakeHugeFile = {
    name: "huge.zip",
    size: MAX_ZIP_FILE_BYTES + 1,
    async arrayBuffer() {
      arrayBufferCalled = true;
      return new ArrayBuffer(0);
    },
  };
  await assert.rejects(
    () => importPhonePackZip({}, fakeHugeFile),
    (err) => err instanceof BackupError,
  );
  assert.equal(arrayBufferCalled, false);

  // 2) DEFLATE zip bomb: declare uncompressed size = 100 bytes, actual payload = 64 KB of zeroes
  const realPayload = new Uint8Array(64 * 1024);
  const deceptiveZip = buildTestZip([
    { name: "bomb.bin", data: realPayload, method: 8, uncompSizeOverride: 100 },
  ]);
  await assert.rejects(
    () => parseZipArchive(deceptiveZip),
    (err) => err instanceof ZipReadError && /ZIP bomb/i.test(err.message),
  );

  // 3) Archive exceeding maxTotalUncompressedBytes limit
  const moderateZip = buildTestZip([
    { name: "big.bin", data: new Uint8Array(4096), method: 8 },
  ]);
  await assert.rejects(
    () => parseZipArchive(moderateZip, { maxTotalUncompressedBytes: 1024 }),
    (err) => err instanceof ZipReadError && /ZIP bomb/i.test(err.message),
  );
});

test("extractPhonePackZip with keepBytes: false drops raw bytes while retaining Blob, and importPhonePackZip reports progress", async () => {
  const { jsonBytes, id1, id2 } = await buildSampleSignedBundle();
  const webp1 = makeFakeWebp("MEM1");
  const webp2 = makeFakeWebp("MEM2");

  const zipBuffer = buildTestZip([
    { name: "wardrobe_bundle.json", data: jsonBytes, method: 0 },
    { name: `media_webp/${id1}.webp`, data: webp1, method: 0 },
    { name: `media_webp/${id2}.webp`, data: webp2, method: 0 },
  ]);

  const extracted = await extractPhonePackZip(zipBuffer, { keepBytes: false });
  assert.equal(extracted.mediaEntries.length, 2);
  for (const entry of extracted.mediaEntries) {
    assert.equal(entry.bytes, null);
    assert.ok(entry.blob instanceof Blob);
    assert.equal(entry.blob.type, "image/webp");
    assert.ok(entry.byteLength > 12);
  }

  const events = [];
  const mockDb = {
    async replaceAllFromBundle(payload) {
      return { itemCount: payload.items.length, targetCount: payload.targetProfile.targets.length };
    },
    async putMediaBatch(records, opts) {
      if (opts && typeof opts.onProgress === "function") {
        opts.onProgress(1, records.length);
        opts.onProgress(records.length, records.length);
      }
      return records.length;
    },
    async getMeta() {
      return false;
    },
    async setMeta() {
      return undefined;
    },
  };
  await importPhonePackZip(mockDb, zipBuffer, {
    keepBytes: false,
    onProgress: (phase, done, total) => events.push({ phase, done, total }),
  });
  assert.ok(events.some((e) => e.phase === "extracting"));
  assert.ok(events.some((e) => e.phase === "saving_media" && e.done === 2 && e.total === 2));
});
