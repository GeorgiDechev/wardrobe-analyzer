/**
 * Client-side photo capture processor:
 *   1) Resize via HTMLCanvasElement so the long edge is <= 1024px (preserving aspect ratio).
 *   2) Encode to image/webp (quality = 0.80) with fail-closed validation.
 *   3) Compute SHA-256 over the encoded WebP bytes -> file_sha256, id (16 hex), image_rel_path.
 */

import { sha256HexFromBytes } from "./crypto.js";

export const MAX_IMAGE_SIDE_PX = 1024;
export const WEBP_QUALITY = 0.8;

export class ImageCaptureError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = "ImageCaptureError";
    if (cause) {
      this.cause = cause;
    }
  }
}

/**
 * Pure helper computing target canvas dimensions bounded by `maxSidePx`.
 * Never upscales images that are already within `maxSidePx`.
 */
export function computeScaledDimensions(width, height, maxSidePx = MAX_IMAGE_SIDE_PX) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new ImageCaptureError(`Invalid source image dimensions: ${width}x${height}`);
  }
  const longSide = Math.max(width, height);
  if (longSide <= maxSidePx) {
    return { width: Math.round(width), height: Math.round(height) };
  }
  const scale = maxSidePx / longSide;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

async function decodeImageSource(file) {
  if (typeof globalThis.createImageBitmap === "function") {
    const bitmap = await globalThis.createImageBitmap(file);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      cleanup: () => {
        if (typeof bitmap.close === "function") {
          bitmap.close();
        }
      },
    };
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new ImageCaptureError("Failed to decode selected image file."));
      element.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

function canvasToWebpBlob(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob || blob.size === 0) {
          reject(
            new ImageCaptureError(
              "WebP encoding returned an empty Blob (fail-closed). Check browser WebP support.",
            ),
          );
          return;
        }
        if (blob.type !== "image/webp") {
          reject(
            new ImageCaptureError(
              `Browser encoded "${blob.type || "unknown"}" instead of "image/webp" (fail-closed).`,
            ),
          );
          return;
        }
        resolve(blob);
      },
      "image/webp",
      quality,
    );
  });
}

/**
 * Resize an image File/Blob to <= 1024px WebP (0.80) and compute its deterministic SHA-256 ID.
 */
export async function processImageFileToWebp(
  file,
  { maxSidePx = MAX_IMAGE_SIDE_PX, quality = WEBP_QUALITY } = {},
) {
  if (!(file instanceof Blob) || file.size === 0) {
    throw new ImageCaptureError("No valid non-empty image file was provided.");
  }

  const decoded = await decodeImageSource(file);
  try {
    const { width, height } = computeScaledDimensions(decoded.width, decoded.height, maxSidePx);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new ImageCaptureError("Unable to acquire 2D canvas context for image resizing.");
    }
    ctx.drawImage(decoded.source, 0, 0, width, height);

    const webpBlob = await canvasToWebpBlob(canvas, quality);
    const webpBytes = new Uint8Array(await webpBlob.arrayBuffer());
    if (webpBytes.byteLength === 0) {
      throw new ImageCaptureError("Encoded WebP byte buffer is empty (fail-closed).");
    }

    const fileSha256 = await sha256HexFromBytes(webpBytes);
    const id = fileSha256.slice(0, 16);
    const imageRelPath = `media_webp/${id}.webp`;

    return {
      id,
      file_sha256: fileSha256,
      image_rel_path: imageRelPath,
      blob: webpBlob,
      mime_type: "image/webp",
      width,
      height,
      size_bytes: webpBlob.size,
    };
  } finally {
    decoded.cleanup();
  }
}
