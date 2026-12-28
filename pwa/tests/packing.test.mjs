import assert from "node:assert/strict";
import test from "node:test";

import { generateCarryOnCapsule } from "../js/packing.js";
import { SchemaValidationError } from "../js/schema.js";

function makeGarment(id, category, season, color_primary, style = "casual", status = "active") {
  return {
    id,
    file_sha256: id.padEnd(64, "0").slice(0, 64),
    image_rel_path: `media/${id}.webp`,
    category,
    season,
    color_primary,
    style,
    status,
    review_state: "ok",
    review_reason: null,
    ai_confidence: null,
    notes: "",
    purchase_price_eur: 40,
    purchase_date: "2026-01-01",
    wear_count: 3,
    last_worn_at: "2026-05-01T10:00:00Z",
    created_at: "2026-01-01T10:00:00Z",
    updated_at: "2026-05-01T10:00:00Z",
  };
}

function buildFullTestWardrobe() {
  return [
    // Bottoms
    makeGarment("jp1", "jeans_pants", "all_season", "navy", "smart_casual"),
    makeGarment("jp2", "jeans_pants", "all_season", "beige", "casual"),
    makeGarment("jp3", "jeans_pants", "winter", "grey", "smart_casual"),
    makeGarment("sh1", "shorts", "summer", "beige", "casual"),
    makeGarment("sh2", "shorts", "summer", "navy", "sport"),
    makeGarment("sh3", "shorts", "summer", "grey", "casual"),
    // Tops: tshirts
    makeGarment("ts1", "tshirt", "all_season", "white", "casual"),
    makeGarment("ts2", "tshirt", "all_season", "grey", "casual"),
    makeGarment("ts3", "tshirt", "summer", "olive", "casual"),
    makeGarment("ts4", "tshirt", "all_season", "navy", "casual"),
    makeGarment("ts5", "tshirt", "all_season", "beige", "casual"),
    // Tops: shirt_polo
    makeGarment("sp1", "shirt_polo", "all_season", "white", "smart_casual"),
    makeGarment("sp2", "shirt_polo", "all_season", "blue", "smart_casual"),
    makeGarment("sp3", "shirt_polo", "all_season", "burgundy", "smart_casual"),
    // Tops: activewear
    makeGarment("aw1", "activewear", "all_season", "grey", "sport"),
    makeGarment("aw2", "activewear", "summer", "navy", "sport"),
    makeGarment("aw3", "activewear", "all_season", "black", "sport"),
    // Mid layers
    makeGarment("sw1", "sweater_hoodie", "winter", "grey", "casual"),
    makeGarment("sw2", "sweater_hoodie", "winter", "navy", "smart_casual"),
    makeGarment("sw3", "sweater_hoodie", "transitional", "beige", "casual"),
    makeGarment("sw4", "sweater_hoodie", "transitional", "olive", "casual"),
    // Outerwear
    makeGarment("ow1", "outerwear", "winter", "navy", "smart_casual"),
    makeGarment("ow2", "outerwear", "transitional", "olive", "casual"),
    // Shoes
    makeGarment("shoe1", "shoes", "summer", "white", "casual"),
    makeGarment("shoe2", "shoes", "transitional", "brown", "smart_casual"),
    makeGarment("shoe3", "shoes", "winter", "black", "casual"),
    makeGarment("shoe4", "shoes", "all_season", "grey", "sport"),
  ];
}

function countByCategory(items, category) {
  return items.filter((entry) => entry.garment.category === category).length;
}

function assertNoDuplicateIds(capsule) {
  const ids = capsule.items.map((entry) => entry.garment.id);
  assert.equal(new Set(ids).size, ids.length, "Capsule must contain 0 duplicate garment IDs");
  assert.equal(capsule.total_items, capsule.items.length);
}

