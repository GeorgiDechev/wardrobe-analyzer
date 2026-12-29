/**
 * Reusable Anatomical Mannequin Studio UI Component (100% offline, zero external URLs).
 *
 * Features:
 *   - Minimalist inline SVG male silhouette (no xmlns URL) centered in studio stage
 *   - Studio backdrop toggle ("Светло студио" | "Тъмно студио")
 *   - Offscreen 16x16 canvas alpha detection (cached per garment.id) applying
 *     `.mannequin-piece--cutout` (drop-shadow) vs `.mannequin-piece--framed`
 *   - Tap-to-Swap rotation + compact horizontal clean-candidate picker
 *   - Outerwear layer toggle ("Със яке / Без яке")
 *   - 720x1080 Share Card canvas renderer (pure Canvas 2D vector silhouette) + Web Share / download fallback
 *   - Strict URL.revokeObjectURL cleanup on destroy/update
 */

import { triggerBlobDownload } from "../backup.js";
import { normalizeColor } from "../color_harmony.js";
import { isGarmentInLaundry, normalizeLaundryState } from "../laundry.js";
import {
  STORE_CANDIDATE_ID,
  buildMannequinLayout,
  findSwapCandidatesForSlot,
  normalizeStudioTheme,
  pickNextSwapCandidate,
} from "../mannequin.js";
import { CATEGORY_LABELS, utcNowIso } from "../schema.js";

const transparencyCache = new Map();

const CANONICAL_COLOR_HEX = Object.freeze({
  black: "#18181b",
  white: "#f4f4f5",
  grey: "#71717a",
  navy: "#1e3a5f",
  beige: "#d6c5a9",
  brown: "#784421",
  denim: "#3b5998",
  olive: "#556b2f",
  green: "#15803d",
  blue: "#2563eb",
  burgundy: "#7f1d1d",
  red: "#dc2626",
  yellow: "#eab308",
  orange: "#ea580c",
  purple: "#7e22ce",
  pink: "#ec4899",
  other: "#64748b",
});

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Resolve a realistic CSS hex swatch color for any Bulgarian/English color name.
 */
export function getCanonicalColorHex(colorPrimary) {
  const key = normalizeColor(colorPrimary);
  return CANONICAL_COLOR_HEX[key] || CANONICAL_COLOR_HEX.other;
}

function getStrokeForFill(hexColor) {
  const normalized = String(hexColor || "").toLowerCase();
  if (normalized === "#f4f4f5" || normalized === "#d6c5a9" || normalized === "#eab308") {
    return "#334155";
  }
  return "rgba(255,255,255,0.45)";
}

/**
 * Minimalist anatomical male silhouette inline SVG (zero xmlns URL).
 */
export function getAnatomicalSilhouetteSvg() {
  return `
    <svg class="mannequin-silhouette-svg" viewBox="0 0 260 440" fill="none" aria-hidden="true">
      <circle cx="130" cy="40" r="24" class="silhouette-fill silhouette-stroke" stroke-width="1.5"/>
      <path d="M118 62 L142 62 L145 80 L115 80 Z" class="silhouette-fill silhouette-stroke" stroke-width="1.2"/>
      <path d="M115 79 Q130 88 145 79 L186 96 Q204 104 206 126 L210 214 Q210 226 198 228 Q186 229 184 216 L177 146 L172 226 L176 388 Q176 404 160 404 L148 404 Q138 404 136 390 L132 272 L128 272 L124 390 Q122 404 112 404 L100 404 Q84 404 84 388 L88 226 L83 146 L76 216 Q74 229 62 228 Q50 226 50 214 L54 126 Q56 104 74 96 Z" class="silhouette-fill silhouette-stroke" stroke-width="1.5" stroke-linejoin="round"/>
      <path d="M98 406 L124 406 L128 424 Q129 432 118 432 L86 432 Q76 432 78 422 L90 408 Z" class="silhouette-fill silhouette-stroke" stroke-width="1.2"/>
      <path d="M136 406 L162 406 L170 408 L182 422 Q184 432 174 432 L142 432 Q131 432 132 424 Z" class="silhouette-fill silhouette-stroke" stroke-width="1.2"/>
    </svg>
  `;
}

/**
 * Render an inline SVG garment vector silhouette tinted with the garment's color.
 */
