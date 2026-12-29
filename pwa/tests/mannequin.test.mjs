import assert from "node:assert/strict";
import test from "node:test";

import {
  STORE_CANDIDATE_ID,
  ZONE_Z_INDEX,
  buildMannequinLayout,
  buildTryOnOutfitsForCandidate,
  findSwapCandidatesForSlot,
  normalizeStudioTheme,
  pickNextSwapCandidate,
  scoreManualOutfit,
  slotsFromGarments,
  swapGarmentInSlots,
} from "../js/mannequin.js";

const NOW_ISO = "2026-12-29T12:00:00Z";

function makeGarment(overrides) {
  return {
    id: overrides.id,
    file_sha256: overrides.id.padEnd(64, "0"),
    image_rel_path: `media_webp/${overrides.id}.webp`,
    category: overrides.category || "tshirt",
    season: overrides.season || "all_season",
    color_primary: overrides.color_primary || "black",
    style: overrides.style || "casual",
    status: overrides.status || "active",
    review_state: "ok",
    review_reason: null,
    ai_confidence: 0.9,
    notes: "",
    purchase_price_eur: null,
    purchase_date: null,
    wear_count: overrides.wear_count ?? 0,
    last_worn_at: overrides.last_worn_at ?? null,
    created_at: "2026-10-01T10:00:00Z",
    updated_at: "2026-10-01T10:00:00Z",
  };
}

function buildSampleWardrobe() {
  return [
    makeGarment({ id: "top_white", category: "tshirt", season: "all_season", color_primary: "white", style: "casual" }),
    makeGarment({ id: "top_navy", category: "shirt_polo", season: "all_season", color_primary: "navy", style: "smart_casual" }),
    makeGarment({ id: "top_red", category: "tshirt", season: "summer", color_primary: "red", style: "casual", wear_count: 3, last_worn_at: "2026-12-27T10:00:00Z" }),
    makeGarment({ id: "top_dirty", category: "tshirt", season: "all_season", color_primary: "grey", style: "casual" }),
    makeGarment({ id: "top_declutter", category: "tshirt", season: "all_season", color_primary: "beige", style: "casual", status: "declutter" }),
    makeGarment({ id: "mid_grey", category: "sweater_hoodie", season: "transitional", color_primary: "grey", style: "casual" }),
    makeGarment({ id: "outer_olive", category: "outerwear", season: "transitional", color_primary: "olive", style: "casual" }),
    makeGarment({ id: "outer_black", category: "outerwear", season: "winter", color_primary: "black", style: "smart_casual" }),
    makeGarment({ id: "bottom_denim", category: "jeans_pants", season: "all_season", color_primary: "denim", style: "casual" }),
    makeGarment({ id: "bottom_beige", category: "jeans_pants", season: "all_season", color_primary: "beige", style: "smart_casual" }),
    makeGarment({ id: "bottom_green", category: "jeans_pants", season: "all_season", color_primary: "green", style: "casual" }),
    makeGarment({ id: "shoes_white", category: "shoes", season: "transitional", color_primary: "white", style: "casual" }),
    makeGarment({ id: "shoes_brown", category: "shoes", season: "winter", color_primary: "brown", style: "smart_casual" }),
  ];
}

test("normalizeStudioTheme defaults to light and accepts dark", () => {
  assert.equal(normalizeStudioTheme(undefined), "light");
  assert.equal(normalizeStudioTheme("unknown"), "light");
  assert.equal(normalizeStudioTheme("light"), "light");
  assert.equal(normalizeStudioTheme("dark"), "dark");
});

