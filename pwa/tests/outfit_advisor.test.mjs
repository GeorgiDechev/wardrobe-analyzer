import assert from "node:assert/strict";
import test from "node:test";

import {
  buildOutfitSignature,
  createSavedOutfit,
  evaluateSavedOutfitAvailability,
  recommendOutfits,
} from "../js/outfit_advisor.js";
import { SchemaValidationError } from "../js/schema.js";

function makeGarment(
  id,
  category,
  season,
  color_primary,
  style = "casual",
  {
    status = "active",
    wear_count = 2,
    last_worn_at = "2026-05-01T10:00:00Z",
  } = {},
) {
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
    purchase_price_eur: 45,
    purchase_date: "2026-01-01",
    wear_count,
    last_worn_at,
    created_at: "2026-01-01T10:00:00Z",
    updated_at: "2026-05-01T10:00:00Z",
  };
}

function buildAdvisorWardrobe() {
  return [
    // Bottoms
    makeGarment("jp_navy", "jeans_pants", "all_season", "navy", "smart_casual"),
    makeGarment("jp_beige", "jeans_pants", "all_season", "beige", "casual"),
    makeGarment("jp_grey", "jeans_pants", "winter", "grey", "smart_casual"),
    makeGarment("sh_beige", "shorts", "summer", "beige", "casual"),
    makeGarment("sh_black", "shorts", "summer", "black", "sport"),
    makeGarment("sh_home", "shorts", "summer", "grey", "home"),
    // Base tops
    makeGarment("sp_white", "shirt_polo", "all_season", "white", "smart_casual"),
    makeGarment("sp_blue", "shirt_polo", "all_season", "blue", "smart_casual"),
    makeGarment("ts_white", "tshirt", "all_season", "white", "casual"),
    makeGarment("ts_olive", "tshirt", "summer", "olive", "casual"),
    makeGarment("ts_grey", "tshirt", "all_season", "grey", "home"),
    makeGarment("aw_top1", "activewear", "all_season", "black", "sport"),
    makeGarment("aw_top2", "activewear", "summer", "blue", "sport"),
    // Mid layers
    makeGarment("sw_winter", "sweater_hoodie", "winter", "grey", "smart_casual"),
    makeGarment("sw_trans", "sweater_hoodie", "transitional", "navy", "casual"),
    // Outerwear
    makeGarment("ow_winter", "outerwear", "winter", "navy", "smart_casual"),
    makeGarment("ow_trans", "outerwear", "transitional", "olive", "casual"),
    // Shoes
    makeGarment("shoe_winter", "shoes", "winter", "brown", "smart_casual"),
    makeGarment("shoe_trans", "shoes", "transitional", "brown", "smart_casual"),
    makeGarment("shoe_summer", "shoes", "summer", "white", "casual"),
    makeGarment("shoe_sport", "shoes", "all_season", "grey", "sport"),
  ];
}

const NOW_ISO = "2026-06-15T08:00:00Z";

test("Generates valid outfits across all 4 occasions, 3 temperatures, and rain_wind", () => {
  const wardrobe = buildAdvisorWardrobe();

  for (const occasion of ["office", "casual", "sport", "home"]) {
    for (const temp of ["cold", "mild", "warm"]) {
      const res = recommendOutfits(
        { temp, occasion, rain_wind: false, now_iso: NOW_ISO },
        wardrobe,
      );
      assert.ok(
        res.variants.length >= 1,
        `Expected >= 1 variant for occasion=${occasion}, temp=${temp}`,
      );
      for (const variant of res.variants) {
        assert.ok(Number.isInteger(variant.score_pct) && variant.score_pct >= 0 && variant.score_pct <= 100);
        assert.ok(Number.isInteger(variant.harmony_pct) && variant.harmony_pct >= 0 && variant.harmony_pct <= 100);
        assert.ok(variant.reasons.length >= 2);
        const slotKeys = variant.slots.map((s) => s.slot_key);
        const garmentIds = variant.slots.map((s) => s.garment.id);
        assert.equal(new Set(garmentIds).size, garmentIds.length, "No duplicate garment IDs");
        assert.equal(variant.signature, buildOutfitSignature(garmentIds));

        if (occasion === "home") {
          assert.ok(!slotKeys.includes("shoes"), "Home outfit must skip shoes");
          assert.ok(!slotKeys.includes("outerwear"), "Home outfit must skip outerwear");
        } else {
          assert.ok(slotKeys.includes("shoes"), `${occasion} outfit must include shoes`);
        }

        if (occasion === "office") {
          const bottom = variant.slots.find((s) => s.slot_key === "bottom");
          assert.equal(bottom.garment.category, "jeans_pants", "Office must not pick shorts");
        }

        if (temp === "cold") {
          assert.ok(slotKeys.includes("mid_layer"), "Cold weather must include mid_layer");
          if (occasion !== "home") {
            assert.ok(slotKeys.includes("outerwear"), "Cold non-home must include outerwear");
          }
        }
        if (temp === "warm") {
          assert.ok(!slotKeys.includes("mid_layer"), "Warm weather must skip mid_layer");
          assert.ok(!slotKeys.includes("outerwear"), "Warm weather without rain must skip outerwear");
        }
      }
    }
  }

  // Warm + rain_wind adds outerwear and avoids summer shoes in top pick
  const warmRain = recommendOutfits(
    { temp: "warm", occasion: "casual", rain_wind: true, now_iso: NOW_ISO },
    wardrobe,
  );
  assert.ok(warmRain.variants.length >= 1);
  const topPick = warmRain.variants[0];
  assert.ok(topPick.slots.some((s) => s.slot_key === "outerwear"));
  assert.ok(topPick.reasons.some((r) => r.includes("дъжд")));
  const shoesSlot = topPick.slots.find((s) => s.slot_key === "shoes");
  assert.notEqual(shoesSlot.garment.season, "summer");
});