export function renderCategorySilhouetteSvg(category, colorPrimary) {
  const fill = escapeHtml(getCanonicalColorHex(colorPrimary));
  const stroke = escapeHtml(getStrokeForFill(fill));

  if (category === "outerwear") {
    return `
      <svg viewBox="0 0 100 110" class="garment-vector-svg" aria-hidden="true">
        <path d="M34 10 L50 20 L66 10 L82 18 L92 54 L76 58 L71 36 L71 98 L52 98 L52 34 L48 34 L48 98 L29 98 L29 36 L24 58 L8 54 L18 18 Z" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>
        <path d="M34 10 L48 34 M66 10 L52 34" stroke="${stroke}" stroke-width="2"/>
      </svg>
    `;
  }
  if (category === "sweater_hoodie") {
    return `
      <svg viewBox="0 0 100 105" class="garment-vector-svg" aria-hidden="true">
        <path d="M36 12 Q50 24 64 12 L80 20 L92 56 L77 60 L71 38 L71 92 L29 92 L29 38 L23 60 L8 56 L20 20 Z" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>
        <rect x="29" y="84" width="42" height="8" rx="2" fill="rgba(0,0,0,0.16)"/>
      </svg>
    `;
  }
  if (category === "jeans_pants") {
    return `
      <svg viewBox="0 0 90 120" class="garment-vector-svg" aria-hidden="true">
        <path d="M22 10 L68 10 L74 112 L52 112 L46 44 L44 44 L38 112 L16 112 Z" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>
        <line x1="22" y1="20" x2="68" y2="20" stroke="${stroke}" stroke-width="1.5"/>
      </svg>
    `;
  }
  if (category === "shorts") {
    return `
      <svg viewBox="0 0 90 80" class="garment-vector-svg" aria-hidden="true">
        <path d="M18 12 L72 12 L78 66 L51 66 L46 38 L44 38 L39 66 L12 66 Z" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>
        <line x1="18" y1="22" x2="72" y2="22" stroke="${stroke}" stroke-width="1.5"/>
      </svg>
    `;
  }
  if (category === "shoes") {
    return `
      <svg viewBox="0 0 120 60" class="garment-vector-svg" aria-hidden="true">
        <path d="M12 36 L16 20 L30 22 Q36 32 50 34 L54 44 L10 44 Z" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>
        <path d="M64 36 L68 20 L82 22 Q88 32 104 34 L108 44 L62 44 Z" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>
        <line x1="10" y1="45" x2="54" y2="45" stroke="#ffffff" stroke-width="3"/>
        <line x1="62" y1="45" x2="108" y2="45" stroke="#ffffff" stroke-width="3"/>
      </svg>
    `;
  }
  // tshirt, shirt_polo, activewear, other
  return `
    <svg viewBox="0 0 100 100" class="garment-vector-svg" aria-hidden="true">
      <path d="M35 12 Q50 24 65 12 L84 22 L92 42 L74 48 L69 34 L69 90 L31 90 L31 34 L26 48 L8 42 L16 22 Z" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>
    </svg>
  `;
}

