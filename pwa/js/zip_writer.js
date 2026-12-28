/**
 * Zero-dependency Pure-JS ZIP Writer (ZIP_STORED, method 0, UTF-8 flag).
 *
 * Works identically in modern browsers and Node 22 (0 DOM dependencies, 0 npm packages).
 * Reuses `crc32()` from `zip_reader.js` to avoid duplicating the IEEE 802.3 CRC-32 table.
 *
 * Output is readable 1:1 by both `pwa/js/zip_reader.js` and Python stdlib `zipfile.ZipFile`.
 */

import { crc32 } from "./zip_reader.js";

const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_DIR_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;

const ZIP_VERSION_NEEDED = 20;
const ZIP_VERSION_MADE_BY = 20;
const UTF8_FLAG = 0x0800;
const COMPRESSION_STORED = 0;

// Deterministic MS-DOS timestamp for 2026-01-01 00:00:00 (matches cli/exporter.py).
const DOS_MOD_TIME = 0x0000;
const DOS_MOD_DATE = 0x5c21;

const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;

export class ZipWriteError extends Error {
  constructor(message) {
    super(message);
    this.name = "ZipWriteError";
  }
}

function toUint8Array(bytes, entryName) {
  if (bytes instanceof Uint8Array) {
    return bytes;
  }
  if (bytes instanceof ArrayBuffer) {
    return new Uint8Array(bytes);
  }
  if (ArrayBuffer.isView(bytes)) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  throw new ZipWriteError(
    `ZIP entry "${entryName}" must provide bytes as Uint8Array or ArrayBuffer.`,
  );
}

function validateWriterEntryPath(entryPath) {
  if (typeof entryPath !== "string" || entryPath.length === 0) {
    throw new ZipWriteError("ZIP entry path must be a non-empty string.");
  }
  if (entryPath.includes("\0")) {
    throw new ZipWriteError(`ZIP entry path contains NUL byte: "${entryPath}".`);
  }
  if (entryPath.includes("\\")) {
    throw new ZipWriteError(`ZIP entry path must use POSIX "/" separators: "${entryPath}".`);
  }
  if (entryPath.includes("..")) {
    throw new ZipWriteError(`Zip-slip rejected (contains ".."): "${entryPath}".`);
  }
  if (entryPath.startsWith("/")) {
    throw new ZipWriteError(`Zip-slip rejected (leading "/"): "${entryPath}".`);
  }
  if (entryPath.endsWith("/")) {
    throw new ZipWriteError(`ZIP file entry path must not end with "/": "${entryPath}".`);
  }
  if (entryPath.includes(":")) {
    throw new ZipWriteError(`Zip-slip rejected (contains ":"): "${entryPath}".`);
  }
  const segments = entryPath.split("/");
  for (const seg of segments) {
    if (seg.length === 0 || seg === ".") {
      throw new ZipWriteError(`ZIP entry path contains invalid segment: "${entryPath}".`);
    }
  }
}

/**
 * Build a deterministic ZIP_STORED archive from `{ name: string, bytes: Uint8Array }[]`.
 *
 * Fail-closed checks:
 *   - Rejects empty or non-array inputs
 *   - Rejects zip-slip paths ("..", leading "/", "\\", ":", NUL) and duplicate names
 *   - Sets UTF-8 flag (0x0800) and computes exact IEEE 802.3 CRC-32 per entry
 */
