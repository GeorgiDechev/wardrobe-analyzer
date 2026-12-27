/**
 * 100% Offline, Fail-Closed Demo Mode module.
 *
 * Provides:
 *   - `buildDemoDataset(nowIso)`: pure DOM-free builder returning 16 realistic
 *     schema-validated garments + pre-populated laundry & savings/budget states.
 *   - `canLoadDemoSafely(existingGarments, isDemoActive)`: fail-closed guard
 *     preventing silent overwrites of real user wardrobe data.
 *   - `generateDemoThumbnailBlob(garment)`: 100% offline 320x320 dark-themed
 *     Canvas -> WebP Blob card stored in IndexedDB `media` store.
 *   - `loadDemoMode(storage, opts)` and `clearDemoData(storage)`: atomic
 *     IndexedDB orchestration returning a clean base ready for Cold-Start import.
 */

import { dbApi } from "./db.js";
import { LAUNDRY_META_KEY, toggleLaundryManual } from "./laundry.js";
import { SAVED_OUTFITS_META_KEY } from "./outfit_advisor.js";
import {
  SAVINGS_BUDGET_META_KEY,
  createEmptySavingsBudgetState,
  recordAvoidedPurchase,
  setAnnualBudget,
} from "./savings_budget.js";
import {
  CATEGORY_LABELS,
  COLOR_PRESETS,
  SCHEMA_VERSION,
  SchemaValidationError,
  utcNowIso,
  validateGarment,
} from "./schema.js";

export const DEMO_MODE_META_KEY = "demo_mode_active";
const PACKING_META_KEY = "active_packing_list";
const MS_PER_DAY = 86_400_000;

const EXTRA_COLOR_META = Object.freeze({
  grey: { label: "Сив", swatch: "#71717a" },
  denim: { label: "Деним", swatch: "#3b5998" },
});

function resolveNowMs(nowIso) {
  const iso = typeof nowIso === "string" && nowIso.trim() ? nowIso.trim() : utcNowIso();
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    throw new SchemaValidationError(`Invalid nowIso timestamp for Demo Mode: "${iso}".`);
  }
  return { iso, ms };
}

function isoDaysAgo(nowMs, daysAgo) {
  return utcNowIso(new Date(nowMs - daysAgo * MS_PER_DAY));
}

function dateDaysAgo(nowMs, daysAgo) {
  return isoDaysAgo(nowMs, daysAgo).slice(0, 10);
}

/**
 * Return a YYYY-MM-DD date within the same UTC year as `nowMs`, never in the future.
 */
function dateInCurrentYear(nowMs, preferredDaysAgo) {
  const nowDate = new Date(nowMs);
  const year = nowDate.getUTCFullYear();
  const yearStartMs = Date.UTC(year, 0, 1, 12, 0, 0);
  const targetMs = Math.max(yearStartMs, nowMs - preferredDaysAgo * MS_PER_DAY);
  return utcNowIso(new Date(targetMs)).slice(0, 10);
}

/**
 * Return an ISO-8601 timestamp within the same UTC year as `nowMs`, never in the future.
 */
function isoInCurrentYear(nowMs, preferredDaysAgo) {
  const nowDate = new Date(nowMs);
  const year = nowDate.getUTCFullYear();
  const yearStartMs = Date.UTC(year, 0, 1, 12, 0, 0);
  const targetMs = Math.max(yearStartMs, nowMs - preferredDaysAgo * MS_PER_DAY);
  return utcNowIso(new Date(targetMs));
}

function makeDemoSha(index) {
  const hexIdx = Number(index).toString(16).padStart(2, "0");
  return `de002026a00000${hexIdx}${"0".repeat(48)}`;
}