test("Carry-on capsule for 3, 5, and 7 days across cold/mild/warm and city/business/active", () => {
  const wardrobe = buildFullTestWardrobe();

  // 1) 3-day warm city trip: 1 shorts + 1 jeans_pants, 3 tops (2 tshirt + 1 shirt_polo), 0 mid, 0 outerwear, 1 shoe
  const warmCity3 = generateCarryOnCapsule(
    { days: 3, climate: "warm", trip_type: "city" },
    wardrobe,
  );
  assertNoDuplicateIds(warmCity3);
  assert.equal(countByCategory(warmCity3.items, "shorts"), 1);
  assert.equal(countByCategory(warmCity3.items, "jeans_pants"), 1);
  assert.equal(countByCategory(warmCity3.items, "tshirt"), 2);
  assert.equal(countByCategory(warmCity3.items, "shirt_polo"), 1);
  assert.equal(countByCategory(warmCity3.items, "sweater_hoodie"), 0);
  assert.equal(countByCategory(warmCity3.items, "outerwear"), 0);
  assert.equal(countByCategory(warmCity3.items, "shoes"), 1);
  assert.equal(warmCity3.missing_slots.length, 0);
  assert.ok(warmCity3.cohesion_score_pct >= 75);

  // 2) 5-day mild business trip: 2 jeans_pants, 5 tops (3 shirt_polo + 2 tshirt), 2 mid, 1 outerwear (transit), 2 shoes (1 transit)
  const mildBiz5 = generateCarryOnCapsule(
    { days: 5, climate: "mild", trip_type: "business" },
    wardrobe,
  );
  assertNoDuplicateIds(mildBiz5);
  assert.equal(countByCategory(mildBiz5.items, "jeans_pants"), 2);
  assert.equal(countByCategory(mildBiz5.items, "shorts"), 0);
  assert.equal(countByCategory(mildBiz5.items, "shirt_polo"), 3);
  assert.equal(countByCategory(mildBiz5.items, "tshirt"), 2);
  assert.equal(countByCategory(mildBiz5.items, "sweater_hoodie"), 2);
  assert.equal(countByCategory(mildBiz5.items, "outerwear"), 1);
  assert.equal(countByCategory(mildBiz5.items, "shoes"), 2);
  assert.equal(
    mildBiz5.items.filter((e) => e.garment.category === "shoes" && e.transit_wear).length,
    1,
  );
  assert.equal(
    mildBiz5.items.filter((e) => e.garment.category === "outerwear" && e.transit_wear).length,
    1,
  );
  assert.equal(mildBiz5.missing_slots.length, 0);

  // 3) 7-day cold active trip: 3 jeans_pants, 6 tops (3 activewear + 3 tshirt), 3 mid, 1 outerwear, 2 shoes
  const coldActive7 = generateCarryOnCapsule(
    { days: 7, climate: "cold", trip_type: "active" },
    wardrobe,
  );
  assertNoDuplicateIds(coldActive7);
  assert.equal(countByCategory(coldActive7.items, "jeans_pants"), 3);
  assert.equal(countByCategory(coldActive7.items, "activewear"), 3);
  assert.equal(countByCategory(coldActive7.items, "tshirt"), 3);
  assert.equal(countByCategory(coldActive7.items, "sweater_hoodie"), 3);
  assert.equal(countByCategory(coldActive7.items, "outerwear"), 1);
  assert.equal(countByCategory(coldActive7.items, "shoes"), 2);
  assert.equal(coldActive7.missing_slots.length, 0);

  // 4) 5-day warm business trip with rain layer: 0 shorts, 2 jeans_pants, 1 transitional mid, 1 transitional outerwear
  const warmBiz5Rain = generateCarryOnCapsule(
    { days: 5, climate: "warm", trip_type: "business", include_rain_layer: true },
    wardrobe,
  );
  assertNoDuplicateIds(warmBiz5Rain);
  assert.equal(countByCategory(warmBiz5Rain.items, "shorts"), 0);
  assert.equal(countByCategory(warmBiz5Rain.items, "jeans_pants"), 2);
  assert.equal(countByCategory(warmBiz5Rain.items, "sweater_hoodie"), 1);
  assert.equal(
    warmBiz5Rain.items.find((e) => e.garment.category === "sweater_hoodie").garment.season,
    "transitional",
  );
  assert.equal(countByCategory(warmBiz5Rain.items, "outerwear"), 1);
  assert.equal(
    warmBiz5Rain.items.find((e) => e.garment.category === "outerwear").garment.season,
    "transitional",
  );
});

