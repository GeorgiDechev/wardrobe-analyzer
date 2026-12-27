/**
 * Pure Rapid Review Queue logic for `needs_review` garment triage.
 *
 * Zero DOM dependencies — deterministic and directly unit-testable in Node.js.
 */

import { utcNowIso, validateGarment } from "./schema.js";

export const REVIEW_REASON_LABELS = Object.freeze({
  low_confidence: "Ниска увереност",
  invalid_json: "Невалиден AI отговор",
  invalid_json_type: "Невалиден AI отговор",
  schema_validation_error: "Невалидна схема",
  provider_timeout: "Таймаут",
  vision_timeout: "Таймаут",
  provider_http_error: "Мрежова грешка",
  vision_http_error: "Мрежова грешка",
  vision_provider_error: "Мрежова грешка",
  image_processing_error: "Грешка при обработка на снимка",
});

/**
 * Translate a canonical or provider-prefixed `review_reason` into Bulgarian UI text.
 */
export function translateReviewReason(reason) {
  if (typeof reason !== "string" || reason.trim().length === 0) {
    return "Изисква проверка";
  }
  const trimmed = reason.trim();
  if (Object.prototype.hasOwnProperty.call(REVIEW_REASON_LABELS, trimmed)) {
    return REVIEW_REASON_LABELS[trimmed];
  }
  if (trimmed.startsWith("schema_validation_error")) {
    return REVIEW_REASON_LABELS.schema_validation_error;
  }
  if (
    trimmed.startsWith("provider_http_error") ||
    trimmed.startsWith("vision_http_error") ||
    trimmed.startsWith("vision_provider_error")
  ) {
    return REVIEW_REASON_LABELS.provider_http_error;
  }
  if (trimmed.startsWith("provider_timeout") || trimmed.startsWith("vision_timeout")) {
    return REVIEW_REASON_LABELS.provider_timeout;
  }
  if (trimmed.startsWith("invalid_json")) {
    return REVIEW_REASON_LABELS.invalid_json;
  }
  if (trimmed.startsWith("image_processing_error")) {
    return REVIEW_REASON_LABELS.image_processing_error;
  }
  return trimmed;
}

/**
 * Filter garments to `review_state === "needs_review"` and sort deterministically:
 *   1. Lowest `ai_confidence` first (null/missing confidence treated as lowest priority -1)
 *   2. Earliest `created_at` first
 *   3. Lexicographical `id` tie-breaker
 */
export function buildReviewQueue(garments) {
  if (!Array.isArray(garments)) {
    return [];
  }

  return garments
    .filter((garment) => garment && garment.review_state === "needs_review")
    .slice()
    .sort((a, b) => {
      const confA =
        typeof a.ai_confidence === "number" && Number.isFinite(a.ai_confidence)
          ? a.ai_confidence
          : -1;
      const confB =
        typeof b.ai_confidence === "number" && Number.isFinite(b.ai_confidence)
          ? b.ai_confidence
          : -1;
      if (confA !== confB) {
        return confA - confB;
      }

      const createdA = String(a.created_at || "");
      const createdB = String(b.created_at || "");
      if (createdA !== createdB) {
        return createdA < createdB ? -1 : 1;
      }

      const idA = String(a.id || "");
      const idB = String(b.id || "");
      if (idA === idB) return 0;
      return idA < idB ? -1 : 1;
    });
}

/**
 * Confirm a reviewed garment with optional field overrides (fail-closed via `validateGarment`).
 * Preserves all v2 Cost-Per-Wear & Rotation fields, sets `review_state = "ok"`,
 * clears `review_reason = null`, and updates `updated_at`.
 */
export function applyConfirmReview(garment, overrides = {}, nowIso = utcNowIso()) {
  if (!garment || typeof garment !== "object" || Array.isArray(garment)) {
    throw new TypeError("applyConfirmReview expects a garment object.");
  }
  if (
    overrides !== undefined &&
    overrides !== null &&
    (typeof overrides !== "object" || Array.isArray(overrides))
  ) {
    throw new TypeError("applyConfirmReview overrides must be a plain object.");
  }

  const patch = overrides || {};
  return validateGarment(
    {
      ...garment,
      ...patch,
      review_state: "ok",
      review_reason: null,
      updated_at: nowIso,
    },
    "ConfirmReviewGarment",
  );
}

/**
 * Mark a reviewed garment as `status = "declutter"` and `review_state = "ok"`.
 * Preserves all v2 Cost-Per-Wear & Rotation fields and validates fail-closed.
 */
export function applyDeclutterReview(garment, nowIso = utcNowIso()) {
  if (!garment || typeof garment !== "object" || Array.isArray(garment)) {
    throw new TypeError("applyDeclutterReview expects a garment object.");
  }

  return validateGarment(
    {
      ...garment,
      status: "declutter",
      review_state: "ok",
      review_reason: null,
      updated_at: nowIso,
    },
    "DeclutterReviewGarment",
  );
}

/**
 * Move `currentId` to the end of the session queue without mutating the input array
 * or persisting any database change.
 */
export function skipCurrentInQueue(queueIds, currentId) {
  if (!Array.isArray(queueIds)) {
    return [];
  }
  const next = queueIds.slice();
  const idx = next.indexOf(currentId);
  if (idx === -1 || next.length <= 1) {
    return next;
  }
  next.splice(idx, 1);
  next.push(currentId);
  return next;
}
