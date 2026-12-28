/**
 * Canonical JSON serialization and Web Crypto SHA-256 parity layer.
 *
 * Byte-for-byte compatible with `cli/exporter.py`:
 *   json.dumps({"items": items, "target_profile": target_profile},
 *              sort_keys=True, ensure_ascii=False, separators=(",", ":"))
 *
 * Supports both browser `globalThis.crypto.subtle` and Node `crypto.webcrypto.subtle`.
 */

import {
  CURRENCY,
  SCHEMA_VERSION,
  utcNowIso,
  validateBundleStructure,
  validateGarment,
  validateTargetProfile,
} from "./schema.js";

/**
 * Schema keys typed as Python `float` in `cli/schemas.py`.
 * Python's `json.dumps` emits `20.0` for float `20.0`, whereas JavaScript's
 * `JSON.stringify` drops `.0` and emits `20`. Formatting these keys in Python
 * float notation guarantees exact byte-for-byte SHA-256 parity in both directions.
 */
export const PYTHON_FLOAT_KEYS = Object.freeze(
  new Set(["est_unit_price_eur", "ai_confidence", "purchase_price_eur"]),
);

export class CryptoIntegrityError extends Error {
  constructor(message) {
    super(message);
    this.name = "CryptoIntegrityError";
  }
}

export class ChecksumMismatchError extends CryptoIntegrityError {
  constructor(declared, computed) {
    super(
      `Bundle SHA-256 mismatch (fail-closed): declared=${declared}, computed=${computed}`,
    );
    this.name = "ChecksumMismatchError";
    this.declared = declared;
    this.computed = computed;
  }
}

let cachedSubtleCrypto = null;

/**
 * Resolve SubtleCrypto in browser (`globalThis.crypto.subtle`) or Node (`node:crypto`).
 * Fails closed if Web Crypto is unavailable (e.g. non-secure HTTP origin on LAN).
 */
export async function getSubtleCrypto() {
  if (cachedSubtleCrypto) {
    return cachedSubtleCrypto;
  }
  if (globalThis.crypto && globalThis.crypto.subtle) {
    cachedSubtleCrypto = globalThis.crypto.subtle;
    return cachedSubtleCrypto;
  }
  const isNodeRuntime =
    typeof process !== "undefined" &&
    process.versions !== undefined &&
    typeof process.versions.node === "string";
  if (isNodeRuntime) {
    const nodeCryptoSpecifier = "node:" + "crypto";
    const nodeCrypto = await import(nodeCryptoSpecifier);
    if (nodeCrypto.webcrypto && nodeCrypto.webcrypto.subtle) {
      cachedSubtleCrypto = nodeCrypto.webcrypto.subtle;
      return cachedSubtleCrypto;
    }
  }
  throw new CryptoIntegrityError(
    "Web Crypto API (crypto.subtle) is unavailable. Open the PWA in a secure context (HTTPS or localhost / 127.0.0.1).",
  );
}

/**
 * Format a JavaScript finite number identically to Python's `json.dumps`.
 */
export function formatNumberForJson(value, asPythonFloat) {
  if (!Number.isFinite(value)) {
    throw new CryptoIntegrityError(`Cannot canonically serialize non-finite number: ${value}`);
  }
  if (!asPythonFloat) {
    return Object.is(value, -0) ? "0" : String(value);
  }
  if (Object.is(value, -0)) {
    return "-0.0";
  }
  if (value === 0) {
    return "0.0";
  }
  const abs = Math.abs(value);
  let formatted;
  if (abs >= 1e16 || abs < 1e-4) {
    // Match Python json.dumps(float) scientific notation with >= 2 exponent digits (e.g. 1e-05, 1e+16).
    formatted = value.toExponential().replace(/e([+-])(\d)$/i, "e$10$2");
  } else {
    formatted = String(value);
  }
  // Append ".0" only when neither a decimal point nor an exponent marker is present.
  if (!formatted.includes(".") && !/[eE]/.test(formatted)) {
    formatted = `${formatted}.0`;
  }
  return formatted;
}