test("Reports missing_slots and excluded_unavailable (repair/declutter) without packing unavailable items", () => {
  const sparseWardrobe = [
    makeGarment("jp1", "jeans_pants", "all_season", "navy", "casual", "active"),
    makeGarment("ts1", "tshirt", "all_season", "white", "casual", "active"),
    makeGarment("ow_repair", "outerwear", "winter", "black", "casual", "repair"),
    makeGarment("shoe_declutter", "shoes", "winter", "brown", "casual", "declutter"),
    makeGarment("sw_archive", "sweater_hoodie", "winter", "grey", "casual", "archive"),
  ];

  const capsule = generateCarryOnCapsule(
    { days: 3, climate: "cold", trip_type: "city" },
    sparseWardrobe,
  );

  assertNoDuplicateIds(capsule);
  // Only jp1 and ts1 are active
  assert.equal(capsule.total_items, 2);
  assert.ok(capsule.items.every((entry) => entry.garment.status === "active"));

  // Missing slots should include outerwear, shoes, sweater_hoodie, and shirt_polo/tshirt deficits
  assert.ok(capsule.missing_slots.length >= 4);
  const missingLabels = capsule.missing_slots.map((s) => s.slot_label);
  assert.ok(missingLabels.some((lbl) => lbl.includes("Връхна")));
  assert.ok(missingLabels.some((lbl) => lbl.includes("Обувки")));

  // Excluded unavailable should report repair & declutter items, NOT archive
  const excludedIds = capsule.excluded_unavailable.map((e) => e.garment.id).sort();
  assert.deepEqual(excludedIds, ["ow_repair", "shoe_declutter"]);
});

test("Color-cohesive selection prefers harmonious tops over clashing colors", () => {
  const wardrobe = [
    // Only red bottoms available
    makeGarment("bot_red", "jeans_pants", "all_season", "red", "casual"),
    // Two tops: white (88 with red) vs green (35 clash with red)
    makeGarment("top_green", "tshirt", "all_season", "green", "casual"),
    makeGarment("top_white", "tshirt", "all_season", "white", "casual"),
    makeGarment("shoe_white", "shoes", "all_season", "white", "casual"),
  ];

  const capsule = generateCarryOnCapsule(
    { days: 1, climate: "mild", trip_type: "city" },
    wardrobe,
  );

  const pickedTop = capsule.items.find((e) => e.garment.category === "tshirt");
  assert.ok(pickedTop);
  assert.equal(pickedTop.garment.id, "top_white");
  assert.ok(capsule.cohesion_score_pct >= 85);
});

test("Fail-closed validation rejects out-of-range days and invalid climate/trip_type", () => {
  assert.throws(
    () => generateCarryOnCapsule({ days: 0, climate: "mild", trip_type: "city" }, []),
    SchemaValidationError,
  );
  assert.throws(
    () => generateCarryOnCapsule({ days: 15, climate: "mild", trip_type: "city" }, []),
    SchemaValidationError,
  );
  assert.throws(
    () => generateCarryOnCapsule({ days: 3.5, climate: "mild", trip_type: "city" }, []),
    SchemaValidationError,
  );
  assert.throws(
    () => generateCarryOnCapsule({ days: 3, climate: "tropical", trip_type: "city" }, []),
    SchemaValidationError,
  );
  assert.throws(
    () => generateCarryOnCapsule({ days: 3, climate: "mild", trip_type: "beach" }, []),
    SchemaValidationError,
  );
  assert.throws(
    () =>
      generateCarryOnCapsule(
        { days: 3, climate: "warm", trip_type: "city", include_rain_layer: "yes" },
        [],
      ),
    SchemaValidationError,
  );
});


