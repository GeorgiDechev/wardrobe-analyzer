/**
 * Canonical domain schema, enums, Bulgarian UI labels, and fail-closed validators.
 *
 * 100% aligned with PR #1 `cli/schemas.py` and `config/target_profile.json`.
 */

export const SCHEMA_VERSION = "1.0";
export const SUPPORTED_SCHEMA_VERSIONS = Object.freeze(["1.0", "1.0.0"]);
export const CURRENCY = "EUR";
export const MAX_PRICE_EUR = 1_000_000.0;

export const VALID_CATEGORIES = Object.freeze([
  "tshirt",
  "shirt_polo",
  "sweater_hoodie",
  "jeans_pants",
  "shorts",
  "outerwear",
  "shoes",
  "activewear",
  "other",
]);

export const VALID_SEASONS = Object.freeze([
  "summer",
  "winter",
  "transitional",
  "all_season",
]);

export const VALID_STYLES = Object.freeze([
  "casual",
  "smart_casual",
  "sport",
  "home",
]);

export const VALID_STATUSES = Object.freeze([
  "active",
  "declutter",
  "repair",
  "archive",
]);

export const VALID_REVIEW_STATES = Object.freeze([
  "ok",
  "needs_review",
]);

export const CATEGORY_LABELS = Object.freeze({
  tshirt: "Тениски",
  shirt_polo: "Ризи и поло",
  sweater_hoodie: "Пуловери и суичъри",
  jeans_pants: "Дънки и панталони",
  shorts: "Къси панталони",
  outerwear: "Връхни дрехи",
  shoes: "Обувки",
  activewear: "Спортни дрехи",
  other: "Други",
});

export const SEASON_LABELS = Object.freeze({
  summer: "Лято",
  winter: "Зима",
  transitional: "Преходен",
  all_season: "Всесезонен",
});

export const STYLE_LABELS = Object.freeze({
  casual: "Ежедневен",
  smart_casual: "Смарт кежуал",
  sport: "Спортен",
  home: "Домашен",
});

export const STATUS_LABELS = Object.freeze({
  active: "Активна",
  declutter: "За разчистване",
  repair: "За ремонт",
  archive: "Архив",
});

export const REVIEW_STATE_LABELS = Object.freeze({
  ok: "OK",
  needs_review: "За ревю",
});

export const COLOR_PRESETS = Object.freeze([
  { key: "black", label: "Черен", swatch: "#18181b" },
  { key: "white", label: "Бял", swatch: "#f4f4f5" },
  { key: "navy", label: "Тъмносин", swatch: "#1e3a5f" },
  { key: "blue", label: "Син", swatch: "#2563eb" },
  { key: "gray", label: "Сив", swatch: "#71717a" },
  { key: "beige", label: "Бежов", swatch: "#d6c5a9" },
  { key: "brown", label: "Кафяв", swatch: "#784421" },
  { key: "olive", label: "Маслинен", swatch: "#556b2f" },
  { key: "green", label: "Зелен", swatch: "#15803d" },
  { key: "burgundy", label: "Бордо", swatch: "#7f1d1d" },
  { key: "red", label: "Червен", swatch: "#dc2626" },
  { key: "khaki", label: "Каки", swatch: "#a3986b" },
]);

/**
 * Exact 12-row starter target profile mirroring `config/target_profile.json`.
 */