function compareLexicographical(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Recursively serialize a JSON-compatible value with sorted object keys,
 * `ensure_ascii=False` semantics, configurable indentation, and Python float parity.
 */
export function canonicalStringify(
  value,
  { indent = 0, pythonFloatKeys = PYTHON_FLOAT_KEYS } = {},
) {
  const step = indent > 0 ? " ".repeat(indent) : "";

  function serialize(node, depth, parentKey) {
    if (node === null) {
      return "null";
    }
    const valueType = typeof node;
    if (valueType === "boolean") {
      return node ? "true" : "false";
    }
    if (valueType === "string") {
      return JSON.stringify(node);
    }
    if (valueType === "number") {
      const asFloat = Boolean(parentKey && pythonFloatKeys && pythonFloatKeys.has(parentKey));
      return formatNumberForJson(node, asFloat);
    }
    if (Array.isArray(node)) {
      if (node.length === 0) {
        return "[]";
      }
      if (indent === 0) {
        return `[${node.map((el) => serialize(el, depth + 1, null)).join(",")}]`;
      }
      const childPad = step.repeat(depth + 1);
      const closePad = step.repeat(depth);
      const rendered = node.map((el) => `${childPad}${serialize(el, depth + 1, null)}`);
      return `[\n${rendered.join(",\n")}\n${closePad}]`;
    }
    if (valueType === "object") {
      const keys = Object.keys(node)
        .filter((k) => node[k] !== undefined)
        .sort(compareLexicographical);
      if (keys.length === 0) {
        return "{}";
      }
      if (indent === 0) {
        const pairs = keys.map(
          (k) => `${JSON.stringify(k)}:${serialize(node[k], depth + 1, k)}`,
        );
        return `{${pairs.join(",")}}`;
      }
      const childPad = step.repeat(depth + 1);
      const closePad = step.repeat(depth);
      const pairs = keys.map(
        (k) => `${childPad}${JSON.stringify(k)}: ${serialize(node[k], depth + 1, k)}`,
      );
      return `{\n${pairs.join(",\n")}\n${closePad}}`;
    }
    throw new CryptoIntegrityError(`Unsupported value type in canonical JSON: ${valueType}`);
  }

  return serialize(value, 0, null);
}

/**
 * Compute lowercase hexadecimal SHA-256 digest of a Uint8Array / ArrayBuffer.
 */
export async function sha256HexFromBytes(bytes) {
  const subtle = await getSubtleCrypto();
  const buffer = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digestBuffer = await subtle.digest("SHA-256", buffer);
  const view = new Uint8Array(digestBuffer);
  let hex = "";
  for (let i = 0; i < view.length; i += 1) {
    hex += view[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/**
 * Compute lowercase hexadecimal SHA-256 digest of a UTF-8 string.
 */
export async function sha256HexFromString(text) {
  if (typeof text !== "string") {
    throw new CryptoIntegrityError("sha256HexFromString expects a string input.");
  }
  const encoded = new TextEncoder().encode(text);
  return sha256HexFromBytes(encoded);
}

/**
 * Compute canonical `bundle_sha256` over `{ items, target_profile }` matching `cli/exporter.py`.
 */
export async function computeBundleSha256(targetProfile, items) {
  if (targetProfile === null || typeof targetProfile !== "object" || Array.isArray(targetProfile)) {
    throw new CryptoIntegrityError("targetProfile must be a JSON object.");
  }
  if (!Array.isArray(items)) {
    throw new CryptoIntegrityError("items must be an array.");
  }
  const canonicalPayload = {
    items,
    target_profile: targetProfile,
  };
  const serialized = canonicalStringify(canonicalPayload, {
    indent: 0,
    pythonFloatKeys: PYTHON_FLOAT_KEYS,
  });
  return sha256HexFromString(serialized);
}

/**
 * Fail-closed verification of a parsed WardrobeBundle object:
 * 1) Strict schema validation (extra="forbid", enums, ranges, EUR currency).
 * 2) Recompute canonical SHA-256 over raw `{ target_profile, items }`.
 * 3) Throw ChecksumMismatchError on any mismatch.
 */
export async function verifyBundleIntegrity(rawBundle) {
  const validatedBundle = validateBundleStructure(rawBundle);
  const computedSha256 = await computeBundleSha256(rawBundle.target_profile, rawBundle.items);
  if (computedSha256 !== validatedBundle.bundle_sha256) {
    throw new ChecksumMismatchError(validatedBundle.bundle_sha256, computedSha256);
  }
  return {
    bundle: validatedBundle,
    computedSha256,
  };
}

/**
 * Build a validated, SHA-256-signed WardrobeBundle ready for Master backup export.
 */
export async function buildSignedBundle({
  targetProfile,
  items,
  exportedAt = utcNowIso(),
  clientState = undefined,
}) {
  const validatedProfile = validateTargetProfile(targetProfile);
  const validatedItems = items
    .map((item, idx) => validateGarment(item, `items[${idx}]`))
    .sort((a, b) => compareLexicographical(a.id, b.id));

  const bundleSha256 = await computeBundleSha256(validatedProfile, validatedItems);

  const payload = {
    schema_version: SCHEMA_VERSION,
    exported_at: exportedAt,
    currency: CURRENCY,
    bundle_sha256: bundleSha256,
    target_profile: validatedProfile,
    items: validatedItems,
  };
  if (clientState !== undefined && clientState !== null) {
    payload.client_state = clientState;
  }

  return validateBundleStructure(payload);
}

/**
 * Serialize a WardrobeBundle to human-readable canonical JSON matching `cli/exporter.py`.
 * Preserves `.0` on Python float fields so `json.loads()` in Python retains float parity.
 */
export function serializeBundleForExport(bundle) {
  return `${canonicalStringify(bundle, { indent: 2, pythonFloatKeys: PYTHON_FLOAT_KEYS })}\n`;
}
