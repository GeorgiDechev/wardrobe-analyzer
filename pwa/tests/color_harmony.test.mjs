import assert from "node:assert/strict";
import test from "node:test";

import {
  calculateGarmentCompatibility,
  getColorGroup,
  normalizeColor,
  scoreColorPair,
} from "../js/color_harmony.js";

test("normalizeColor maps Bulgarian and English color names accurately (case-insensitive, trimmed)", () => {
  // Neutrals
  assert.equal(normalizeColor("черен"), "black");
  assert.equal(normalizeColor("  BLACK  "), "black");
  assert.equal(normalizeColor("Charcoal"), "black");
  assert.equal(normalizeColor("бял"), "white");
  assert.equal(normalizeColor("Off-White"), "white");
  assert.equal(normalizeColor("сив"), "grey");
  assert.equal(normalizeColor("gray"), "grey");
  assert.equal(normalizeColor("GREY"), "grey");
  assert.equal(normalizeColor("тъмносин"), "navy");
  assert.equal(normalizeColor("  Navy "), "navy");
  assert.equal(normalizeColor("бежов"), "beige");
  assert.equal(normalizeColor("cream"), "beige");
  assert.equal(normalizeColor("khaki"), "beige");
  assert.equal(normalizeColor("sand"), "beige");
  assert.equal(normalizeColor("кафяв"), "brown");
  assert.equal(normalizeColor("camel"), "brown");
  assert.equal(normalizeColor("tan"), "brown");
  assert.equal(normalizeColor("дънков"), "denim");
  assert.equal(normalizeColor("denim"), "denim");

  // Accents / earthy
  assert.equal(normalizeColor("маслинен"), "olive");
  assert.equal(normalizeColor("olive"), "olive");
  assert.equal(normalizeColor("зелен"), "green");
  assert.equal(normalizeColor("син"), "blue");
  assert.equal(normalizeColor("sky_blue"), "blue");
  assert.equal(normalizeColor("бордо"), "burgundy");
  assert.equal(normalizeColor("червен"), "red");
  assert.equal(normalizeColor("жълт"), "yellow");
  assert.equal(normalizeColor("оранжев"), "orange");
  assert.equal(normalizeColor("лилав"), "purple");
  assert.equal(normalizeColor("розов"), "pink");

  // Fallback
  assert.equal(normalizeColor("непознат_цвят"), "other");
  assert.equal(normalizeColor(""), "other");
  assert.equal(normalizeColor(null), "other");
});

test("getColorGroup distinguishes neutrals from accents", () => {
  for (const neutral of ["black", "white", "grey", "navy", "beige", "brown", "denim"]) {
    assert.equal(getColorGroup(neutral), "neutral", `Expected ${neutral} to be neutral`);
  }
  for (const accent of [
    "olive",
    "green",
    "blue",
    "burgundy",
    "red",
    "yellow",
    "orange",
    "purple",
    "pink",
    "other",
  ]) {
    assert.equal(getColorGroup(accent), "accent", `Expected ${accent} to be accent`);
  }
});

test("scoreColorPair follows deterministic neutral, compatible, clashing, and same-accent rules", () => {
  // Neutral + neutral
  assert.equal(scoreColorPair("white", "navy"), 92);
  assert.equal(scoreColorPair("черен", "сив"), 92);
  assert.equal(scoreColorPair("beige", "denim"), 92);
  // Penalized neutral pairs
  assert.equal(scoreColorPair("black", "navy"), 72);
  assert.equal(scoreColorPair("тъмносин", "черен"), 72);
  assert.equal(scoreColorPair("black", "brown"), 72);
  assert.equal(scoreColorPair("camel", "charcoal"), 72);

  // Neutral + accent
  assert.equal(scoreColorPair("white", "red"), 88);
  assert.equal(scoreColorPair("маслинен", "бежов"), 88);
  assert.equal(scoreColorPair("navy", "burgundy"), 88);

  // Same accent + same accent
  assert.equal(scoreColorPair("olive", "маслинен"), 55);
  assert.equal(scoreColorPair("red", "red"), 55);

  // Compatible accent pairs
  assert.equal(scoreColorPair("olive", "burgundy"), 78);
  assert.equal(scoreColorPair("burgundy", "olive"), 78);
  assert.equal(scoreColorPair("blue", "yellow"), 78);
  assert.equal(scoreColorPair("blue", "burgundy"), 78);
  assert.equal(scoreColorPair("green", "yellow"), 78);

  // Clashing accent pairs
  assert.equal(scoreColorPair("red", "green"), 35);
  assert.equal(scoreColorPair("green", "red"), 35);
  assert.equal(scoreColorPair("red", "pink"), 35);
  assert.equal(scoreColorPair("orange", "pink"), 35);
  assert.equal(scoreColorPair("purple", "yellow"), 35);

  // Remaining accent pairs
  assert.equal(scoreColorPair("olive", "blue"), 60);
  assert.equal(scoreColorPair("red", "blue"), 60);
});