export const DEFAULT_TARGET_PROFILE = Object.freeze({
  currency: "EUR",
  profile_name: "Men's Starter Capsule Wardrobe (EUR)",
  schema_version: "1.0",
  targets: Object.freeze([
    Object.freeze({
      category: "tshirt",
      est_unit_price_eur: 20.0,
      ideal_qty: 10,
      max_qty: 14,
      min_qty: 7,
      season: "all_season",
    }),
    Object.freeze({
      category: "shirt_polo",
      est_unit_price_eur: 45.0,
      ideal_qty: 5,
      max_qty: 8,
      min_qty: 3,
      season: "all_season",
    }),
    Object.freeze({
      category: "sweater_hoodie",
      est_unit_price_eur: 55.0,
      ideal_qty: 4,
      max_qty: 6,
      min_qty: 3,
      season: "winter",
    }),
    Object.freeze({
      category: "sweater_hoodie",
      est_unit_price_eur: 45.0,
      ideal_qty: 3,
      max_qty: 5,
      min_qty: 2,
      season: "transitional",
    }),
    Object.freeze({
      category: "jeans_pants",
      est_unit_price_eur: 70.0,
      ideal_qty: 4,
      max_qty: 6,
      min_qty: 3,
      season: "all_season",
    }),
    Object.freeze({
      category: "shorts",
      est_unit_price_eur: 35.0,
      ideal_qty: 3,
      max_qty: 5,
      min_qty: 2,
      season: "summer",
    }),
    Object.freeze({
      category: "outerwear",
      est_unit_price_eur: 160.0,
      ideal_qty: 2,
      max_qty: 3,
      min_qty: 1,
      season: "winter",
    }),
    Object.freeze({
      category: "outerwear",
      est_unit_price_eur: 100.0,
      ideal_qty: 2,
      max_qty: 3,
      min_qty: 1,
      season: "transitional",
    }),
    Object.freeze({
      category: "shoes",
      est_unit_price_eur: 90.0,
      ideal_qty: 2,
      max_qty: 3,
      min_qty: 1,
      season: "summer",
    }),
    Object.freeze({
      category: "shoes",
      est_unit_price_eur: 130.0,
      ideal_qty: 2,
      max_qty: 3,
      min_qty: 1,
      season: "winter",
    }),
    Object.freeze({
      category: "shoes",
      est_unit_price_eur: 100.0,
      ideal_qty: 2,
      max_qty: 3,
      min_qty: 1,
      season: "transitional",
    }),
    Object.freeze({
      category: "activewear",
      est_unit_price_eur: 30.0,
      ideal_qty: 4,
      max_qty: 6,
      min_qty: 2,
      season: "all_season",
    }),
  ]),
});

const GARMENT_ALLOWED_KEYS = new Set([
  "id",
  "file_sha256",
  "image_rel_path",
  "category",
  "season",
  "color_primary",
  "style",
  "status",
  "review_state",
  "review_reason",
  "ai_confidence",
  "notes",
  "purchase_price_eur",
  "purchase_date",
  "wear_count",
  "last_worn_at",
  "created_at",
  "updated_at",
]);

const TARGET_ENTRY_ALLOWED_KEYS = new Set([
  "category",
  "season",
  "min_qty",
  "ideal_qty",
  "max_qty",
  "est_unit_price_eur",
]);

const TARGET_PROFILE_ALLOWED_KEYS = new Set([
  "schema_version",
  "profile_name",
  "currency",
  "targets",
]);

const CLIENT_STATE_ALLOWED_KEYS = new Set([
  "laundry_state",
  "saved_outfits",
  "savings_budget_state",
  "active_packing_list",
]);

const BUNDLE_ALLOWED_KEYS = new Set([
  "schema_version",
  "exported_at",
  "currency",
  "bundle_sha256",
  "target_profile",
  "items",
  "client_state",
]);

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;
const ISO_DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_ISO_DATE_FORMATTER = new Intl.DateTimeFormat("sv-SE", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * Error thrown when any Garment, TargetProfile, or WardrobeBundle fails strict validation.
 */
export class SchemaValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "SchemaValidationError";
  }
}

/**
 * Strictly validate a calendar date string in YYYY-MM-DD format (fail-closed).
 * Rejects non-existent calendar dates such as "2026-02-29" or "2026-04-31".
 */