test("buildMannequinLayout places zones anatomically with strict z-index and showOuterwear toggle", () => {
  const wardrobe = buildSampleWardrobe();
  const byId = new Map(wardrobe.map((g) => [g.id, g]));
  const slots = [
    { slot_key: "outerwear", slot_label: "Връхна дреха", garment: byId.get("outer_olive") },
    { slot_key: "shoes", slot_label: "Обувки", garment: byId.get("shoes_white") },
    { slot_key: "base_top", slot_label: "Основно горнище", garment: byId.get("top_white") },
    { slot_key: "mid_layer", slot_label: "Среден слой", garment: byId.get("mid_grey") },
    { slot_key: "bottom", slot_label: "Долнище", garment: byId.get("bottom_denim") },
  ];

  const withOuter = buildMannequinLayout(slots, { showOuterwear: true });
  assert.equal(withOuter.hasOuterwear, true);
  assert.equal(withOuter.showOuterwear, true);
  assert.equal(withOuter.zones.torso_base.garment.id, "top_white");
  assert.equal(withOuter.zones.torso_base.position, "torso_underlayer");
  assert.equal(withOuter.zones.torso_mid.garment.id, "mid_grey");
  assert.equal(withOuter.zones.torso_outer.garment.id, "outer_olive");
  assert.equal(withOuter.zones.torso_outer.visible, true);
  assert.equal(withOuter.zones.legs.garment.id, "bottom_denim");
  assert.equal(withOuter.zones.feet.garment.id, "shoes_white");

  // Strict ascending z-index ordering
  const zList = withOuter.activeItems.map((i) => i.z_index);
  assert.deepEqual(zList, [
    ZONE_Z_INDEX.legs,
    ZONE_Z_INDEX.feet,
    ZONE_Z_INDEX.torso_base,
    ZONE_Z_INDEX.torso_mid,
    ZONE_Z_INDEX.torso_outer,
  ]);

  const withoutOuter = buildMannequinLayout(slots, { showOuterwear: false });
  assert.equal(withoutOuter.hasOuterwear, true);
  assert.equal(withoutOuter.showOuterwear, false);
  assert.equal(withoutOuter.zones.torso_outer.visible, false);
  assert.equal(withoutOuter.activeItems.some((i) => i.zone_key === "torso_outer"), false);
  assert.equal(withoutOuter.activeItems.length, 4);
});

test("findSwapCandidatesForSlot excludes laundry, inactive, and occupied items and sorts by harmony", () => {
  const wardrobe = buildSampleWardrobe();
  const byId = new Map(wardrobe.map((g) => [g.id, g]));
  const laundryState = {
    items: {
      top_dirty: { wears_since_wash: 1, in_laundry: true, marked_at: NOW_ISO },
    },
  };
  const currentSlots = [
    { slot_key: "base_top", slot_label: "Основно горнище", garment: byId.get("top_white") },
    { slot_key: "bottom", slot_label: "Долнище", garment: byId.get("bottom_green") },
    { slot_key: "shoes", slot_label: "Обувки", garment: byId.get("shoes_white") },
  ];

  const cleanCandidates = findSwapCandidatesForSlot(
    currentSlots,
    "base_top",
    wardrobe,
    laundryState,
    { includeLaundry: false, nowIso: NOW_ISO },
  );
  const cleanIds = cleanCandidates.map((g) => g.id);
  assert.equal(cleanIds.includes("top_white"), false, "Current slot garment excluded");
  assert.equal(cleanIds.includes("top_dirty"), false, "Laundry garment excluded");
  assert.equal(cleanIds.includes("top_declutter"), false, "Declutter garment excluded");
  assert.equal(cleanIds[0], "top_navy", "Neutral navy pairs best with green + white");
  assert.equal(cleanIds[cleanIds.length - 1], "top_red", "Red clashes with green and is recent");

  const withLaundry = findSwapCandidatesForSlot(
    currentSlots,
    "base_top",
    wardrobe,
    laundryState,
    { includeLaundry: true, nowIso: NOW_ISO },
  );
  assert.equal(withLaundry.some((g) => g.id === "top_dirty"), true);

  // Cycling visits all alternatives without immediate ping-pong
  const next1 = pickNextSwapCandidate(currentSlots, "base_top", wardrobe, laundryState, {
    nowIso: NOW_ISO,
  });
  assert.ok(next1 && next1.id !== "top_white");
  const swappedSlots = swapGarmentInSlots(currentSlots, "base_top", next1, NOW_ISO).slots;
  const next2 = pickNextSwapCandidate(swappedSlots, "base_top", wardrobe, laundryState, {
    nowIso: NOW_ISO,
  });
  assert.ok(next2 && next2.id !== next1.id);
});

test("swapGarmentInSlots recalculates signature and finite harmony/score without mutating input", () => {
  const wardrobe = buildSampleWardrobe();
  const byId = new Map(wardrobe.map((g) => [g.id, g]));
  const originalSlots = [
    { slot_key: "base_top", slot_label: "Основно горнище", garment: byId.get("top_white") },
    { slot_key: "bottom", slot_label: "Долнище", garment: byId.get("bottom_denim") },
    { slot_key: "shoes", slot_label: "Обувки", garment: byId.get("shoes_white") },
  ];
  const snapshotIds = originalSlots.map((s) => s.garment.id);

  const result = swapGarmentInSlots(originalSlots, "base_top", byId.get("top_red"), NOW_ISO);
  assert.deepEqual(originalSlots.map((s) => s.garment.id), snapshotIds, "Original slots unchanged");
  assert.equal(result.slots.find((s) => s.slot_key === "base_top").garment.id, "top_red");
  assert.equal(result.signature, "bottom_denim|shoes_white|top_red");
  assert.ok(Number.isInteger(result.harmony_pct) && result.harmony_pct >= 0 && result.harmony_pct <= 100);
  assert.ok(Number.isInteger(result.score_pct) && result.score_pct >= 0 && result.score_pct <= 100);
  assert.ok(Number.isFinite(result.harmony_pct) && Number.isFinite(result.score_pct));
});