test("calculateGarmentCompatibility compares only complementary active categories", () => {
  const wardrobe = [
    { id: "g1", category: "jeans_pants", color_primary: "navy", style: "casual", status: "active" },
    { id: "g2", category: "shorts", color_primary: "beige", style: "casual", status: "active" },
    { id: "g3", category: "shoes", color_primary: "white", style: "casual", status: "active" },
    // Same category (tshirt) should NOT be compared for a tshirt candidate
    { id: "g4", category: "tshirt", color_primary: "green", style: "casual", status: "active" },
    // Non-active should be excluded
    { id: "g5", category: "jeans_pants", color_primary: "green", style: "casual", status: "declutter" },
  ];

  const redTee = { category: "tshirt", color_primary: "red", style: "casual" };
  const result = calculateGarmentCompatibility(redTee, wardrobe);
  // Compared against g1 (navy=88), g2 (beige=88), g3 (white=88) -> 88%
  assert.equal(result.compared_count, 3);
  assert.equal(result.compatible_count, 3);
  assert.equal(result.score_pct, 88);

  // Clashing case: red tshirt against green bottoms + green shoes
  const clashWardrobe = [
    { id: "c1", category: "jeans_pants", color_primary: "green", style: "casual", status: "active" },
    { id: "c2", category: "shoes", color_primary: "pink", style: "casual", status: "active" },
  ];
  const clashResult = calculateGarmentCompatibility(redTee, clashWardrobe);
  assert.equal(clashResult.compared_count, 2);
  assert.equal(clashResult.compatible_count, 0);
  assert.equal(clashResult.score_pct, 35);

  // Zero complementary garments -> score_pct is null
  const noComp = calculateGarmentCompatibility(redTee, [
    { id: "t1", category: "tshirt", color_primary: "white", style: "casual", status: "active" },
  ]);
  assert.deepEqual(noComp, { score_pct: null, compared_count: 0, compatible_count: 0 });
});

test("calculateGarmentCompatibility handles outerwear, shoes, and activewear/other", () => {
  const wardrobe = [
    { id: "top1", category: "tshirt", color_primary: "white", style: "sport", status: "active" },
    { id: "bot1", category: "jeans_pants", color_primary: "black", style: "casual", status: "active" },
    { id: "sh1", category: "shoes", color_primary: "brown", style: "smart_casual", status: "active" },
    { id: "act1", category: "activewear", color_primary: "red", style: "sport", status: "active" },
  ];

  // Outerwear compares with tops (top1: white) and bottoms (bot1: black), not shoes/activewear
  const jacket = { category: "outerwear", color_primary: "olive", style: "casual" };
  const jacketCompat = calculateGarmentCompatibility(jacket, wardrobe);
  assert.equal(jacketCompat.compared_count, 2);
  assert.equal(jacketCompat.compatible_count, 2);
  assert.equal(jacketCompat.score_pct, 88);

  // Activewear compares with same style (top1: sport, act1: sport) OR neutral base (bot1: black, sh1: brown)
  const activeCandidate = { category: "activewear", color_primary: "green", style: "sport" };
  const activeCompat = calculateGarmentCompatibility(activeCandidate, wardrobe);
  // top1 (white=88), bot1 (black=88), sh1 (brown=88), act1 (red=35) -> avg = round((88*3+35)/4) = 75
  assert.equal(activeCompat.compared_count, 4);
  assert.equal(activeCompat.compatible_count, 3);
  assert.equal(activeCompat.score_pct, 75);
});