async function decodeBlobToDrawable(blob) {
  if (typeof globalThis.createImageBitmap === "function") {
    const bitmap = await globalThis.createImageBitmap(blob);
    return {
      drawable: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      cleanup: () => {
        if (typeof bitmap.close === "function") {
          bitmap.close();
        }
      },
    };
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Failed to decode image blob for mannequin."));
      el.src = url;
    });
    return {
      drawable: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(url),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

/**
 * Detect whether a WebP/PNG Blob has a transparent background using a 16x16 offscreen canvas.
 * Checks alpha values of the 4 corners (< 1 ms) and caches results in memory by garment.id.
 */
export async function detectBlobTransparency(blob, cacheKey = null) {
  if (!(blob instanceof Blob) || blob.size === 0) {
    return false;
  }
  const useCache =
    typeof cacheKey === "string" &&
    cacheKey.trim().length > 0 &&
    cacheKey !== STORE_CANDIDATE_ID;
  if (useCache && transparencyCache.has(cacheKey)) {
    return transparencyCache.get(cacheKey);
  }

  if (typeof document === "undefined") {
    return false;
  }

  let decoded = null;
  try {
    decoded = await decodeBlobToDrawable(blob);
    const canvas = document.createElement("canvas");
    canvas.width = 16;
    canvas.height = 16;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      return false;
    }
    ctx.clearRect(0, 0, 16, 16);
    ctx.drawImage(decoded.drawable, 0, 0, 16, 16);
    const data = ctx.getImageData(0, 0, 16, 16).data;
    const cornerIndices = [
      (0 * 16 + 0) * 4 + 3,
      (0 * 16 + 15) * 4 + 3,
      (15 * 16 + 0) * 4 + 3,
      (15 * 16 + 15) * 4 + 3,
    ];
    let transparentCorners = 0;
    for (const idx of cornerIndices) {
      if (data[idx] < 180) {
        transparentCorners += 1;
      }
    }
    const isTransparent = transparentCorners >= 3;
    if (useCache) {
      transparencyCache.set(cacheKey, isTransparent);
    }
    return isTransparent;
  } catch (err) {
    console.warn("Alpha transparency detection failed safely:", err);
    return false;
  } finally {
    if (decoded) {
      decoded.cleanup();
    }
  }
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawCanvasSilhouette(ctx, theme) {
  const isLight = theme === "light";
  const fill = isLight ? "rgba(100, 116, 139, 0.16)" : "rgba(148, 163, 184, 0.14)";
  const stroke = isLight ? "rgba(51, 65, 85, 0.28)" : "rgba(203, 213, 225, 0.25)";

  ctx.save();
  ctx.translate(100, 116);
  ctx.scale(2.0, 1.92);
  ctx.fillStyle = fill;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1.6;
  ctx.lineJoin = "round";

  // Head
  ctx.beginPath();
  ctx.arc(130, 40, 24, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Neck
  ctx.beginPath();
  ctx.moveTo(118, 62);
  ctx.lineTo(142, 62);
  ctx.lineTo(145, 80);
  ctx.lineTo(115, 80);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Torso, arms & legs
  ctx.beginPath();
  ctx.moveTo(115, 79);
  ctx.quadraticCurveTo(130, 88, 145, 79);
  ctx.lineTo(186, 96);
  ctx.quadraticCurveTo(204, 104, 206, 126);
  ctx.lineTo(210, 214);
  ctx.quadraticCurveTo(210, 226, 198, 228);
  ctx.quadraticCurveTo(186, 229, 184, 216);
  ctx.lineTo(177, 146);
  ctx.lineTo(172, 226);
  ctx.lineTo(176, 388);
  ctx.quadraticCurveTo(176, 404, 160, 404);
  ctx.lineTo(148, 404);
  ctx.quadraticCurveTo(138, 404, 136, 390);
  ctx.lineTo(132, 272);
  ctx.lineTo(128, 272);
  ctx.lineTo(124, 390);
  ctx.quadraticCurveTo(122, 404, 112, 404);
  ctx.lineTo(100, 404);
  ctx.quadraticCurveTo(84, 404, 84, 388);
  ctx.lineTo(88, 226);
  ctx.lineTo(83, 146);
  ctx.lineTo(76, 216);
  ctx.quadraticCurveTo(74, 229, 62, 228);
  ctx.quadraticCurveTo(50, 226, 50, 214);
  ctx.lineTo(54, 126);
  ctx.quadraticCurveTo(56, 104, 74, 96);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Shoes outline
  ctx.beginPath();
  ctx.moveTo(98, 406);
  ctx.lineTo(124, 406);
  ctx.lineTo(128, 424);
  ctx.quadraticCurveTo(129, 432, 118, 432);
  ctx.lineTo(86, 432);
  ctx.quadraticCurveTo(76, 432, 78, 422);
  ctx.lineTo(90, 408);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(136, 406);
  ctx.lineTo(162, 406);
  ctx.lineTo(170, 408);
  ctx.lineTo(182, 422);
  ctx.quadraticCurveTo(184, 432, 174, 432);
  ctx.lineTo(142, 432);
  ctx.quadraticCurveTo(131, 432, 132, 424);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.restore();
}

function getShareCardRectForItem(item) {
  switch (item.zone_key) {
    case "torso_base":
      return item.position === "torso_underlayer"
        ? { x: 112, y: 270, w: 230, h: 250 }
        : { x: 235, y: 266, w: 250, h: 270 };
    case "torso_mid":
      return { x: 248, y: 262, w: 255, h: 275 };
    case "torso_outer":
      return { x: 404, y: 256, w: 242, h: 310 };
    case "legs":
      return { x: 235, y: 540, w: 250, h: 276 };
    case "feet":
      return { x: 240, y: 818, w: 240, h: 120 };
    default:
      return { x: 455, y: 590, w: 185, h: 185 };
  }
}

function drawVectorGarmentOnCanvas(ctx, category, colorHex, rect) {
  ctx.save();
  ctx.fillStyle = colorHex;
  ctx.strokeStyle = getStrokeForFill(colorHex);
  ctx.lineWidth = 3;
  ctx.shadowColor = "rgba(15, 23, 42, 0.25)";
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 6;

  drawRoundedRectPath(ctx, rect.x + 18, rect.y + 18, rect.w - 36, rect.h - 36, 20);
  ctx.fill();
  ctx.stroke();

  ctx.shadowColor = "transparent";
  ctx.fillStyle =
    colorHex.toLowerCase() === "#f4f4f5" || colorHex.toLowerCase() === "#d6c5a9"
      ? "#0f172a"
      : "#f8fafc";
  ctx.font = "700 22px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(
    CATEGORY_LABELS[category] || category,
    rect.x + rect.w / 2,
    rect.y + rect.h / 2,
  );
  ctx.restore();
}

/**
 * Render a 720x1080 studio Share Card PNG/WebP Blob on HTMLCanvasElement (100% offline).
 */
export async function renderMannequinShareCardBlob(
  layout,
  mediaBlobs,
  studioTheme = "light",
  metaInfo = {},
) {
  const theme = normalizeStudioTheme(studioTheme);
  const isLight = theme === "light";
  const canvas = document.createElement("canvas");
  canvas.width = 720;
  canvas.height = 1080;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Неуспешно създаване на 2D canvas за картичката.");
  }

  // Studio gradient background
  const grad = ctx.createLinearGradient(0, 0, 0, 1080);
  if (isLight) {
    grad.addColorStop(0, "#e2e8f0");
    grad.addColorStop(1, "#cbd5e1");
  } else {
    grad.addColorStop(0, "#1e293b");
    grad.addColorStop(1, "#0f172a");
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 720, 1080);

  // Subtle inner frame
  ctx.strokeStyle = isLight ? "rgba(15, 23, 42, 0.14)" : "rgba(248, 250, 252, 0.16)";
  ctx.lineWidth = 2;
  drawRoundedRectPath(ctx, 20, 20, 680, 1040, 28);
  ctx.stroke();

  // Header title & harmony pill
  const titleText =
    metaInfo && typeof metaInfo.title === "string" && metaInfo.title.trim()
      ? metaInfo.title.trim()
      : "Wardrobe Analyzer • Визия";
  const subtitleText =
    metaInfo && typeof metaInfo.subtitle === "string" ? metaInfo.subtitle.trim() : "";
  const harmonyPct =
    metaInfo && Number.isFinite(metaInfo.harmonyPct) ? Math.round(metaInfo.harmonyPct) : null;

  ctx.fillStyle = isLight ? "#0f172a" : "#f8fafc";
  ctx.font = "800 32px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(titleText.slice(0, 32), 46, 78);

  if (subtitleText) {
    ctx.fillStyle = isLight ? "#475569" : "#94a3b8";
    ctx.font = "600 20px system-ui, -apple-system, sans-serif";
    ctx.fillText(subtitleText.slice(0, 48), 46, 110);
  }

  if (harmonyPct !== null) {
    drawRoundedRectPath(ctx, 514, 46, 160, 52, 26);
    ctx.fillStyle = isLight ? "#0f172a" : "#34d399";
    ctx.fill();
    ctx.fillStyle = isLight ? "#f8fafc" : "#052e16";
    ctx.font = "800 22px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`${harmonyPct}% цвят`, 594, 72);
    ctx.textBaseline = "alphabetic";
  }

  // Silhouette backdrop
  drawCanvasSilhouette(ctx, theme);

  // Draw active garments strictly in ascending z-index order
  const items = layout && Array.isArray(layout.activeItems) ? layout.activeItems : [];
  for (const item of items) {
    const g = item.garment;
    const rect = getShareCardRectForItem(item);
    const blob =
      mediaBlobs instanceof Map ? mediaBlobs.get(g.id) || null : null;

    if (!blob) {
      drawVectorGarmentOnCanvas(ctx, g.category, getCanonicalColorHex(g.color_primary), rect);
      continue;
    }

    const isCutout = await detectBlobTransparency(blob, g.id);
    let decoded = null;
    try {
      decoded = await decodeBlobToDrawable(blob);
      const scale = Math.min(rect.w / decoded.width, rect.h / decoded.height);
      const drawW = Math.max(1, decoded.width * scale);
      const drawH = Math.max(1, decoded.height * scale);
      const drawX = rect.x + (rect.w - drawW) / 2;
      const drawY = rect.y + (rect.h - drawH) / 2;

      ctx.save();
      if (isCutout) {
        ctx.shadowColor = isLight ? "rgba(15, 23, 42, 0.34)" : "rgba(0, 0, 0, 0.58)";
        ctx.shadowBlur = 22;
        ctx.shadowOffsetY = 10;
        ctx.drawImage(decoded.drawable, drawX, drawY, drawW, drawH);
      } else {
        drawRoundedRectPath(ctx, drawX, drawY, drawW, drawH, 18);
        ctx.fillStyle = isLight ? "#f8fafc" : "#1e293b";
        ctx.shadowColor = isLight ? "rgba(15, 23, 42, 0.2)" : "rgba(0, 0, 0, 0.45)";
        ctx.shadowBlur = 16;
        ctx.shadowOffsetY = 6;
        ctx.fill();
        ctx.shadowColor = "transparent";
        ctx.clip();
        ctx.drawImage(decoded.drawable, drawX, drawY, drawW, drawH);
        ctx.strokeStyle = isLight ? "rgba(15, 23, 42, 0.16)" : "rgba(255, 255, 255, 0.18)";
        ctx.lineWidth = 2;
        drawRoundedRectPath(ctx, drawX, drawY, drawW, drawH, 18);
        ctx.stroke();
      }
      ctx.restore();
    } catch (err) {
      console.warn(`Share card draw failed for ${g.id}, using silhouette fallback:`, err);
      drawVectorGarmentOnCanvas(ctx, g.category, getCanonicalColorHex(g.color_primary), rect);
    } finally {
      if (decoded) {
        decoded.cleanup();
      }
    }
  }

  // Footer color chips
  const footerY = 972;
  ctx.fillStyle = isLight ? "rgba(255, 255, 255, 0.72)" : "rgba(15, 23, 42, 0.72)";
  drawRoundedRectPath(ctx, 36, footerY - 12, 648, 76, 18);
  ctx.fill();

  const chipItems = items.slice(0, 5);
  const chipCount = chipItems.length;
  if (chipCount > 0) {
    const slotW = 620 / chipCount;
    chipItems.forEach((item, idx) => {
      const cx = 50 + idx * slotW;
      const swatch = getCanonicalColorHex(item.garment.color_primary);
      ctx.beginPath();
      ctx.arc(cx + 14, footerY + 26, 10, 0, Math.PI * 2);
      ctx.fillStyle = swatch;
      ctx.fill();
      ctx.strokeStyle = isLight ? "rgba(15,23,42,0.28)" : "rgba(255,255,255,0.45)";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = isLight ? "#0f172a" : "#f1f5f9";
      ctx.font = "700 15px system-ui, -apple-system, sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(
        (item.garment.color_primary || "").slice(0, 10),
        cx + 30,
        footerY + 22,
      );
      ctx.fillStyle = isLight ? "#475569" : "#94a3b8";
      ctx.font = "600 12px system-ui, -apple-system, sans-serif";
      ctx.fillText(
        (CATEGORY_LABELS[item.garment.category] || item.garment.category).slice(0, 12),
        cx + 30,
        footerY + 38,
      );
    });
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob || blob.size === 0) {
          reject(new Error("Неуспешно генериране на Share картичка."));
          return;
        }
        resolve(blob);
      },
      "image/png",
    );
  });
}