test("Anchor-Piece guarantees selected garment appears in all recommended variants and warns if unavailable", () => {
  const wardrobe = buildAdvisorWardrobe();
  wardrobe.push(
    makeGarment("declutter_top", "tshirt", "all_season", "red", "casual", {
      status: "declutter",
    }),
  );

  // Anchor a specific shirt_polo
  const anchored = recommendOutfits(
    {
      temp: "mild",
      occasion: "casual",
      anchor_garment_id: "sp_blue",
      now_iso: NOW_ISO,
    },
    wardrobe,
  );
  assert.ok(anchored.variants.length >= 1);
  for (const variant of anchored.variants) {
    assert.ok(
      variant.slots.some((s) => s.garment.id === "sp_blue"),
      "Every variant must contain the anchor garment",
    );
  }

  // Missing anchor -> clear warning, no throw
  const missingAnchor = recommendOutfits(
    { temp: "mild", occasion: "casual", anchor_garment_id: "nonexistent", now_iso: NOW_ISO },
    wardrobe,
  );
  assert.equal(missingAnchor.variants.length, 0);
  assert.ok(missingAnchor.warnings.length >= 1);

  // Inactive anchor -> clear warning, no throw
  const inactiveAnchor = recommendOutfits(
    { temp: "mild", occasion: "casual", anchor_garment_id: "declutter_top", now_iso: NOW_ISO },
    wardrobe,
  );
  assert.equal(inactiveAnchor.variants.length, 0);
  assert.ok(inactiveAnchor.warnings.length >= 1);

  // In-laundry anchor -> clear warning when include_laundry=false
  const laundryState = {
    items: {
      sp_blue: { wears_since_wash: 1, in_laundry: true, marked_at: NOW_ISO },
    },
  };
  const dirtyAnchor = recommendOutfits(
    { temp: "mild", occasion: "casual", anchor_garment_id: "sp_blue", now_iso: NOW_ISO },
    wardrobe,
    laundryState,
  );
  assert.equal(dirtyAnchor.variants.length, 0);
  assert.equal(dirtyAnchor.laundry_blocked_count, 1);
  assert.ok(dirtyAnchor.warnings.some((w) => w.includes("коша")));
});

test("7-day anti-repetition protection scores garment worn yesterday lower than unworn 40-day-old garment", () => {
  const wardrobe = [
    makeGarment("bot_navy", "jeans_pants", "all_season", "navy", "casual", {
      wear_count: 5,
      last_worn_at: "2026-06-01T10:00:00Z", // 14 days ago (neutral)
    }),
    makeGarment("shoe_white", "shoes", "all_season", "white", "casual", {
      wear_count: 5,
      last_worn_at: "2026-06-01T10:00:00Z",
    }),
    // Identical white casual t-shirts except rotation date
    makeGarment("ts_yesterday", "tshirt", "all_season", "white", "casual", {
      wear_count: 10,
      last_worn_at: "2026-06-14T10:00:00Z", // 1 day ago (-20 rotation)
    }),
    makeGarment("ts_forgotten", "tshirt", "all_season", "white", "casual", {
      wear_count: 2,
      last_worn_at: "2026-05-06T10:00:00Z", // 40 days ago (+10 rotation)
    }),
  ];

  const res = recommendOutfits(
    { temp: "warm", occasion: "casual", max_variants: 2, now_iso: NOW_ISO },
    wardrobe,
  );
  assert.equal(res.variants.length, 2);

  const forgottenVariant = res.variants.find((v) =>
    v.slots.some((s) => s.garment.id === "ts_forgotten"),
  );
  const yesterdayVariant = res.variants.find((v) =>
    v.slots.some((s) => s.garment.id === "ts_yesterday"),
  );
  assert.ok(forgottenVariant && yesterdayVariant);
  assert.ok(
    forgottenVariant.score_pct > yesterdayVariant.score_pct,
    `Expected forgotten (${forgottenVariant.score_pct}) > yesterday (${yesterdayVariant.score_pct})`,
  );
  assert.equal(res.variants[0].signature, forgottenVariant.signature);
});