export function isValidIsoDateOnly(str) {
  if (typeof str !== "string" || !ISO_DATE_ONLY_REGEX.test(str)) {
    return false;
  }
  const parsed = new Date(`${str}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) {
    return false;
  }
  return parsed.toISOString().slice(0, 10) === str;
}

/**
 * Format a Date or ISO-8601 timestamp as YYYY-MM-DD in the local timezone (e.g. Europe/Sofia).
 */
export function formatLocalIsoDate(dateOrIso = new Date()) {
  if (dateOrIso instanceof Date) {
    if (Number.isNaN(dateOrIso.getTime())) {
      throw new SchemaValidationError("Invalid Date instance passed to formatLocalIsoDate.");
    }
    return LOCAL_ISO_DATE_FORMATTER.format(dateOrIso);
  }
  if (typeof dateOrIso === "string") {
    const trimmed = dateOrIso.trim();
    if (isValidIsoDateOnly(trimmed)) {
      return trimmed;
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      throw new SchemaValidationError(
        `Invalid ISO date/timestamp passed to formatLocalIsoDate: "${dateOrIso}".`,
      );
    }
    return LOCAL_ISO_DATE_FORMATTER.format(parsed);
  }
  throw new SchemaValidationError("formatLocalIsoDate expects a Date or ISO string.");
}

/**
 * Return current UTC timestamp formatted identically to Python `utc_now_iso()`.
 * Example: "2026-12-27T15:55:00Z"
 */
export function utcNowIso(date = new Date()) {
  const iso = date.toISOString();
  return `${iso.slice(0, 19)}Z`;
}

/**
 * Return a deep mutable clone of DEFAULT_TARGET_PROFILE.
 */
export function cloneDefaultTargetProfile() {
  return {
    schema_version: DEFAULT_TARGET_PROFILE.schema_version,
    profile_name: DEFAULT_TARGET_PROFILE.profile_name,
    currency: DEFAULT_TARGET_PROFILE.currency,
    targets: DEFAULT_TARGET_PROFILE.targets.map((entry) => ({ ...entry })),
  };
}

function assertPlainObject(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new SchemaValidationError(`${label} must be a JSON object.`);
  }
}

function assertNoUnknownKeys(obj, allowedSet, label) {
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      throw new SchemaValidationError(`${label} contains unexpected field "${key}".`);
    }
  }
}

function assertRequiredString(value, label, { minLen = 1, maxLen = 10000 } = {}) {
  if (typeof value !== "string") {
    throw new SchemaValidationError(`${label} must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) {
    throw new SchemaValidationError(
      `${label} length must be between ${minLen} and ${maxLen} characters.`,
    );
  }
  return trimmed;
}

function assertNullableString(value, label) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    throw new SchemaValidationError(`${label} must be a string or null.`);
  }
  return value.trim();
}

function assertEnum(value, allowedList, label) {
  if (typeof value !== "string" || !allowedList.includes(value)) {
    throw new SchemaValidationError(
      `${label} has invalid value "${String(value)}". Allowed: ${allowedList.join(", ")}.`,
    );
  }
  return value;
}

function assertNonNegativeInt(value, label) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new SchemaValidationError(`${label} must be a non-negative integer.`);
  }
  return value;
}

function assertFiniteNumber(value, label, { min = -Infinity, max = Infinity } = {}) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new SchemaValidationError(`${label} must be a finite number.`);
  }
  if (value < min || value > max) {
    throw new SchemaValidationError(`${label} must be between ${min} and ${max}.`);
  }
  return value;
}

function assertFiniteJsonValue(value, label) {
  if (value === null || value === undefined || typeof value === "boolean" || typeof value === "string") {
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new SchemaValidationError(`${label} must not contain NaN or Infinity.`);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertFiniteJsonValue(value[i], `${label}[${i}]`);
    }
    return;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      assertFiniteJsonValue(v, `${label}.${k}`);
    }
    return;
  }
  throw new SchemaValidationError(`${label} contains unsupported value type "${typeof value}".`);
}

/**
 * Validate optional v2 `client_state` object carried in Master backups and multi-batch sync.
 * Rejects unknown top-level keys and non-finite numeric values (fail-closed).
 */