test("Laundry integration excludes dirty active garments and populates excluded_laundry", () => {
  const wardrobe = [
    makeGarment("jp_dirty", "jeans_pants", "all_season", "navy", "casual"),
    makeGarment("jp_clean", "jeans_pants", "all_season", "beige", "casual"),
    makeGarment("ts_dirty", "tshirt", "all_season", "white", "casual"),
    makeGarment("ts_clean", "tshirt", "all_season", "grey", "casual"),
    makeGarment("sh_clean", "shoes", "transitional", "brown", "casual"),
    makeGarment("ow_clean", "outerwear", "transitional", "olive", "casual"),
  ];

  const laundryState = {
    items: {
      jp_dirty: {
        wears_since_wash: 4,
        in_laundry: true,
        marked_at: "2026-05-02T10:00:00Z",
      },
      ts_dirty: {
        wears_since_wash: 1,
        in_laundry: true,
        marked_at: "2026-05-02T10:00:00Z",
      },
    },
  };

  // Default (include_laundry = false): excludes dirty items and warns in excluded_laundry
  const excludedCapsule = generateCarryOnCapsule(
    { days: 2, climate: "mild", trip_type: "city" },
    wardrobe,
    laundryState,
  );
  assertNoDuplicateIds(excludedCapsule);
  const packedIds = excludedCapsule.items.map((e) => e.garment.id);
  assert.ok(!packedIds.includes("jp_dirty"));
  assert.ok(!packedIds.includes("ts_dirty"));
  assert.ok(packedIds.includes("jp_clean"));
  assert.ok(packedIds.includes("ts_clean"));
  const excludedLaundryIds = excludedCapsule.excluded_laundry.map((e) => e.garment.id).sort();
  assert.deepEqual(excludedLaundryIds, ["jp_dirty", "ts_dirty"]);

  // Opt-in (include_laundry = true): allows dirty items back in and leaves excluded_laundry empty
  const includedCapsule = generateCarryOnCapsule(
    { days: 2, climate: "mild", trip_type: "city", include_laundry: true },
    wardrobe,
    laundryState,
  );
  assertNoDuplicateIds(includedCapsule);
  assert.deepEqual(includedCapsule.excluded_laundry, []);
});

test("Warm climate with include_rain_layer: true and days >= 5 accepts all_season outerwear and mid-layer", () => {
  const wardrobe = [
    makeGarment("sh_sum", "shorts", "summer", "beige", "casual"),
    makeGarment("sh_sum2", "shorts", "summer", "navy", "casual"),
    makeGarment("jp_all", "jeans_pants", "all_season", "navy", "casual"),
    makeGarment("ts_1", "tshirt", "summer", "white", "casual"),
    makeGarment("ts_2", "tshirt", "all_season", "grey", "casual"),
    makeGarment("ts_3", "tshirt", "all_season", "navy", "casual"),
    makeGarment("ts_4", "tshirt", "summer", "olive", "casual"),
    makeGarment("sp_1", "shirt_polo", "all_season", "white", "casual"),
    makeGarment("sp_2", "shirt_polo", "all_season", "blue", "casual"),
    makeGarment("sw_all", "sweater_hoodie", "all_season", "grey", "casual"),
    makeGarment("ow_all", "outerwear", "all_season", "navy", "casual"),
    makeGarment("shoe_1", "shoes", "summer", "white", "casual"),
    makeGarment("shoe_2", "shoes", "all_season", "grey", "casual"),
  ];

  const capsule = generateCarryOnCapsule(
    { days: 5, climate: "warm", trip_type: "city", include_rain_layer: true },
    wardrobe,
  );
  assertNoDuplicateIds(capsule);
  const pickedMid = capsule.items.find((e) => e.garment.category === "sweater_hoodie");
  const pickedOuter = capsule.items.find((e) => e.garment.category === "outerwear");
  assert.ok(pickedMid, "Expected all_season sweater_hoodie to be selected");
  assert.equal(pickedMid.garment.id, "sw_all");
  assert.ok(pickedOuter, "Expected all_season outerwear to be selected");
  assert.equal(pickedOuter.garment.id, "ow_all");
  assert.equal(capsule.missing_slots.length, 0);
});
