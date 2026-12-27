import assert from "node:assert/strict";
import test from "node:test";

import {
  applyConfirmReview,
  applyDeclutterReview,
  buildReviewQueue,
  skipCurrentInQueue,
  translateReviewReason,
} from "../js/review_queue.js";
import { SchemaValidationError } from "../js/schema.js";

function makeGarment(overrides = {}) {
  return {
    id: "grm_000000000001",
    file_sha256: "a".repeat(64),
    image_rel_path: "media_webp/grm_000000000001.webp",
    category: "other",
    season: "all_season",
    color_primary: "unknown",
    style: "casual",
    status: "active",
    review_state: "needs_review",
    review_reason: "low_confidence",
    ai_confidence: 0.42,
    notes: "needs check",
    purchase_price_eur: 49.95,
    purchase_date: "2026-03-10",
    wear_count: 7,
    last_worn_at: "2026-11-15T09:00:00Z",
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    ...overrides,
  };
}

test("buildReviewQueue filters only needs_review and sorts by lowest ai_confidence then created_at", () => {
  const input = [
    makeGarment({
      id: "grm_ok",
      review_state: "ok",
      review_reason: null,
      ai_confidence: 0.95,
      created_at: "2026-12-01T08:00:00Z",
    }),
    makeGarment({
      id: "grm_mid_later",
      ai_confidence: 0.55,
      created_at: "2026-12-01T12:00:00Z",
    }),
    makeGarment({
      id: "grm_mid_earlier",
      ai_confidence: 0.55,
      created_at: "2026-12-01T09:00:00Z",
    }),
    makeGarment({
      id: "grm_low",
      ai_confidence: 0.25,
      created_at: "2026-12-02T10:00:00Z",
    }),
    makeGarment({
      id: "grm_null_conf",
      ai_confidence: null,
      review_reason: "invalid_json",
      created_at: "2026-12-03T10:00:00Z",
    }),
  ];

  const snapshot = input.map((item) => item.id);
  const queue = buildReviewQueue(input);

  assert.deepEqual(
    queue.map((item) => item.id),
    ["grm_null_conf", "grm_low", "grm_mid_earlier", "grm_mid_later"],
  );
  // Input array must remain untouched.
  assert.deepEqual(
    input.map((item) => item.id),
    snapshot,
  );
});

test("applyConfirmReview validates overrides, clears review_reason, and preserves v2 fields", () => {
  const original = makeGarment({
    category: "other",
    season: "all_season",
    color_primary: "unknown",
    style: "casual",
    review_state: "needs_review",
    review_reason: "low_confidence",
    ai_confidence: 0.51,
    purchase_price_eur: 89.5,
    purchase_date: "2026-04-01",
    wear_count: 12,
    last_worn_at: "2026-12-20T18:00:00Z",
  });

  const confirmed = applyConfirmReview(
    original,
    {
      category: "sweater_hoodie",
      season: "winter",
      color_primary: "  Navy ",
      style: "smart_casual",
      notes: "Merino wool",
    },
    "2026-12-27T18:30:00Z",
  );

  assert.equal(confirmed.category, "sweater_hoodie");
  assert.equal(confirmed.season, "winter");
  assert.equal(confirmed.color_primary, "navy");
  assert.equal(confirmed.style, "smart_casual");
  assert.equal(confirmed.notes, "Merino wool");
  assert.equal(confirmed.status, "active");
  assert.equal(confirmed.review_state, "ok");
  assert.equal(confirmed.review_reason, null);
  assert.equal(confirmed.updated_at, "2026-12-27T18:30:00Z");

  // All v2 Cost-Per-Wear & Rotation fields must be strictly preserved.
  assert.equal(confirmed.purchase_price_eur, 89.5);
  assert.equal(confirmed.purchase_date, "2026-04-01");
  assert.equal(confirmed.wear_count, 12);
  assert.equal(confirmed.last_worn_at, "2026-12-20T18:00:00Z");
  assert.equal(confirmed.ai_confidence, 0.51);

  // Original record must not be mutated.
  assert.equal(original.review_state, "needs_review");
  assert.equal(original.category, "other");
});

test("applyConfirmReview fails closed on invalid schema overrides", () => {
  const original = makeGarment();

  assert.throws(
    () => applyConfirmReview(original, { category: "invalid_cat" }, "2026-12-27T18:30:00Z"),
    SchemaValidationError,
  );
  assert.throws(
    () => applyConfirmReview(original, { color_primary: "   " }, "2026-12-27T18:30:00Z"),
    SchemaValidationError,
  );
  assert.throws(
    () => applyConfirmReview(original, { unexpected_key: 123 }, "2026-12-27T18:30:00Z"),
    SchemaValidationError,
  );
});

test("applyDeclutterReview marks status=declutter, review_state=ok, clears review_reason, and preserves v2 fields", () => {
  const original = makeGarment({
    status: "active",
    review_state: "needs_review",
    review_reason: "schema_validation_error",
    purchase_price_eur: 25.0,
    purchase_date: "2025-05-12",
    wear_count: 3,
    last_worn_at: "2026-06-01T10:00:00Z",
  });

  const decluttered = applyDeclutterReview(original, "2026-12-27T18:45:00Z");

  assert.equal(decluttered.status, "declutter");
  assert.equal(decluttered.review_state, "ok");
  assert.equal(decluttered.review_reason, null);
  assert.equal(decluttered.updated_at, "2026-12-27T18:45:00Z");
  assert.equal(decluttered.purchase_price_eur, 25.0);
  assert.equal(decluttered.purchase_date, "2025-05-12");
  assert.equal(decluttered.wear_count, 3);
  assert.equal(decluttered.last_worn_at, "2026-06-01T10:00:00Z");
  assert.equal(original.status, "active");
});

test("skipCurrentInQueue moves currentId to the end without mutating the input array", () => {
  const initial = ["grm_1", "grm_2", "grm_3"];
  const afterSkip = skipCurrentInQueue(initial, "grm_1");

  assert.deepEqual(afterSkip, ["grm_2", "grm_3", "grm_1"]);
  assert.deepEqual(initial, ["grm_1", "grm_2", "grm_3"]);

  // Single-item queue and missing ID return unchanged shallow copies.
  assert.deepEqual(skipCurrentInQueue(["grm_only"], "grm_only"), ["grm_only"]);
  assert.deepEqual(skipCurrentInQueue(["grm_1", "grm_2"], "grm_missing"), ["grm_1", "grm_2"]);
});

test("translateReviewReason maps canonical and CLI-prefixed reasons to Bulgarian labels", () => {
  assert.equal(translateReviewReason("low_confidence"), "Ниска увереност");
  assert.equal(translateReviewReason("invalid_json"), "Невалиден AI отговор");
  assert.equal(translateReviewReason("schema_validation_error"), "Невалидна схема");
  assert.equal(translateReviewReason("schema_validation_error:category"), "Невалидна схема");
  assert.equal(translateReviewReason("provider_timeout"), "Таймаут");
  assert.equal(translateReviewReason("vision_timeout"), "Таймаут");
  assert.equal(translateReviewReason("provider_http_error"), "Мрежова грешка");
  assert.equal(translateReviewReason("vision_http_error_503"), "Мрежова грешка");
  assert.equal(translateReviewReason(null), "Изисква проверка");
});