export function validateClientState(raw, contextLabel = "ClientState") {
  assertPlainObject(raw, contextLabel);
  assertNoUnknownKeys(raw, CLIENT_STATE_ALLOWED_KEYS, contextLabel);

  const normalized = {};

  if (Object.prototype.hasOwnProperty.call(raw, "laundry_state") && raw.laundry_state !== undefined) {
    if (raw.laundry_state !== null) {
      assertPlainObject(raw.laundry_state, `${contextLabel}.laundry_state`);
      assertFiniteJsonValue(raw.laundry_state, `${contextLabel}.laundry_state`);
    }
    normalized.laundry_state = raw.laundry_state;
  }

  if (Object.prototype.hasOwnProperty.call(raw, "saved_outfits") && raw.saved_outfits !== undefined) {
    if (raw.saved_outfits !== null) {
      if (!Array.isArray(raw.saved_outfits)) {
        throw new SchemaValidationError(`${contextLabel}.saved_outfits must be an array or null.`);
      }
      raw.saved_outfits.forEach((entry, idx) => {
        assertPlainObject(entry, `${contextLabel}.saved_outfits[${idx}]`);
        assertFiniteJsonValue(entry, `${contextLabel}.saved_outfits[${idx}]`);
      });
    }
    normalized.saved_outfits = raw.saved_outfits;
  }

  if (
    Object.prototype.hasOwnProperty.call(raw, "savings_budget_state") &&
    raw.savings_budget_state !== undefined
  ) {
    if (raw.savings_budget_state !== null) {
      assertPlainObject(raw.savings_budget_state, `${contextLabel}.savings_budget_state`);
      assertFiniteJsonValue(raw.savings_budget_state, `${contextLabel}.savings_budget_state`);
    }
    normalized.savings_budget_state = raw.savings_budget_state;
  }

  if (
    Object.prototype.hasOwnProperty.call(raw, "active_packing_list") &&
    raw.active_packing_list !== undefined
  ) {
    if (raw.active_packing_list !== null) {
      assertPlainObject(raw.active_packing_list, `${contextLabel}.active_packing_list`);
      assertFiniteJsonValue(raw.active_packing_list, `${contextLabel}.active_packing_list`);
    }
    normalized.active_packing_list = raw.active_packing_list;
  }

  return normalized;
}

/**
 * Validate and normalize a Garment record (fail-closed, extra="forbid").
 * Always preserves all 4 v2 Cost-Per-Wear & Rotation fields.
 */
export function validateGarment(raw, contextLabel = "Garment") {
  assertPlainObject(raw, contextLabel);
  assertNoUnknownKeys(raw, GARMENT_ALLOWED_KEYS, contextLabel);

  const id = assertRequiredString(raw.id, `${contextLabel}.id`, { minLen: 1, maxLen: 64 });
  const fileSha256 = assertRequiredString(raw.file_sha256, `${contextLabel}.file_sha256`, {
    minLen: 16,
    maxLen: 128,
  });

  if (typeof raw.image_rel_path !== "string") {
    throw new SchemaValidationError(`${contextLabel}.image_rel_path must be a string.`);
  }
  const imageRelPath = raw.image_rel_path.trim();

  const category = assertEnum(raw.category, VALID_CATEGORIES, `${contextLabel}.category`);
  const season = assertEnum(raw.season, VALID_SEASONS, `${contextLabel}.season`);

  const rawColor = assertRequiredString(raw.color_primary, `${contextLabel}.color_primary`, {
    minLen: 1,
    maxLen: 64,
  });
  const colorPrimary = rawColor.toLowerCase();

  const style = assertEnum(raw.style, VALID_STYLES, `${contextLabel}.style`);
  const status =
    raw.status === undefined
      ? "active"
      : assertEnum(raw.status, VALID_STATUSES, `${contextLabel}.status`);
  const reviewState =
    raw.review_state === undefined
      ? "ok"
      : assertEnum(raw.review_state, VALID_REVIEW_STATES, `${contextLabel}.review_state`);
  const reviewReason = assertNullableString(raw.review_reason, `${contextLabel}.review_reason`);

  let aiConfidence = null;
  if (raw.ai_confidence !== null && raw.ai_confidence !== undefined) {
    aiConfidence = assertFiniteNumber(raw.ai_confidence, `${contextLabel}.ai_confidence`, {
      min: 0.0,
      max: 1.0,
    });
  }

  let notes = "";
  if (raw.notes !== undefined) {
    if (typeof raw.notes !== "string") {
      throw new SchemaValidationError(`${contextLabel}.notes must be a string.`);
    }
    notes = raw.notes.trim();
  }

  // v2 Cost-Per-Wear & Rotation fields (strictly preserved)
  let purchasePriceEur = null;
  if (raw.purchase_price_eur !== null && raw.purchase_price_eur !== undefined) {
    purchasePriceEur = assertFiniteNumber(
      raw.purchase_price_eur,
      `${contextLabel}.purchase_price_eur`,
      { min: 0.0, max: MAX_PRICE_EUR },
    );
  }
  const rawPurchaseDate = assertNullableString(raw.purchase_date, `${contextLabel}.purchase_date`);
  const purchaseDate = rawPurchaseDate === "" ? null : rawPurchaseDate;
  if (purchaseDate !== null && !isValidIsoDateOnly(purchaseDate)) {
    throw new SchemaValidationError(
      `${contextLabel}.purchase_date must be a valid YYYY-MM-DD calendar date, got "${purchaseDate}".`,
    );
  }
  const wearCount =
    raw.wear_count === undefined
      ? 0
      : assertNonNegativeInt(raw.wear_count, `${contextLabel}.wear_count`);
  const lastWornAt = assertNullableString(raw.last_worn_at, `${contextLabel}.last_worn_at`);

  const createdAt = assertRequiredString(raw.created_at, `${contextLabel}.created_at`, {
    minLen: 1,
    maxLen: 64,
  });
  const updatedAt = assertRequiredString(raw.updated_at, `${contextLabel}.updated_at`, {
    minLen: 1,
    maxLen: 64,
  });

  return {
    id,
    file_sha256: fileSha256,
    image_rel_path: imageRelPath,
    category,
    season,
    color_primary: colorPrimary,
    style,
    status,
    review_state: reviewState,
    review_reason: reviewReason,
    ai_confidence: aiConfidence,
    notes,
    purchase_price_eur: purchasePriceEur,
    purchase_date: purchaseDate,
    wear_count: wearCount,
    last_worn_at: lastWornAt,
    created_at: createdAt,
    updated_at: updatedAt,
  };
}