test("scoreManualOutfit handles empty, incomplete, and complete combinations cleanly", () => {
  const wardrobe = buildSampleWardrobe();
  const byId = new Map(wardrobe.map((g) => [g.id, g]));

  const empty = scoreManualOutfit([], NOW_ISO);
  assert.equal(empty.isComplete, false);
  assert.equal(empty.harmony_pct, 0);
  assert.equal(empty.score_pct, 0);
  assert.equal(empty.signature, "");

  const partialTop = scoreManualOutfit(
    [{ slot_key: "base_top", slot_label: "Основно горнище", garment: byId.get("top_white") }],
    NOW_ISO,
  );
  assert.equal(partialTop.isComplete, false);
  assert.ok(Number.isInteger(partialTop.harmony_pct) && partialTop.harmony_pct > 0);
  assert.ok(Number.isInteger(partialTop.score_pct) && partialTop.score_pct > 0);

  const full = scoreManualOutfit(
    slotsFromGarments([byId.get("top_white"), byId.get("bottom_denim"), byId.get("shoes_white")]),
    NOW_ISO,
  );
  assert.equal(full.isComplete, true);
  assert.ok(full.harmony_pct >= 85);
  assert.ok(full.score_pct >= 70);
  assert.equal(full.signature, "bottom_denim|shoes_white|top_white");
});

test("buildTryOnOutfitsForCandidate places jacket, shoes, and tshirt on exact anatomical slots", () => {
  const wardrobe = buildSampleWardrobe();
  const laundryState = {
    items: {
      top_dirty: { wears_since_wash: 1, in_laundry: true, marked_at: NOW_ISO },
    },
  };

  // 1. Store jacket (outerwear -> torso_outer)
  const jacketTryOn = buildTryOnOutfitsForCandidate(
    {
      id: STORE_CANDIDATE_ID,
      category: "outerwear",
      season: "transitional",
      color_primary: "navy",
      style: "casual",
      isStoreCandidate: true,
    },
    wardrobe,
    laundryState,
    { nowIso: NOW_ISO },
  );
  assert.ok(jacketTryOn.variants.length >= 1 && jacketTryOn.variants.length <= 3);
  for (const v of jacketTryOn.variants) {
    const layout = buildMannequinLayout(v.slots, { showOuterwear: true });
    assert.equal(layout.zones.torso_outer.garment.id, STORE_CANDIDATE_ID);
    assert.equal(v.slots.some((s) => s.garment.id === "top_dirty"), false);
  }

  // 2. Store shoes (shoes -> feet)
  const shoesTryOn = buildTryOnOutfitsForCandidate(
    {
      id: STORE_CANDIDATE_ID,
      category: "shoes",
      season: "transitional",
      color_primary: "black",
      style: "smart_casual",
      isStoreCandidate: true,
    },
    wardrobe,
    laundryState,
    { nowIso: NOW_ISO },
  );
  assert.ok(shoesTryOn.variants.length >= 1 && shoesTryOn.variants.length <= 3);
  for (const v of shoesTryOn.variants) {
    const layout = buildMannequinLayout(v.slots, { showOuterwear: true });
    assert.equal(layout.zones.feet.garment.id, STORE_CANDIDATE_ID);
    assert.equal(v.slots.some((s) => s.garment.id === "top_dirty"), false);
  }

  // 3. Store t-shirt (tshirt -> torso_base)
  const tshirtTryOn = buildTryOnOutfitsForCandidate(
    {
      id: STORE_CANDIDATE_ID,
      category: "tshirt",
      season: "summer",
      color_primary: "beige",
      style: "casual",
      isStoreCandidate: true,
    },
    wardrobe,
    laundryState,
    { nowIso: NOW_ISO },
  );
  assert.ok(tshirtTryOn.variants.length >= 1 && tshirtTryOn.variants.length <= 3);
  for (const v of tshirtTryOn.variants) {
    const layout = buildMannequinLayout(v.slots, { showOuterwear: true });
    assert.equal(layout.zones.torso_base.garment.id, STORE_CANDIDATE_ID);
    assert.equal(v.slots.some((s) => s.garment.id === "top_dirty"), false);
  }
});