/**
 * Pure DOM-free builder for the 16-garment realistic Demo dataset.
 *
 * Covers:
 *   - All 8 main categories (tshirt, shirt_polo, sweater_hoodie, jeans_pants,
 *     shorts, outerwear, shoes, activewear) and all 4 seasons
 *   - 8 distinct capsule colors (black, white, navy, grey, beige, olive, burgundy, denim)
 *   - >= 2 active Dust Detector garments (>200 days unused)
 *   - >= 2 garments with `review_state: "needs_review"`
 *   - 1 garment with `status: "repair"`
 *   - 1 active garment with `wear_count: 0`
 *   - 2 active garments pre-placed in the laundry basket
 *   - Annual budget 600 EUR + 2 avoided impulse purchases (85 € + 55 € = 140 € saved)
 */
export function buildDemoDataset(nowIso = utcNowIso()) {
  const { iso: resolvedNowIso, ms: nowMs } = resolveNowMs(nowIso);
  const createdBase = isoDaysAgo(nowMs, 300);

  const specs = [
    {
      idx: 1,
      category: "tshirt",
      season: "all_season",
      color_primary: "white",
      style: "casual",
      status: "active",
      review_state: "ok",
      review_reason: null,
      ai_confidence: 0.96,
      notes: "Бяла памучна тениска — ежедневна основа",
      purchase_price_eur: 22.0,
      purchase_date: dateInCurrentYear(nowMs, 95),
      wear_count: 18,
      last_worn_at: isoDaysAgo(nowMs, 3),
    },
    {
      idx: 2,
      category: "tshirt",
      season: "all_season",
      color_primary: "black",
      style: "casual",
      status: "active",
      review_state: "ok",
      review_reason: null,
      ai_confidence: 0.95,
      notes: "Черна тениска (в коша за пране)",
      purchase_price_eur: 20.0,
      purchase_date: dateDaysAgo(nowMs, 410),
      wear_count: 24,
      last_worn_at: isoDaysAgo(nowMs, 2),
      in_laundry: true,
    },
    {
      idx: 3,
      category: "tshirt",
      season: "all_season",
      color_primary: "navy",
      style: "casual",
      status: "active",
      review_state: "ok",
      review_reason: null,
      ai_confidence: 0.93,
      notes: "Тъмносиня памучна тениска",
      purchase_price_eur: 24.0,
      purchase_date: dateInCurrentYear(nowMs, 80),
      wear_count: 11,
      last_worn_at: isoDaysAgo(nowMs, 6),
    },
    {
      idx: 4,
      category: "tshirt",
      season: "all_season",
      color_primary: "grey",
      style: "casual",
      status: "active",
      review_state: "needs_review",
      review_reason: "low_confidence",
      ai_confidence: 0.61,
      notes: "Сива тениска — провери цвета и стила",
      purchase_price_eur: 19.0,
      purchase_date: dateDaysAgo(nowMs, 390),
      wear_count: 8,
      last_worn_at: isoDaysAgo(nowMs, 10),
    },
    {
      idx: 5,
      category: "shirt_polo",
      season: "all_season",
      color_primary: "white",
      style: "smart_casual",
      status: "active",
      review_state: "ok",
      review_reason: null,
      ai_confidence: 0.94,
      notes: "Бяла оксфорд риза за офис и срещи",
      purchase_price_eur: 55.0,
      purchase_date: dateInCurrentYear(nowMs, 65),
      wear_count: 14,
      last_worn_at: isoDaysAgo(nowMs, 4),
    },
    {
      idx: 6,
      category: "shirt_polo",
      season: "all_season",
      color_primary: "navy",
      style: "smart_casual",
      status: "active",
      review_state: "ok",
      review_reason: null,
      ai_confidence: 0.91,
      notes: "Тъмносиньо поло пике (в коша за пране)",
      purchase_price_eur: 48.0,
      purchase_date: dateDaysAgo(nowMs, 430),
      wear_count: 9,
      last_worn_at: isoDaysAgo(nowMs, 5),
      in_laundry: true,
    },
    {
      idx: 7,
      category: "sweater_hoodie",
      season: "winter",
      color_primary: "burgundy",
      style: "smart_casual",
      status: "active",
      review_state: "ok",
      review_reason: null,
      ai_confidence: 0.92,
      notes: "Бордо мерино пуловер — забравен в гардероба",
      purchase_price_eur: 68.0,
      purchase_date: dateDaysAgo(nowMs, 450),
      wear_count: 2,
      last_worn_at: isoDaysAgo(nowMs, 235),
    },
    {
      idx: 8,
      category: "sweater_hoodie",
      season: "transitional",
      color_primary: "grey",
      style: "casual",
      status: "active",
      review_state: "ok",
      review_reason: null,
      ai_confidence: 0.9,
      notes: "Сив суичър за хладни сутрини",
      purchase_price_eur: 52.0,
      purchase_date: dateInCurrentYear(nowMs, 55),
      wear_count: 10,
      last_worn_at: isoDaysAgo(nowMs, 5),
    },
    {
      idx: 9,
      category: "jeans_pants",
      season: "all_season",
      color_primary: "denim",
      style: "casual",
      status: "active",
      review_state: "ok",
      review_reason: null,
      ai_confidence: 0.97,
      notes: "Класически тъмни деним дънки",
      purchase_price_eur: 75.0,
      purchase_date: dateDaysAgo(nowMs, 500),
      wear_count: 30,
      last_worn_at: isoDaysAgo(nowMs, 1),
    },
    {
      idx: 10,
      category: "jeans_pants",
      season: "all_season",
      color_primary: "beige",
      style: "smart_casual",
      status: "active",
      review_state: "ok",
      review_reason: null,
      ai_confidence: 0.94,
      notes: "Бежови чино панталони",
      purchase_price_eur: 69.0,
      purchase_date: dateInCurrentYear(nowMs, 45),
      wear_count: 12,
      last_worn_at: isoDaysAgo(nowMs, 3),
    },
    {
      idx: 11,
      category: "jeans_pants",
      season: "all_season",
      color_primary: "black",
      style: "smart_casual",
      status: "active",
      review_state: "ok",
      review_reason: null,
      ai_confidence: 0.95,
      notes: "Черни прави панталони",
      purchase_price_eur: 72.0,
      purchase_date: dateDaysAgo(nowMs, 420),
      wear_count: 16,
      last_worn_at: isoDaysAgo(nowMs, 7),
    },
    {
      idx: 12,
      category: "shorts",
      season: "summer",
      color_primary: "olive",
      style: "casual",
      status: "active",
      review_state: "ok",
      review_reason: null,
      ai_confidence: 0.91,
      notes: "Маслинени летни шорти — >200 дни без носене",
      purchase_price_eur: 38.0,
      purchase_date: dateDaysAgo(nowMs, 480),
      wear_count: 1,
      last_worn_at: isoDaysAgo(nowMs, 260),
    },
    {
      idx: 13,
      category: "outerwear",
      season: "transitional",
      color_primary: "olive",
      style: "casual",
      status: "active",
      review_state: "ok",
      review_reason: null,
      ai_confidence: 0.93,
      notes: "Маслинено водоустойчиво преходно яке",
      purchase_price_eur: 115.0,
      purchase_date: dateInCurrentYear(nowMs, 35),
      wear_count: 7,
      last_worn_at: isoDaysAgo(nowMs, 2),
    },
    {
      idx: 14,
      category: "outerwear",
      season: "winter",
      color_primary: "black",
      style: "smart_casual",
      status: "repair",
      review_state: "ok",
      review_reason: null,
      ai_confidence: 0.96,
      notes: "Черно зимно палто — чака смяна на цип",
      purchase_price_eur: 165.0,
      purchase_date: dateDaysAgo(nowMs, 520),
      wear_count: 15,
      last_worn_at: isoDaysAgo(nowMs, 35),
    },
    {
      idx: 15,
      category: "shoes",
      season: "transitional",
      color_primary: "white",
      style: "casual",
      status: "active",
      review_state: "ok",
      review_reason: null,
      ai_confidence: 0.95,
      notes: "Бели кожени кецове за ежедневие",
      purchase_price_eur: 95.0,
      purchase_date: dateInCurrentYear(nowMs, 25),
      wear_count: 22,
      last_worn_at: isoDaysAgo(nowMs, 1),
    },
    {
      idx: 16,
      category: "activewear",
      season: "all_season",
      color_primary: "black",
      style: "sport",
      status: "active",
      review_state: "needs_review",
      review_reason: "low_confidence",
      ai_confidence: 0.58,
      notes: "Спортна дишаща блуза — нова, 0 носения",
      purchase_price_eur: 34.0,
      purchase_date: dateInCurrentYear(nowMs, 12),
      wear_count: 0,
      last_worn_at: null,
    },
  ];

  let laundryState = { items: {} };
  const garments = specs.map((spec) => {
    const fileSha = makeDemoSha(spec.idx);
    const id = fileSha.slice(0, 16);
    const garment = validateGarment(
      {
        id,
        file_sha256: fileSha,
        image_rel_path: `media_webp/${id}.webp`,
        category: spec.category,
        season: spec.season,
        color_primary: spec.color_primary,
        style: spec.style,
        status: spec.status,
        review_state: spec.review_state,
        review_reason: spec.review_reason,
        ai_confidence: spec.ai_confidence,
        notes: spec.notes,
        purchase_price_eur: spec.purchase_price_eur,
        purchase_date: spec.purchase_date,
        wear_count: spec.wear_count,
        last_worn_at: spec.last_worn_at,
        created_at: createdBase,
        updated_at: resolvedNowIso,
      },
      `DemoGarment[${spec.idx}]`,
    );

    if (spec.in_laundry) {
      laundryState = toggleLaundryManual(laundryState, garment.id, true, resolvedNowIso);
    }

    return garment;
  });

  let savingsBudgetState = setAnnualBudget(createEmptySavingsBudgetState(), 600);
  savingsBudgetState = recordAvoidedPurchase(
    savingsBudgetState,
    {
      category: "outerwear",
      season: "winter",
      color_primary: "black",
      price_eur: 85,
      note: "Импулсивно зимно яке на намаление",
    },
    "STOP",
    isoInCurrentYear(nowMs, 18),
  );
  savingsBudgetState = recordAvoidedPurchase(
    savingsBudgetState,
    {
      category: "sweater_hoodie",
      season: "transitional",
      color_primary: "navy",
      price_eur: 55,
      note: "Втори тъмносин суичър",
    },
    "THINK",
    isoInCurrentYear(nowMs, 6),
  );

  return {
    garments,
    laundryState,
    savingsBudgetState,
  };
}