/**
 * Collect media blobs, render Share Card, and share via navigator.share({ files })
 * with a clean offline download fallback.
 */
export async function shareOrDownloadMannequinCard({
  layout,
  dbApi,
  extraBlobsById = null,
  studioTheme = "light",
  metaInfo = {},
  filename = "wardrobe-outfit.png",
}) {
  const mediaBlobs = new Map();
  const items = layout && Array.isArray(layout.activeItems) ? layout.activeItems : [];
  for (const item of items) {
    const g = item.garment;
    if (extraBlobsById instanceof Map && extraBlobsById.has(g.id)) {
      mediaBlobs.set(g.id, extraBlobsById.get(g.id));
      continue;
    }
    if (dbApi && typeof dbApi.getMediaBlob === "function" && g.image_rel_path) {
      try {
        const blob = await dbApi.getMediaBlob(g.image_rel_path);
        if (blob) {
          mediaBlobs.set(g.id, blob);
        }
      } catch (err) {
        console.warn(`Could not read media blob for share card (${g.id}):`, err);
      }
    }
  }

  const cardBlob = await renderMannequinShareCardBlob(layout, mediaBlobs, studioTheme, metaInfo);
  const mimeType = cardBlob.type || "image/png";
  const resolvedName =
    mimeType === "image/webp" ? filename.replace(/\.png$/i, ".webp") : filename;

  if (
    typeof navigator !== "undefined" &&
    typeof navigator.share === "function" &&
    typeof navigator.canShare === "function" &&
    typeof File === "function"
  ) {
    try {
      const file = new File([cardBlob], resolvedName, { type: mimeType });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: metaInfo && metaInfo.title ? metaInfo.title : "Моята визия",
        });
        return { method: "shared", blob: cardBlob };
      }
    } catch (err) {
      if (err && err.name === "AbortError") {
        return { method: "cancelled", blob: cardBlob };
      }
      console.warn("navigator.share unavailable for Share Card, downloading instead:", err);
    }
  }

  triggerBlobDownload(resolvedName, cardBlob);
  return { method: "downloaded", blob: cardBlob };
}

