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

test("2 activewear sport tops without pants or shorts NEVER form a pantless outfit", () => {
  const wardrobe = [
    makeGarment("aw_1", "activewear", "all_season", "black", "sport"),
    makeGarment("aw_2", "activewear", "summer", "blue", "sport"),
    makeGarment("shoe_1", "shoes", "all_season", "grey", "sport"),
  ];

  for (const temp of ["cold", "mild", "warm"]) {
    const res = recommendOutfits(
      { temp, occasion: "sport", now_iso: NOW_ISO },
      wardrobe,
    );
    assert.equal(res.variants.length, 0, `Expected 0 variants without real bottom (temp=${temp})`);
    assert.ok(
      res.warnings.some((w) => w.includes("Долнище")),
      "Expected missing bottom warning",
    );
  }
});

test("Warm + rain_wind prioritizes all_season outerwear ahead of winter coat", () => {
  const wardrobe = [
    makeGarment("ts_w", "tshirt", "summer", "white", "casual"),
    makeGarment("sh_b", "shorts", "summer", "beige", "casual"),
    makeGarment("ow_win", "outerwear", "winter", "black", "casual"),
    makeGarment("ow_all", "outerwear", "all_season", "olive", "casual"),
    makeGarment("shoe_t", "shoes", "transitional", "brown", "casual"),
  ];

  const res = recommendOutfits(
    { temp: "warm", occasion: "casual", rain_wind: true, max_variants: 2, now_iso: NOW_ISO },
    wardrobe,
  );
  assert.ok(res.variants.length >= 1);
  const topOuter = res.variants[0].slots.find((s) => s.slot_key === "outerwear");
  assert.ok(topOuter);
  assert.equal(topOuter.garment.id, "ow_all");
});

test("Seasonal fallback emits a clear Bulgarian warning when required slot uses off-season garment", () => {
  const wardrobe = [
    makeGarment("ts_win", "tshirt", "winter", "white", "casual"),
    makeGarment("sh_sum", "shorts", "summer", "beige", "casual"),
    makeGarment("ow_win", "outerwear", "winter", "navy", "casual"),
    makeGarment("shoe_sum", "shoes", "summer", "white", "casual"),
  ];

  // Cold requires winter/transitional/all_season shoes; only summer shoe exists -> fallback triggers
  const res = recommendOutfits(
    { temp: "cold", occasion: "casual", now_iso: NOW_ISO },
    wardrobe,
  );
  assert.ok(
    res.warnings.some((w) => w.includes("Сезонен компромис")),
    `Expected Bulgarian seasonal fallback warning, got: ${JSON.stringify(res.warnings)}`,
  );
});

test("7-day anti-repetition boundary uses daysSince < 7 (exact 7.0 days is NOT penalized)", () => {
  const nowIso = "2026-06-15T08:00:00Z";
  const wardrobe = [
    makeGarment("bot_navy", "jeans_pants", "all_season", "navy", "casual", {
      wear_count: 5,
      last_worn_at: "2026-06-01T08:00:00Z", // 14 days ago (neutral)
    }),
    makeGarment("shoe_white", "shoes", "all_season", "white", "casual", {
      wear_count: 5,
      last_worn_at: "2026-06-01T08:00:00Z",
    }),
    makeGarment("ts_exact_7d", "tshirt", "all_season", "white", "casual", {
      wear_count: 5,
      last_worn_at: "2026-06-08T08:00:00Z", // exactly 7.0 days ago -> NOT penalized
    }),
    makeGarment("ts_6d_23h", "tshirt", "all_season", "white", "casual", {
      wear_count: 5,
      last_worn_at: "2026-06-08T09:00:00Z", // 6d 23h ago -> floor = 6 < 7 -> penalized
    }),
  ];

  const res = recommendOutfits(
    { temp: "warm", occasion: "casual", max_variants: 2, now_iso: nowIso },
    wardrobe,
  );
  assert.equal(res.variants.length, 2);
  const v7 = res.variants.find((v) => v.slots.some((s) => s.garment.id === "ts_exact_7d"));
  const v6 = res.variants.find((v) => v.slots.some((s) => s.garment.id === "ts_6d_23h"));
  assert.ok(v7 && v6);
  assert.ok(
    v7.score_pct > v6.score_pct,
    `Expected exact 7.0d (${v7.score_pct}) > 6d23h (${v6.score_pct})`,
  );
});

test("Accent-colored shirts survive preRankSlotCandidates when competing with 12+ neutral t-shirts", () => {
  const wardrobe = [
    makeGarment("bot_navy", "jeans_pants", "all_season", "navy", "casual"),
    makeGarment("shoe_white", "shoes", "all_season", "white", "casual"),
    makeGarment("acc_olive", "tshirt", "all_season", "olive", "casual"),
    makeGarment("acc_burgundy", "tshirt", "all_season", "burgundy", "casual"),
  ];
  for (let i = 1; i <= 14; i += 1) {
    wardrobe.push(
      makeGarment(`neut_${String(i).padStart(2, "0")}`, "tshirt", "all_season", "white", "casual"),
    );
  }

  // With 3 slots (base_top, bottom, shoes), cap is 10 (>= 6) and no fixed anchor -> >= 2 accent candidates kept
  const res = recommendOutfits(
    { temp: "warm", occasion: "casual", max_variants: 5, now_iso: NOW_ISO },
    wardrobe,
  );
  // Inspect with higher exclude pagination so all candidate tops are checked
  const seenIds = new Set();
  let exclude = new Set();
  for (let batch = 0; batch < 10; batch += 1) {
    const out = recommendOutfits(
      {
        temp: "warm",
        occasion: "casual",
        max_variants: 5,
        exclude_signatures: exclude,
        now_iso: NOW_ISO,
      },
      wardrobe,
    );
    if (out.variants.length === 0) break;
    for (const v of out.variants) {
      exclude.add(v.signature);
      for (const s of v.slots) {
        seenIds.add(s.garment.id);
      }
    }
    if (!out.has_more) break;
  }
  assert.ok(res.variants.length >= 1);
  assert.ok(seenIds.has("acc_olive"), "Expected olive accent tshirt to survive pre-ranking");
  assert.ok(seenIds.has("acc_burgundy"), "Expected burgundy accent tshirt to survive pre-ranking");
});