/**
 * Validate a single TargetProfileEntry row (fail-closed, extra="forbid").
 */
export function validateTargetProfileEntry(raw, contextLabel = "TargetProfileEntry") {
  assertPlainObject(raw, contextLabel);
  assertNoUnknownKeys(raw, TARGET_ENTRY_ALLOWED_KEYS, contextLabel);

  const category = assertEnum(raw.category, VALID_CATEGORIES, `${contextLabel}.category`);
  const season = assertEnum(raw.season, VALID_SEASONS, `${contextLabel}.season`);
  const minQty = assertNonNegativeInt(raw.min_qty, `${contextLabel}.min_qty`);
  const idealQty = assertNonNegativeInt(raw.ideal_qty, `${contextLabel}.ideal_qty`);
  const maxQty = assertNonNegativeInt(raw.max_qty, `${contextLabel}.max_qty`);
  const estUnitPriceEur = assertFiniteNumber(
    raw.est_unit_price_eur,
    `${contextLabel}.est_unit_price_eur`,
    { min: 0.0, max: MAX_PRICE_EUR },
  );

  if (!(minQty <= idealQty && idealQty <= maxQty)) {
    throw new SchemaValidationError(
      `${contextLabel} quantity bounds invalid for ${category}/${season}: ` +
        `min=${minQty}, ideal=${idealQty}, max=${maxQty}.`,
    );
  }

  return {
    category,
    season,
    min_qty: minQty,
    ideal_qty: idealQty,
    max_qty: maxQty,
    est_unit_price_eur: estUnitPriceEur,
  };
}

/**
 * Validate a TargetProfile object (fail-closed, extra="forbid", currency strictly EUR).
 */