test("Excludes garments in laundry basket and reports accurate laundry_blocked_count", () => {
  const wardrobe = buildAdvisorWardrobe();
  const laundryState = {
    items: {
      ts_white: { wears_since_wash: 1, in_laundry: true, marked_at: NOW_ISO },
      sh_beige: { wears_since_wash: 4, in_laundry: true, marked_at: NOW_ISO },
    },
  };

  const cleanOnly = recommendOutfits(
    { temp: "warm", occasion: "casual", now_iso: NOW_ISO },
    wardrobe,
    laundryState,
  );
  assert.equal(cleanOnly.laundry_blocked_count, 2);
  for (const variant of cleanOnly.variants) {
    const ids = variant.slots.map((s) => s.garment.id);
    assert.ok(!ids.includes("ts_white"));
    assert.ok(!ids.includes("sh_beige"));
  }

  const withLaundry = recommendOutfits(
    { temp: "warm", occasion: "casual", include_laundry: true, now_iso: NOW_ISO },
    wardrobe,
    laundryState,
  );
  assert.equal(withLaundry.laundry_blocked_count, 0);
  assert.ok(withLaundry.total_candidates > cleanOnly.total_candidates);
});

test("Generate more via exclude_signatures returns non-repeating combinations with zero duplicate signatures", () => {
  const wardrobe = buildAdvisorWardrobe();
  const seenSignatures = new Set();

  const batch1 = recommendOutfits(
    { temp: "warm", occasion: "casual", max_variants: 3, now_iso: NOW_ISO },
    wardrobe,
  );
  assert.equal(batch1.variants.length, 3);
  assert.equal(batch1.has_more, true);
  for (const v of batch1.variants) {
    assert.ok(!seenSignatures.has(v.signature));
    seenSignatures.add(v.signature);
  }

  const batch2 = recommendOutfits(
    {
      temp: "warm",
      occasion: "casual",
      max_variants: 3,
      exclude_signatures: seenSignatures,
      now_iso: NOW_ISO,
    },
    wardrobe,
  );
  assert.ok(batch2.variants.length >= 1);
  for (const v of batch2.variants) {
    assert.ok(!seenSignatures.has(v.signature), `Duplicate signature returned: ${v.signature}`);
    seenSignatures.add(v.signature);
  }
});

test("Lookbook createSavedOutfit and evaluateSavedOutfitAvailability (clean / in_laundry / inactive)", () => {
  const wardrobe = [
    makeGarment("g1", "shirt_polo", "all_season", "white", "smart_casual", { status: "active" }),
    makeGarment("g2", "jeans_pants", "all_season", "navy", "smart_casual", { status: "active" }),
    makeGarment("g3", "shoes", "transitional", "brown", "smart_casual", { status: "declutter" }),
  ];

  const saved = createSavedOutfit({
    name: "Офис класика",
    occasion: "office",
    garmentIds: ["g1", "g2"],
    nowIso: NOW_ISO,
  });
  assert.equal(saved.signature, "g1|g2");
  assert.equal(saved.occasion, "office");

  // Clean
  const availClean = evaluateSavedOutfitAvailability(saved, wardrobe, { items: {} });
  assert.equal(availClean.is_ready, true);
  assert.equal(availClean.clean.length, 2);
  assert.equal(availClean.in_laundry.length, 0);
  assert.equal(availClean.inactive_or_missing.length, 0);

  // 1 in laundry
  const availDirty = evaluateSavedOutfitAvailability(saved, wardrobe, {
    items: { g1: { wears_since_wash: 1, in_laundry: true, marked_at: NOW_ISO } },
  });
  assert.equal(availDirty.is_ready, false);
  assert.equal(availDirty.clean.length, 1);
  assert.equal(availDirty.in_laundry.length, 1);
  assert.match(availDirty.status_label, /1 дреха е в коша/);

  // Inactive + deleted
  const savedBroken = createSavedOutfit({
    name: "Счупена визия",
    occasion: "office",
    garmentIds: ["g1", "g3", "deleted_id"],
    nowIso: NOW_ISO,
  });
  const availBroken = evaluateSavedOutfitAvailability(savedBroken, wardrobe, { items: {} });
  assert.equal(availBroken.is_ready, false);
  assert.equal(availBroken.clean.length, 1);
  assert.equal(availBroken.inactive_or_missing.length, 2);
});

test("Fail-closed validation rejects invalid temp, occasion, max_variants, and rain_wind", () => {
  assert.throws(
    () => recommendOutfits({ temp: "freezing", occasion: "casual" }, []),
    SchemaValidationError,
  );
  assert.throws(
    () => recommendOutfits({ temp: "mild", occasion: "wedding" }, []),
    SchemaValidationError,
  );
  assert.throws(
    () => recommendOutfits({ temp: "mild", occasion: "casual", max_variants: 0 }, []),
    SchemaValidationError,
  );
  assert.throws(
    () => recommendOutfits({ temp: "mild", occasion: "casual", max_variants: 6 }, []),
    SchemaValidationError,
  );
  assert.throws(
    () => recommendOutfits({ temp: "mild", occasion: "casual", rain_wind: "yes" }, []),
    SchemaValidationError,
  );
});
