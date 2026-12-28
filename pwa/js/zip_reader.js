/**
 * Zero-dependency Pure-JS ZIP Reader and Phone Pack Extractor.
 *
 * Works identically in modern browsers and Node 22 (0 DOM dependencies, 0 npm packages).
 *
 * Fail-closed guarantees:
 *   - Validates EOCD (0x06054b50), Central Directory (0x02014b50), and Local File Header (0x04034b50)
 *   - Supports method 0 (STORED) and method 8 (DEFLATE via DecompressionStream("deflate-raw"))
 *   - Rejects zip-slip paths ("..", leading "/" or "\\", ":") and duplicate entry paths
 *   - Verifies IEEE 802.3 CRC-32 (0xEDB88320) and uncompressed size for every entry
 *   - Verifies `wardrobe_bundle.json` canonical SHA-256 via `verifyBundleIntegrity`
 *   - Verifies WebP magic bytes ("RIFF" at 0..3 and "WEBP" at 8..11) for all media_webp/*.webp files
 */

import { verifyBundleIntegrity } from "./crypto.js";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_DIR_SIGNATURE = 0x02014b50;
const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;

const COMPRESSION_STORED = 0;
const COMPRESSION_DEFLATE = 8;

const MIN_EOCD_SIZE = 22;
const MAX_EOCD_COMMENT_LENGTH = 65535;
const CENTRAL_DIR_HEADER_SIZE = 46;
const LOCAL_FILE_HEADER_SIZE = 30;

export class ZipReadError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = "ZipReadError";
    if (cause) {
      this.cause = cause;
    }
  }
}

/**
 * Precomputed IEEE 802.3 CRC-32 lookup table (reflected polynomial 0xEDB88320).
 */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/**
 * Compute standard unsigned IEEE 802.3 CRC-32 over a Uint8Array / ArrayBuffer.
 */
export function crc32(input) {
  const bytes = toUint8Array(input);
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Check WebP container magic bytes: "RIFF" at offset 0..3 and "WEBP" at offset 8..11.
 */
export function isValidWebpBytes(input) {
  if (!input) {
    return false;
  }
  let bytes;
  try {
    bytes = toUint8Array(input);
  } catch (err) {
    if (err instanceof ZipReadError) {
      return false;
    }
    throw err;
  }
  if (bytes.byteLength < 12) {
    return false;
  }
  return (
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  );
}

function toUint8Array(input) {
  if (input instanceof Uint8Array) {
    return input;
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input);
  }
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new ZipReadError("Expected an ArrayBuffer or TypedArray containing ZIP bytes.");
}

function formatHex32(value) {
  return `0x${(value >>> 0).toString(16).padStart(8, "0")}`;
}

/**
 * Fail-closed zip-slip path validator.
 */
function validateEntryPath(entryPath) {
  if (typeof entryPath !== "string" || entryPath.length === 0) {
    throw new ZipReadError("ZIP archive contains an empty entry path.");
  }
  if (entryPath.includes("\0")) {
    throw new ZipReadError(`ZIP entry path contains NUL byte: "${entryPath}".`);
  }
  if (entryPath.includes("..")) {
    throw new ZipReadError(`Zip-slip rejected (contains ".."): "${entryPath}".`);
  }
  if (entryPath.startsWith("/") || entryPath.startsWith("\\")) {
    throw new ZipReadError(`Zip-slip rejected (leading slash): "${entryPath}".`);
  }
  if (entryPath.includes(":")) {
    throw new ZipReadError(`Zip-slip rejected (contains ":"): "${entryPath}".`);
  }
}

function findEocdOffset(bytes, view) {
  if (bytes.byteLength < MIN_EOCD_SIZE) {
    throw new ZipReadError(
      `Invalid or truncated ZIP archive: expected at least ${MIN_EOCD_SIZE} bytes, got ${bytes.byteLength}.`,
    );
  }
  const minOffset = Math.max(0, bytes.byteLength - MIN_EOCD_SIZE - MAX_EOCD_COMMENT_LENGTH);
  for (let offset = bytes.byteLength - MIN_EOCD_SIZE; offset >= minOffset; offset -= 1) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) {
      const commentLen = view.getUint16(offset + 20, true);
      if (offset + MIN_EOCD_SIZE + commentLen === bytes.byteLength) {
        return offset;
      }
    }
  }
  throw new ZipReadError(
    "Invalid ZIP archive: End of Central Directory (EOCD 0x06054b50) signature not found.",
  );
}

async function inflateRawBytes(compressedBytes, entryPath) {
  if (typeof globalThis.DecompressionStream !== "function") {
    throw new ZipReadError(
      `Cannot decompress DEFLATE entry "${entryPath}": DecompressionStream is unavailable in this runtime.`,
    );
  }
  try {
    const stream = new globalThis.DecompressionStream("deflate-raw");
    const writer = stream.writable.getWriter();
    const writePromise = writer.write(compressedBytes).then(() => writer.close());

    const reader = stream.readable.getReader();
    const chunks = [];
    let totalLength = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      chunks.push(chunk);
      totalLength += chunk.byteLength;
    }
    await writePromise;

    const output = new Uint8Array(totalLength);
    let cursor = 0;
    for (const chunk of chunks) {
      output.set(chunk, cursor);
      cursor += chunk.byteLength;
    }
    return output;
  } catch (err) {
    throw new ZipReadError(
      `DEFLATE decompression failed for "${entryPath}": ${err.message}`,
      err,
    );
  }
}