export function buildStoredZip(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new ZipWriteError("buildStoredZip requires a non-empty array of entries.");
  }
  if (entries.length >= MAX_UINT16) {
    throw new ZipWriteError(`Too many ZIP entries (${entries.length}); maximum is ${MAX_UINT16 - 1}.`);
  }

  const encoder = new TextEncoder();
  const seenNames = new Set();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") {
      throw new ZipWriteError("Each ZIP entry must be an object with { name, bytes }.");
    }
    const { name } = entry;
    validateWriterEntryPath(name);
    if (seenNames.has(name)) {
      throw new ZipWriteError(`Duplicate ZIP entry name rejected: "${name}".`);
    }
    seenNames.add(name);

    const payload = toUint8Array(entry.bytes, name);
    const nameBytes = encoder.encode(name);
    if (nameBytes.byteLength > MAX_UINT16) {
      throw new ZipWriteError(`ZIP entry name exceeds 65535 UTF-8 bytes: "${name}".`);
    }
    if (payload.byteLength > MAX_UINT32 || offset > MAX_UINT32) {
      throw new ZipWriteError(`ZIP archive exceeds 32-bit size limit at entry "${name}".`);
    }

    const entryCrc = crc32(payload) >>> 0;
    const size = payload.byteLength >>> 0;

    // Local File Header (30 bytes + UTF-8 filename)
    const lfh = new Uint8Array(30 + nameBytes.byteLength);
    const lfhView = new DataView(lfh.buffer);
    lfhView.setUint32(0, LOCAL_FILE_HEADER_SIGNATURE, true);
    lfhView.setUint16(4, ZIP_VERSION_NEEDED, true);
    lfhView.setUint16(6, UTF8_FLAG, true);
    lfhView.setUint16(8, COMPRESSION_STORED, true);
    lfhView.setUint16(10, DOS_MOD_TIME, true);
    lfhView.setUint16(12, DOS_MOD_DATE, true);
    lfhView.setUint32(14, entryCrc, true);
    lfhView.setUint32(18, size, true);
    lfhView.setUint32(22, size, true);
    lfhView.setUint16(26, nameBytes.byteLength, true);
    lfhView.setUint16(28, 0, true);
    lfh.set(nameBytes, 30);

    localParts.push(lfh, payload);

    // Central Directory Header (46 bytes + UTF-8 filename)
    const cdh = new Uint8Array(46 + nameBytes.byteLength);
    const cdhView = new DataView(cdh.buffer);
    cdhView.setUint32(0, CENTRAL_DIR_SIGNATURE, true);
    cdhView.setUint16(4, ZIP_VERSION_MADE_BY, true);
    cdhView.setUint16(6, ZIP_VERSION_NEEDED, true);
    cdhView.setUint16(8, UTF8_FLAG, true);
    cdhView.setUint16(10, COMPRESSION_STORED, true);
    cdhView.setUint16(12, DOS_MOD_TIME, true);
    cdhView.setUint16(14, DOS_MOD_DATE, true);
    cdhView.setUint32(16, entryCrc, true);
    cdhView.setUint32(20, size, true);
    cdhView.setUint32(24, size, true);
    cdhView.setUint16(28, nameBytes.byteLength, true);
    cdhView.setUint16(30, 0, true); // extra field length
    cdhView.setUint16(32, 0, true); // file comment length
    cdhView.setUint16(34, 0, true); // disk number start
    cdhView.setUint16(36, 0, true); // internal file attributes
    cdhView.setUint32(38, 0, true); // external file attributes
    cdhView.setUint32(42, offset >>> 0, true);
    cdh.set(nameBytes, 46);

    centralParts.push(cdh);
    offset += lfh.byteLength + payload.byteLength;
  }

  const cdOffset = offset;
  let cdSize = 0;
  for (const part of centralParts) {
    cdSize += part.byteLength;
  }

  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, EOCD_SIGNATURE, true);
  eocdView.setUint16(4, 0, true); // disk number
  eocdView.setUint16(6, 0, true); // central directory start disk
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, cdSize >>> 0, true);
  eocdView.setUint32(16, cdOffset >>> 0, true);
  eocdView.setUint16(20, 0, true); // archive comment length

  const totalSize = cdOffset + cdSize + eocd.byteLength;
  const archive = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of localParts) {
    archive.set(part, cursor);
    cursor += part.byteLength;
  }
  for (const part of centralParts) {
    archive.set(part, cursor);
    cursor += part.byteLength;
  }
  archive.set(eocd, cursor);
  return archive;
}