/**
 * Fail-closed guard before loading Demo Mode.
 * Never allows silently overwriting real user wardrobe data.
 */
export function canLoadDemoSafely(existingGarments, isDemoActive) {
  const count = Array.isArray(existingGarments) ? existingGarments.length : 0;
  const demoActive = Boolean(isDemoActive);

  if (count > 0 && !demoActive) {
    return {
      allowed: false,
      requiresConfirmation: true,
      reason:
        `В гардероба вече има ${count} реални дрехи. Зареждането на Демо режим ще ги замени. ` +
        "Препоръчително е първо да свалиш Master Backup (JSON) от таб „Данни“.",
    };
  }

  return {
    allowed: true,
    requiresConfirmation: false,
    reason: "",
  };
}

function resolveColorInfo(colorPrimary) {
  const key = String(colorPrimary || "").trim().toLowerCase();
  const preset = COLOR_PRESETS.find((p) => p.key === key);
  if (preset) {
    return { label: preset.label, swatch: preset.swatch };
  }
  if (EXTRA_COLOR_META[key]) {
    return EXTRA_COLOR_META[key];
  }
  return { label: colorPrimary || "Друг", swatch: "#64748b" };
}

function drawCategorySilhouette(ctx, category, strokeColor) {
  ctx.save();
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 6;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (category === "jeans_pants") {
    ctx.beginPath();
    ctx.moveTo(126, 76);
    ctx.lineTo(194, 76);
    ctx.lineTo(202, 194);
    ctx.lineTo(170, 194);
    ctx.lineTo(160, 126);
    ctx.lineTo(150, 194);
    ctx.lineTo(118, 194);
    ctx.closePath();
    ctx.stroke();
  } else if (category === "shorts") {
    ctx.beginPath();
    ctx.moveTo(122, 86);
    ctx.lineTo(198, 86);
    ctx.lineTo(206, 166);
    ctx.lineTo(168, 166);
    ctx.lineTo(160, 134);
    ctx.lineTo(152, 166);
    ctx.lineTo(114, 166);
    ctx.closePath();
    ctx.stroke();
  } else if (category === "shoes") {
    ctx.beginPath();
    ctx.moveTo(96, 152);
    ctx.lineTo(132, 112);
    ctx.lineTo(154, 128);
    ctx.lineTo(202, 138);
    ctx.quadraticCurveTo(226, 144, 224, 168);
    ctx.lineTo(96, 168);
    ctx.closePath();
    ctx.stroke();
  } else if (category === "outerwear") {
    ctx.beginPath();
    ctx.moveTo(136, 76);
    ctx.lineTo(184, 76);
    ctx.lineTo(222, 108);
    ctx.lineTo(204, 132);
    ctx.lineTo(194, 122);
    ctx.lineTo(194, 194);
    ctx.lineTo(126, 194);
    ctx.lineTo(126, 122);
    ctx.lineTo(116, 132);
    ctx.lineTo(98, 108);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(160, 78);
    ctx.lineTo(160, 192);
    ctx.stroke();
  } else if (category === "sweater_hoodie") {
    ctx.beginPath();
    ctx.moveTo(138, 80);
    ctx.quadraticCurveTo(160, 62, 182, 80);
    ctx.lineTo(220, 112);
    ctx.lineTo(204, 136);
    ctx.lineTo(192, 124);
    ctx.lineTo(192, 190);
    ctx.lineTo(128, 190);
    ctx.lineTo(128, 124);
    ctx.lineTo(116, 136);
    ctx.lineTo(100, 112);
    ctx.closePath();
    ctx.stroke();
  } else {
    // tshirt / shirt_polo / activewear / other
    ctx.beginPath();
    ctx.moveTo(136, 80);
    ctx.quadraticCurveTo(160, 96, 184, 80);
    ctx.lineTo(218, 104);
    ctx.lineTo(204, 132);
    ctx.lineTo(190, 122);
    ctx.lineTo(190, 190);
    ctx.lineTo(130, 190);
    ctx.lineTo(130, 122);
    ctx.lineTo(116, 132);
    ctx.lineTo(102, 104);
    ctx.closePath();
    ctx.stroke();
  }

  ctx.restore();
}