export function validateTargetProfile(raw, contextLabel = "TargetProfile") {
  assertPlainObject(raw, contextLabel);
  assertNoUnknownKeys(raw, TARGET_PROFILE_ALLOWED_KEYS, contextLabel);

  const schemaVersion = assertRequiredString(
    raw.schema_version,
    `${contextLabel}.schema_version`,
    { minLen: 1, maxLen: 16 },
  );
  if (!SUPPORTED_SCHEMA_VERSIONS.includes(schemaVersion)) {
    throw new SchemaValidationError(
      `${contextLabel}.schema_version "${schemaVersion}" is unsupported. ` +
        `Supported: ${SUPPORTED_SCHEMA_VERSIONS.join(", ")}.`,
    );
  }

  const profileName = assertRequiredString(raw.profile_name, `${contextLabel}.profile_name`, {
    minLen: 1,
    maxLen: 200,
  });

  if (raw.currency !== CURRENCY) {
    throw new SchemaValidationError(
      `${contextLabel}.currency must be "${CURRENCY}", got "${String(raw.currency)}".`,
    );
  }

  if (!Array.isArray(raw.targets) || raw.targets.length === 0) {
    throw new SchemaValidationError(`${contextLabel}.targets must be a non-empty array.`);
  }

  const targets = raw.targets.map((entry, idx) =>
    validateTargetProfileEntry(entry, `${contextLabel}.targets[${idx}]`),
  );

  return {
    schema_version: schemaVersion,
    profile_name: profileName,
    currency: CURRENCY,
    targets,
  };
}

/**
 * Validate the structural schema of a WardrobeBundle (without verifying bundle_sha256).
 * Call `verifyBundleIntegrity` in `crypto.js` for full fail-closed verification.
 */
export function validateBundleStructure(raw, contextLabel = "WardrobeBundle") {
  assertPlainObject(raw, contextLabel);
  assertNoUnknownKeys(raw, BUNDLE_ALLOWED_KEYS, contextLabel);

  const schemaVersion = assertRequiredString(
    raw.schema_version,
    `${contextLabel}.schema_version`,
    { minLen: 1, maxLen: 16 },
  );
  if (!SUPPORTED_SCHEMA_VERSIONS.includes(schemaVersion)) {
    throw new SchemaValidationError(
      `${contextLabel}.schema_version "${schemaVersion}" is unsupported. ` +
        `Supported: ${SUPPORTED_SCHEMA_VERSIONS.join(", ")}.`,
    );
  }

  const exportedAt = assertRequiredString(raw.exported_at, `${contextLabel}.exported_at`, {
    minLen: 1,
    maxLen: 64,
  });

  if (raw.currency !== CURRENCY) {
    throw new SchemaValidationError(
      `${contextLabel}.currency must be "${CURRENCY}", got "${String(raw.currency)}".`,
    );
  }

  if (typeof raw.bundle_sha256 !== "string" || !SHA256_HEX_REGEX.test(raw.bundle_sha256)) {
    throw new SchemaValidationError(
      `${contextLabel}.bundle_sha256 must be a 64-character lowercase hex SHA-256 digest.`,
    );
  }

  const targetProfile = validateTargetProfile(
    raw.target_profile,
    `${contextLabel}.target_profile`,
  );

  if (!Array.isArray(raw.items)) {
    throw new SchemaValidationError(`${contextLabel}.items must be an array.`);
  }

  const items = raw.items.map((item, idx) =>
    validateGarment(item, `${contextLabel}.items[${idx}]`),
  );

  const result = {
    schema_version: schemaVersion,
    exported_at: exportedAt,
    currency: CURRENCY,
    bundle_sha256: raw.bundle_sha256,
    target_profile: targetProfile,
    items,
  };

  if (raw.client_state !== undefined && raw.client_state !== null) {
    result.client_state = validateClientState(raw.client_state, `${contextLabel}.client_state`);
  }

  return result;
}

/**
 * Helper to create a new canonical Garment record captured on the phone.
 */
export function createPhoneGarment({
  id,
  file_sha256,
  image_rel_path,
  category,
  season,
  color_primary,
  style,
  notes = "",
  purchase_price_eur = null,
  purchase_date = null,
  now = utcNowIso(),
}) {
  return validateGarment(
    {
      id,
      file_sha256,
      image_rel_path,
      category,
      season,
      color_primary,
      style,
      status: "active",
      review_state: "ok",
      review_reason: null,
      ai_confidence: null,
      notes,
      purchase_price_eur,
      purchase_date,
      wear_count: 0,
      last_worn_at: null,
      created_at: now,
      updated_at: now,
    },
    "NewPhoneGarment",
  );
}