/**
 * Parse and fail-closed verify all entries in a standard ZIP archive.
 * Returns a Map<string, { name, bytes, crc32, size, compressionMethod, isDirectory }>.
 */
export async function parseZipArchive(arrayBuffer) {
  const bytes = toUint8Array(arrayBuffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

  const eocdOffset = findEocdOffset(bytes, view);
  const diskNumber = view.getUint16(eocdOffset + 4, true);
  const cdStartDisk = view.getUint16(eocdOffset + 6, true);
  const entriesOnDisk = view.getUint16(eocdOffset + 8, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (diskNumber !== 0 || cdStartDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new ZipReadError("Multi-disk ZIP archives are not supported.");
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ZipReadError("ZIP64 archives are not supported.");
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new ZipReadError(
      "Truncated or corrupted ZIP archive: Central Directory extends past EOCD.",
    );
  }

  const cdEnd = cdOffset + cdSize;
  const cdRecords = [];
  const seenNames = new Set();
  let offset = cdOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    if (offset + CENTRAL_DIR_HEADER_SIZE > cdEnd) {
      throw new ZipReadError("Truncated ZIP Central Directory entry.");
    }
    const sig = view.getUint32(offset, true);
    if (sig !== CENTRAL_DIR_SIGNATURE) {
      throw new ZipReadError(
        `Invalid Central Directory header signature at offset ${offset}: ${formatHex32(sig)}.`,
      );
    }

    const generalPurposeFlag = view.getUint16(offset + 8, true);
    const compressionMethod = view.getUint16(offset + 10, true);
    const expectedCrc32 = view.getUint32(offset + 16, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);

    if ((generalPurposeFlag & 0x01) !== 0) {
      throw new ZipReadError("Encrypted ZIP entries are not supported.");
    }

    const nameStart = offset + CENTRAL_DIR_HEADER_SIZE;
    const recordEnd = nameStart + nameLength + extraLength + commentLength;
    if (recordEnd > cdEnd) {
      throw new ZipReadError("Truncated ZIP Central Directory entry metadata.");
    }

    let entryPath;
    try {
      entryPath = utf8Decoder.decode(bytes.subarray(nameStart, nameStart + nameLength));
    } catch (err) {
      throw new ZipReadError("ZIP entry path is not valid UTF-8.", err);
    }

    validateEntryPath(entryPath);
    if (seenNames.has(entryPath)) {
      throw new ZipReadError(`Duplicate ZIP entry path detected: "${entryPath}".`);
    }
    seenNames.add(entryPath);

    cdRecords.push({
      entryPath,
      compressionMethod,
      expectedCrc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });

    offset = recordEnd;
  }

  if (offset !== cdEnd) {
    throw new ZipReadError(
      "Corrupted ZIP Central Directory: declared size does not match parsed entries.",
    );
  }

  const entries = new Map();

  for (const record of cdRecords) {
    const lfhOffset = record.localHeaderOffset;
    if (lfhOffset + LOCAL_FILE_HEADER_SIZE > cdOffset) {
      throw new ZipReadError(
        `Truncated Local File Header for "${record.entryPath}" at offset ${lfhOffset}.`,
      );
    }
    const lfhSig = view.getUint32(lfhOffset, true);
    if (lfhSig !== LOCAL_FILE_HEADER_SIGNATURE) {
      throw new ZipReadError(
        `Invalid Local File Header signature for "${record.entryPath}": ${formatHex32(lfhSig)}.`,
      );
    }

    const lfhFlag = view.getUint16(lfhOffset + 6, true);
    const lfhMethod = view.getUint16(lfhOffset + 8, true);
    const lfhCrc32 = view.getUint32(lfhOffset + 14, true);
    const lfhCompressedSize = view.getUint32(lfhOffset + 18, true);
    const lfhUncompressedSize = view.getUint32(lfhOffset + 22, true);
    const lfhNameLength = view.getUint16(lfhOffset + 26, true);
    const lfhExtraLength = view.getUint16(lfhOffset + 28, true);

    if (lfhMethod !== record.compressionMethod) {
      throw new ZipReadError(
        `Compression method mismatch between Local Header and Central Directory for "${record.entryPath}".`,
      );
    }
    if ((lfhFlag & 0x08) === 0) {
      if (
        lfhCrc32 !== record.expectedCrc32 ||
        lfhCompressedSize !== record.compressedSize ||
        lfhUncompressedSize !== record.uncompressedSize
      ) {
        throw new ZipReadError(
          `Header metadata mismatch between Local Header and Central Directory for "${record.entryPath}".`,
        );
      }
    }

    const dataStart = lfhOffset + LOCAL_FILE_HEADER_SIZE + lfhNameLength + lfhExtraLength;
    const dataEnd = dataStart + record.compressedSize;
    if (dataStart > cdOffset || dataEnd > cdOffset) {
      throw new ZipReadError(
        `Truncated ZIP payload for "${record.entryPath}": data extends past Central Directory.`,
      );
    }

    let uncompressedBytes;
    if (record.compressionMethod === COMPRESSION_STORED) {
      if (record.compressedSize !== record.uncompressedSize) {
        throw new ZipReadError(
          `Corrupted STORED entry "${record.entryPath}": compressed size (${record.compressedSize}) != uncompressed size (${record.uncompressedSize}).`,
        );
      }
      uncompressedBytes = bytes.slice(dataStart, dataEnd);
    } else if (record.compressionMethod === COMPRESSION_DEFLATE) {
      const compressedSlice = bytes.subarray(dataStart, dataEnd);
      uncompressedBytes = await inflateRawBytes(compressedSlice, record.entryPath);
    } else {
      throw new ZipReadError(
        `Unsupported ZIP compression method ${record.compressionMethod} for "${record.entryPath}".`,
      );
    }

    if (uncompressedBytes.byteLength !== record.uncompressedSize) {
      throw new ZipReadError(
        `Uncompressed size mismatch for "${record.entryPath}": expected ${record.uncompressedSize}, got ${uncompressedBytes.byteLength}.`,
      );
    }

    const actualCrc32 = crc32(uncompressedBytes);
    if (actualCrc32 !== record.expectedCrc32) {
      throw new ZipReadError(
        `CRC-32 mismatch for "${record.entryPath}": expected ${formatHex32(record.expectedCrc32)}, got ${formatHex32(actualCrc32)}.`,
      );
    }

    entries.set(record.entryPath, {
      name: record.entryPath,
      bytes: uncompressedBytes,
      crc32: actualCrc32,
      size: uncompressedBytes.byteLength,
      compressionMethod: record.compressionMethod,
      isDirectory: record.entryPath.endsWith("/"),
    });
  }

  return entries;
}

/**
 * Unpack and fail-closed verify a PC-exported `wardrobe_phone_pack.zip`.
 *
 * Returns:
 *   { bundle, computedSha256, mediaEntries, missingMediaIds, orphanMediaFiles }
 */
export async function extractPhonePackZip(arrayBuffer) {
  const entries = await parseZipArchive(arrayBuffer);

  const bundleEntry = entries.get("wardrobe_bundle.json");
  if (!bundleEntry || bundleEntry.isDirectory) {
    throw new ZipReadError(
      'ZIP пакетът не съдържа задължителния файл "wardrobe_bundle.json".',
    );
  }

  let bundleText;
  try {
    bundleText = new TextDecoder("utf-8", { fatal: true }).decode(bundleEntry.bytes);
  } catch (err) {
    throw new ZipReadError("wardrobe_bundle.json в ZIP пакета не е валиден UTF-8 текст.", err);
  }

  let rawBundle;
  try {
    rawBundle = JSON.parse(bundleText);
  } catch (err) {
    throw new ZipReadError(
      `Повреден JSON в wardrobe_bundle.json вътре в ZIP пакета: ${err.message}`,
      err,
    );
  }

  // 100% SHA-256 parity and strict schema validation (fail-closed).
  const { bundle, computedSha256 } = await verifyBundleIntegrity(rawBundle);

  const bundleItemIds = new Set(bundle.items.map((item) => item.id));
  const matchedIds = new Set();
  const mediaEntries = [];
  const orphanMediaFiles = [];

  const sortedNames = Array.from(entries.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  for (const name of sortedNames) {
    const entry = entries.get(name);
    if (!entry || entry.isDirectory) {
      continue;
    }
    if (!name.startsWith("media_webp/") || !name.toLowerCase().endsWith(".webp")) {
      continue;
    }

    const filename = name.slice("media_webp/".length);
    if (!filename || filename.includes("/") || filename.length <= 5) {
      throw new ZipReadError(`Невалиден път за WebP снимка в ZIP пакета: "${name}".`);
    }

    if (!isValidWebpBytes(entry.bytes)) {
      throw new ZipReadError(
        `Повредена WebP снимка в ZIP пакета (липсва RIFF/WEBP сигнатура): "${name}".`,
      );
    }

    const id = filename.slice(0, -5);
    const blob =
      typeof Blob === "function" ? new Blob([entry.bytes], { type: "image/webp" }) : null;

    if (bundleItemIds.has(id)) {
      matchedIds.add(id);
      mediaEntries.push({
        id,
        filename,
        blob,
        bytes: entry.bytes,
        byteLength: entry.bytes.byteLength,
      });
    } else {
      orphanMediaFiles.push(name);
    }
  }

  const missingMediaIds = bundle.items
    .filter((item) => !matchedIds.has(item.id))
    .map((item) => item.id);

  return {
    bundle,
    computedSha256,
    mediaEntries,
    missingMediaIds,
    orphanMediaFiles,
  };
}