/**
 * Browser helper (100% offline): render a clean 320x320 dark-themed visual card
 * on HTMLCanvasElement and return a real `image/webp` Blob.
 */
export async function generateDemoThumbnailBlob(garment) {
  if (typeof document === "undefined" || typeof document.createElement !== "function") {
    throw new Error("HTMLCanvasElement is unavailable outside a browser context.");
  }

  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 320;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Could not acquire 2D canvas context for demo thumbnail.");
  }

  const colorInfo = resolveColorInfo(garment.color_primary);
  const catLabel = CATEGORY_LABELS[garment.category] || garment.category;

  // OLED dark gradient background
  const grad = ctx.createLinearGradient(0, 0, 320, 320);
  grad.addColorStop(0, "#121722");
  grad.addColorStop(1, "#090b10");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 320, 320);

  // Subtle card border
  ctx.strokeStyle = "#28354d";
  ctx.lineWidth = 4;
  ctx.strokeRect(8, 8, 304, 304);

  // Top-right DEMO badge
  ctx.fillStyle = "rgba(56, 189, 248, 0.16)";
  ctx.fillRect(228, 22, 68, 26);
  ctx.fillStyle = "#38bdf8";
  ctx.font = "700 13px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("DEMO", 262, 40);

  // Color swatch circle (top-left)
  ctx.beginPath();
  ctx.arc(44, 38, 16, 0, Math.PI * 2);
  ctx.fillStyle = colorInfo.swatch;
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = "rgba(243, 246, 252, 0.55)";
  ctx.stroke();

  // Soft glow behind silhouette
  ctx.beginPath();
  ctx.arc(160, 134, 68, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255, 255, 255, 0.04)";
  ctx.fill();

  // Category silhouette
  const silhouetteStroke =
    colorInfo.swatch.toLowerCase() === "#18181b" ? "#94a3b8" : colorInfo.swatch;
  drawCategorySilhouette(ctx, garment.category, silhouetteStroke);

  // Category title (Bulgarian)
  ctx.fillStyle = "#f3f6fc";
  ctx.font = "700 20px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(catLabel, 160, 244, 280);

  // Color & price subtitle
  const priceSuffix =
    typeof garment.purchase_price_eur === "number" && Number.isFinite(garment.purchase_price_eur)
      ? ` • €${garment.purchase_price_eur.toFixed(0)}`
      : "";
  ctx.fillStyle = "#a5b4cf";
  ctx.font = "600 15px system-ui, sans-serif";
  ctx.fillText(`${colorInfo.label}${priceSuffix}`, 160, 274, 280);

  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (result) => {
        if (result && result.size > 0) {
          resolve(result);
        } else {
          reject(new Error("Canvas failed to encode image/webp demo thumbnail."));
        }
      },
      "image/webp",
      0.88,
    );
  });

  return blob;
}