function getZoneClasses(item) {
  const classes = ["mannequin-zone"];
  if (item.zone_key === "torso_base") {
    classes.push("mannequin-zone--torso-base");
    if (item.position === "torso_underlayer") {
      classes.push("is-underlayer");
    }
  } else if (item.zone_key === "torso_mid") {
    classes.push("mannequin-zone--torso-mid");
  } else if (item.zone_key === "torso_outer") {
    classes.push("mannequin-zone--torso-outer");
  } else if (item.zone_key === "legs") {
    classes.push("mannequin-zone--legs");
  } else if (item.zone_key === "feet") {
    classes.push("mannequin-zone--feet");
  } else {
    classes.push("mannequin-zone--other");
  }
  return classes.join(" ");
}

/**
 * Mount an interactive Anatomical Mannequin stage inside `hostEl`.
 * Returns `{ destroy(), update(nextConfig), getShowOuterwear() }`.
 */
export function mountMannequinStage(hostEl, initialConfig) {
  if (!hostEl) {
    return {
      destroy() {},
      update() {},
      getShowOuterwear() {
        return true;
      },
    };
  }

  let config = { ...initialConfig };
  let studioTheme = normalizeStudioTheme(config.studioTheme);
  let showOuterwear = config.showOuterwear !== false;
  let openSwapSlotKey = null;
  let disposed = false;
  let renderGen = 0;
  const stageUrls = new Set();

  const revokeStageUrls = () => {
    for (const url of stageUrls) {
      URL.revokeObjectURL(url);
    }
    stageUrls.clear();
  };

  const render = () => {
    if (disposed) return;
    renderGen += 1;
    const myGen = renderGen;
    revokeStageUrls();

    const slots = Array.isArray(config.slots) ? config.slots : [];
    const layout = buildMannequinLayout(slots, { showOuterwear });
    const normLaundry = normalizeLaundryState(config.laundryState);
    const lockedIds = config.lockedGarmentIds instanceof Set ? config.lockedGarmentIds : new Set();
    const extraBlobs = config.extraBlobsById instanceof Map ? config.extraBlobsById : null;
    const allGarments = Array.isArray(config.garments) ? config.garments : [];
    const includeLaundry = Boolean(config.includeLaundry);
    const interactiveSwap = Boolean(config.interactiveSwap);
    const harmonyPct = Number.isFinite(config.harmonyPct) ? Math.round(config.harmonyPct) : null;

    const piecesHtml = layout.activeItems
      .map((item) => {
        const g = item.garment;
        const catLabel = CATEGORY_LABELS[g.category] || g.category;
        const isLocked = lockedIds.has(g.id) || Boolean(g.isStoreCandidate);
        const isDirty = !g.isStoreCandidate && g.status === "active" && isGarmentInLaundry(normLaundry, g.id);
        const candidates =
          interactiveSwap && !isLocked
            ? findSwapCandidatesForSlot(slots, item.slot_key, allGarments, normLaundry, {
                includeLaundry,
                nowIso: utcNowIso(),
              })
            : [];
        const canSwap = interactiveSwap && !isLocked && candidates.length > 0;
        const zoneClasses = getZoneClasses(item);
        const isSelectedForSwap = openSwapSlotKey === item.slot_key;

        let badgeHtml = "";
        if (g.isStoreCandidate) {
          badgeHtml = `<span class="mannequin-pill mannequin-pill--store">Проба</span>`;
        } else if (isLocked) {
          badgeHtml = `<span class="mannequin-pill mannequin-pill--anchor">Котва</span>`;
        } else if (canSwap) {
          badgeHtml = `<span class="mannequin-swap-badge">Смени ↻</span>`;
        }

        const dirtyHtml = isDirty
          ? `<span class="mannequin-pill mannequin-pill--laundry">В коша</span>`
          : "";

        return `
          <div
            class="${zoneClasses} ${isSelectedForSwap ? "is-swap-active" : ""}"
            data-zone="${escapeHtml(item.zone_key)}"
            data-position="${escapeHtml(item.position)}"
            data-slot-key="${escapeHtml(item.slot_key)}"
            style="z-index: ${item.z_index};"
          >
            ${
              canSwap
                ? `<button type="button" class="mannequin-piece-btn mannequin-piece--placeholder" data-mannequin-swap="${escapeHtml(item.slot_key)}" data-garment-id="${escapeHtml(g.id)}" aria-label="Смени ${escapeHtml(catLabel)} (${escapeHtml(g.color_primary)})">`
                : `<div class="mannequin-piece-static mannequin-piece--placeholder" data-garment-id="${escapeHtml(g.id)}" aria-label="${escapeHtml(catLabel)} (${escapeHtml(g.color_primary)})">`
            }
              <span class="mannequin-media-slot" data-media-id="${escapeHtml(g.id)}">
                ${renderCategorySilhouetteSvg(g.category, g.color_primary)}
              </span>
              ${badgeHtml}
              ${dirtyHtml}
            ${canSwap ? `</button>` : `</div>`}
          </div>
        `;
      })
      .join("");

    // Compact horizontal candidate picker below stage when user taps a swappable piece
    let swapDrawerHtml = "";
    if (interactiveSwap && openSwapSlotKey) {
      const currentSlot = slots.find((s) => s && s.slot_key === openSwapSlotKey);
      const candidates = findSwapCandidatesForSlot(
        slots,
        openSwapSlotKey,
        allGarments,
        normLaundry,
        { includeLaundry, nowIso: utcNowIso() },
      );
      if (currentSlot && candidates.length > 0) {
        swapDrawerHtml = `
          <div class="mannequin-swap-drawer" aria-label="Алтернативни дрехи за смяна">
            <div class="mannequin-swap-drawer-head">
              <span>Други за <strong>${escapeHtml(currentSlot.slot_label)}</strong> (${candidates.length})</span>
              <button type="button" class="mannequin-drawer-close" data-close-swap-drawer aria-label="Затвори избора">✕</button>
            </div>
            <div class="mannequin-swap-scroll">
              ${candidates
                .slice(0, 10)
                .map(
                  (cand) => `
                    <button
                      type="button"
                      class="mannequin-swap-option"
                      data-pick-swap-slot="${escapeHtml(openSwapSlotKey)}"
                      data-pick-swap-id="${escapeHtml(cand.id)}"
                    >
                      <span class="mannequin-swap-thumb" data-swap-thumb-path="${escapeHtml(cand.image_rel_path || "")}">
                        ${renderCategorySilhouetteSvg(cand.category, cand.color_primary)}
                      </span>
                      <span class="mannequin-swap-label">${escapeHtml(cand.color_primary)}</span>
                    </button>
                  `,
                )
                .join("")}
            </div>
          </div>
        `;
      }
    }

    const themeBtnLabel = studioTheme === "light" ? "☀ Светло" : "☾ Тъмно";
    const outerBtnLabel = showOuterwear ? "Със яке" : "Без яке";

    hostEl.innerHTML = `
      <div class="mannequin-wrapper">
        <div class="mannequin-stage mannequin-stage--${studioTheme}" data-studio-theme="${studioTheme}">
          <div class="mannequin-toolbar">
            <button
              type="button"
              class="mannequin-tool-btn"
              data-toggle-studio-theme
              aria-label="Превключи студиен фон"
            >
              ${themeBtnLabel}
            </button>
            <div class="mannequin-toolbar-right">
              ${
                harmonyPct !== null
                  ? `<span class="mannequin-harmony-pill">${harmonyPct}% цвят</span>`
                  : ""
              }
              ${
                layout.hasOuterwear
                  ? `<button type="button" class="mannequin-tool-btn ${showOuterwear ? "is-on" : ""}" data-toggle-outerwear aria-pressed="${showOuterwear ? "true" : "false"}">${outerBtnLabel}</button>`
                  : ""
              }
            </div>
          </div>

          <div class="mannequin-canvas">
            ${getAnatomicalSilhouetteSvg()}
            ${
              layout.activeItems.length === 0
                ? `<div class="mannequin-empty-hint">Избери дрехи по-долу</div>`
                : piecesHtml
            }
          </div>
        </div>
        ${swapDrawerHtml}
      </div>
    `;

    // Wire toolbar theme switch
    const themeBtn = hostEl.querySelector("[data-toggle-studio-theme]");
    if (themeBtn) {
      themeBtn.addEventListener("click", () => {
        studioTheme = studioTheme === "light" ? "dark" : "light";
        if (typeof config.onThemeChange === "function") {
          config.onThemeChange(studioTheme);
        }
        render();
      });
    }

    // Wire outerwear toggle
    const outerBtn = hostEl.querySelector("[data-toggle-outerwear]");
    if (outerBtn) {
      outerBtn.addEventListener("click", () => {
        showOuterwear = !showOuterwear;
        render();
      });
    }

    // Wire Tap-to-Swap on pieces
    hostEl.querySelectorAll("[data-mannequin-swap]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const slotKey = btn.getAttribute("data-mannequin-swap");
        if (!slotKey) return;
        const nextGarment = pickNextSwapCandidate(
          slots,
          slotKey,
          allGarments,
          normLaundry,
          { includeLaundry, nowIso: utcNowIso() },
        );
        openSwapSlotKey = slotKey;
        if (nextGarment && typeof config.onSwapGarment === "function") {
          config.onSwapGarment(slotKey, nextGarment);
        } else {
          render();
        }
      });
    });

    // Wire swap drawer close and direct candidate pick
    const closeDrawerBtn = hostEl.querySelector("[data-close-swap-drawer]");
    if (closeDrawerBtn) {
      closeDrawerBtn.addEventListener("click", () => {
        openSwapSlotKey = null;
        render();
      });
    }

    hostEl.querySelectorAll("[data-pick-swap-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const slotKey = btn.getAttribute("data-pick-swap-slot");
        const candId = btn.getAttribute("data-pick-swap-id");
        if (!slotKey || !candId) return;
        const nextGarment = allGarments.find((g) => g && g.id === candId);
        if (nextGarment && typeof config.onSwapGarment === "function") {
          config.onSwapGarment(slotKey, nextGarment);
        }
      });
    });

    // Hydrate garment blobs + detect transparency (< 1 ms 16x16 offscreen canvas)
    for (const item of layout.activeItems) {
      const g = item.garment;
      const mediaSlotEl = hostEl.querySelector(`[data-media-id="${CSS.escape(g.id)}"]`);
      if (!mediaSlotEl) continue;
      const pieceHost = mediaSlotEl.closest(".mannequin-piece-btn, .mannequin-piece-static");

      const applyBlob = async (blob) => {
        if (disposed || myGen !== renderGen || !blob || !mediaSlotEl.isConnected) {
          return;
        }
        const isTransparent = await detectBlobTransparency(blob, g.id);
        if (disposed || myGen !== renderGen || !mediaSlotEl.isConnected) {
          return;
        }
        const url = URL.createObjectURL(blob);
        stageUrls.add(url);
        const img = document.createElement("img");
        img.src = url;
        img.alt = `${CATEGORY_LABELS[g.category] || g.category} (${g.color_primary})`;
        img.className = "mannequin-piece-img";
        mediaSlotEl.innerHTML = "";
        mediaSlotEl.appendChild(img);
        if (pieceHost) {
          pieceHost.classList.remove("mannequin-piece--placeholder");
          pieceHost.classList.add(
            isTransparent ? "mannequin-piece--cutout" : "mannequin-piece--framed",
          );
        }
      };

      if (extraBlobs && extraBlobs.has(g.id)) {
        applyBlob(extraBlobs.get(g.id)).catch((err) => {
          console.warn(`Failed to render RAM store photo for ${g.id}:`, err);
        });
        continue;
      }

      if (config.dbApi && typeof config.dbApi.getMediaBlob === "function" && g.image_rel_path) {
        config.dbApi
          .getMediaBlob(g.image_rel_path)
          .then((blob) => applyBlob(blob))
          .catch((err) => {
            console.warn(`Failed to load mannequin media for ${g.id}:`, err);
          });
      }
    }

    // Hydrate swap drawer thumbs
    hostEl.querySelectorAll("[data-swap-thumb-path]").forEach((thumbEl) => {
      const relPath = thumbEl.getAttribute("data-swap-thumb-path");
      if (!relPath || !config.dbApi || typeof config.dbApi.getMediaBlob !== "function") {
        return;
      }
      config.dbApi
        .getMediaBlob(relPath)
        .then((blob) => {
          if (disposed || myGen !== renderGen || !blob || !thumbEl.isConnected) return;
          const url = URL.createObjectURL(blob);
          stageUrls.add(url);
          const img = document.createElement("img");
          img.src = url;
          img.alt = "Кандидат за смяна";
          img.loading = "lazy";
          thumbEl.innerHTML = "";
          thumbEl.appendChild(img);
        })
        .catch((err) => {
          console.warn(`Failed to load swap candidate thumb for ${relPath}:`, err);
        });
    });
  };

  render();

  return {
    destroy() {
      disposed = true;
      revokeStageUrls();
    },
    update(nextConfig) {
      config = { ...config, ...nextConfig };
      if (nextConfig && nextConfig.studioTheme !== undefined) {
        studioTheme = normalizeStudioTheme(nextConfig.studioTheme);
      }
      if (nextConfig && nextConfig.showOuterwear !== undefined) {
        showOuterwear = Boolean(nextConfig.showOuterwear);
      }
      render();
    },
    getShowOuterwear() {
      return showOuterwear;
    },
    getLayout() {
      return buildMannequinLayout(Array.isArray(config.slots) ? config.slots : [], {
        showOuterwear,
      });
    },
  };
}