/**
 * Load the 16-garment Demo Mode into IndexedDB (fail-closed if real data exists and !force).
 */
export async function loadDemoMode(
  storage = dbApi,
  { force = false, nowIso = utcNowIso() } = {},
) {
  const [existingGarments, isDemoActive, targetProfile] = await Promise.all([
    storage.getAllGarments(),
    storage.getMeta(DEMO_MODE_META_KEY),
    storage.getTargetProfile(),
  ]);

  const safety = canLoadDemoSafely(existingGarments, Boolean(isDemoActive));
  if (!safety.allowed && !force) {
    throw new SchemaValidationError(safety.reason);
  }

  const dataset = buildDemoDataset(nowIso);

  // Generate 320x320 offline WebP thumbnails when running in a browser
  const mediaRecords = [];
  if (typeof document !== "undefined" && typeof document.createElement === "function") {
    for (const garment of dataset.garments) {
      const blob = await generateDemoThumbnailBlob(garment);
      mediaRecords.push({
        image_rel_path: garment.image_rel_path,
        blob,
        mime_type: "image/webp",
        updated_at: nowIso,
      });
    }
  }

  await storage.clearMedia();
  await storage.replaceAllFromBundle({
    targetProfile,
    items: dataset.garments,
    schemaVersion: SCHEMA_VERSION,
    importTimestamp: nowIso,
  });

  if (mediaRecords.length > 0) {
    await storage.putMediaBatch(mediaRecords);
  }

  await Promise.all([
    storage.setMeta(LAUNDRY_META_KEY, dataset.laundryState),
    storage.setMeta(SAVINGS_BUDGET_META_KEY, dataset.savingsBudgetState),
    storage.setMeta(SAVED_OUTFITS_META_KEY, []),
    storage.deleteMeta(PACKING_META_KEY),
    storage.setMeta(DEMO_MODE_META_KEY, true),
  ]);

  return {
    garmentCount: dataset.garments.length,
    mediaCount: mediaRecords.length,
    demoActive: true,
  };
}

/**
 * Clear all Demo Mode data and reset IndexedDB to a 100% clean Cold-Start state.
 * Removes garments, media, laundry_state, active_packing_list, saved_outfits,
 * savings_budget_state, and sets `demo_mode_active = false`.
 */
export async function clearDemoData(storage = dbApi) {
  await Promise.all([
    storage.clearGarments(),
    storage.clearMedia(),
    storage.deleteMeta(LAUNDRY_META_KEY),
    storage.deleteMeta(PACKING_META_KEY),
    storage.deleteMeta(SAVED_OUTFITS_META_KEY),
    storage.deleteMeta(SAVINGS_BUDGET_META_KEY),
    storage.setMeta(DEMO_MODE_META_KEY, false),
  ]);

  return {
    cleared: true,
    demoActive: false,
  };
}
