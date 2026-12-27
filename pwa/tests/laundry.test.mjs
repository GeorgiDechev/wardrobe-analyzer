import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_LAUNDRY_THRESHOLDS,
  createEmptyLaundryState,
  getLaundryIds,
  getLaundryThreshold,
  isGarmentInLaundry,
  normalizeLaundryState,
  pruneLaundryState,
  recordWearInLaundry,
  revertWearInLaundry,
  toggleLaundryManual,
  washAllLaundry,
  washSelectedItems,
} from "../js/laundry.js";

function makeGarment(id, category, status = "active") {
  return {
    id,
    category,
    status,
  };
}

test("Auto-laundry thresholds: 1 wear for tshirt/shirt_polo/activewear, 3 for sweater_hoodie, 4 for jeans_pants/shorts, null for outerwear/shoes/other", () => {
  assert.equal(DEFAULT_LAUNDRY_THRESHOLDS.tshirt, 1);
  assert.equal(DEFAULT_LAUNDRY_THRESHOLDS.shirt_polo, 1);
  assert.equal(DEFAULT_LAUNDRY_THRESHOLDS.activewear, 1);
  assert.equal(DEFAULT_LAUNDRY_THRESHOLDS.sweater_hoodie, 3);
  assert.equal(DEFAULT_LAUNDRY_THRESHOLDS.jeans_pants, 4);
  assert.equal(DEFAULT_LAUNDRY_THRESHOLDS.shorts, 4);
  assert.equal(DEFAULT_LAUNDRY_THRESHOLDS.outerwear, null);
  assert.equal(DEFAULT_LAUNDRY_THRESHOLDS.shoes, null);
  assert.equal(DEFAULT_LAUNDRY_THRESHOLDS.other, null);
  assert.equal(getLaundryThreshold("unknown_category"), null);

  const now = "2026-06-01T08:00:00Z";

  // 1-wear categories
  for (const cat of ["tshirt", "shirt_polo", "activewear"]) {
    const g = makeGarment(`g_${cat}`, cat);
    const res = recordWearInLaundry(createEmptyLaundryState(), g, now);
    assert.equal(res.movedToLaundry, true);
    assert.equal(res.previousEntry, null);
    assert.equal(isGarmentInLaundry(res.nextState, g.id), true);
    assert.equal(res.nextState.items[g.id].wears_since_wash, 1);
    assert.equal(res.nextState.items[g.id].marked_at, now);
  }

  // 3-wear category: sweater_hoodie
  let swState = createEmptyLaundryState();
  const sw = makeGarment("sw1", "sweater_hoodie");
  for (let i = 1; i <= 2; i += 1) {
    const res = recordWearInLaundry(swState, sw, now);
    assert.equal(res.movedToLaundry, false);
    assert.equal(isGarmentInLaundry(res.nextState, sw.id), false);
    assert.equal(res.nextState.items[sw.id].wears_since_wash, i);
    swState = res.nextState;
  }
  const sw3 = recordWearInLaundry(swState, sw, now);
  assert.equal(sw3.movedToLaundry, true);
  assert.equal(isGarmentInLaundry(sw3.nextState, sw.id), true);
  assert.equal(sw3.nextState.items[sw.id].wears_since_wash, 3);

  // 4-wear categories: jeans_pants & shorts
  for (const cat of ["jeans_pants", "shorts"]) {
    let state = createEmptyLaundryState();
    const g = makeGarment(`g_${cat}`, cat);
    for (let i = 1; i <= 3; i += 1) {
      const res = recordWearInLaundry(state, g, now);
      assert.equal(res.movedToLaundry, false);
      assert.equal(isGarmentInLaundry(res.nextState, g.id), false);
      state = res.nextState;
    }
    const res4 = recordWearInLaundry(state, g, now);
    assert.equal(res4.movedToLaundry, true);
    assert.equal(isGarmentInLaundry(res4.nextState, g.id), true);
    assert.equal(res4.nextState.items[g.id].wears_since_wash, 4);
  }

  // Never auto-enters laundry: outerwear, shoes, other
  for (const cat of ["outerwear", "shoes", "other"]) {
    let state = createEmptyLaundryState();
    const g = makeGarment(`g_${cat}`, cat);
    for (let i = 1; i <= 10; i += 1) {
      const res = recordWearInLaundry(state, g, now);
      assert.equal(res.movedToLaundry, false);
      assert.equal(isGarmentInLaundry(res.nextState, g.id), false);
      assert.equal(res.nextState.items[g.id].wears_since_wash, i);
      state = res.nextState;
    }
  }
});

test("revertWearInLaundry restores exact previous state for 1-tap Undo", () => {
  const now1 = "2026-06-01T08:00:00Z";
  const now2 = "2026-06-02T08:00:00Z";
  const tee = makeGarment("ts1", "tshirt");
  const jeans = makeGarment("jp1", "jeans_pants");

  // Case 1: Undo first-ever wear removes entry completely
  const firstTee = recordWearInLaundry(createEmptyLaundryState(), tee, now1);
  assert.equal(isGarmentInLaundry(firstTee.nextState, tee.id), true);
  const undoneTee = revertWearInLaundry(firstTee.nextState, tee.id, firstTee.previousEntry);
  assert.equal(isGarmentInLaundry(undoneTee, tee.id), false);
  assert.equal(undoneTee.items[tee.id], undefined);

  // Case 2: Undo 4th wear on jeans restores wears_since_wash=3 and in_laundry=false
  let state = createEmptyLaundryState();
  for (let i = 0; i < 3; i += 1) {
    state = recordWearInLaundry(state, jeans, now1).nextState;
  }
  const fourthJeans = recordWearInLaundry(state, jeans, now2);
  assert.equal(fourthJeans.movedToLaundry, true);
  assert.equal(fourthJeans.nextState.items[jeans.id].wears_since_wash, 4);
  assert.equal(fourthJeans.nextState.items[jeans.id].in_laundry, true);

  const undoneJeans = revertWearInLaundry(
    fourthJeans.nextState,
    jeans.id,
    fourthJeans.previousEntry,
  );
  assert.deepEqual(undoneJeans.items[jeans.id], {
    wears_since_wash: 3,
    in_laundry: false,
    marked_at: null,
  });
});

test("washAllLaundry, washSelectedItems, toggleLaundryManual, getLaundryIds, and pruneLaundryState", () => {
  const now = "2026-06-05T09:00:00Z";
  const garments = [
    makeGarment("ts1", "tshirt", "active"),
    makeGarment("jp1", "jeans_pants", "active"),
    makeGarment("ow1", "outerwear", "active"),
    makeGarment("old1", "tshirt", "declutter"),
  ];

  let state = createEmptyLaundryState();
  // ts1 -> in laundry (1/1)
  state = recordWearInLaundry(state, garments[0], now).nextState;
  // jp1 -> clean with 2 wears (2/4)
  state = recordWearInLaundry(state, garments[1], now).nextState;
  state = recordWearInLaundry(state, garments[1], now).nextState;
  // ow1 -> manually put in laundry
  state = toggleLaundryManual(state, "ow1", true, now);
  // old1 -> decluttered item in laundry
  state = toggleLaundryManual(state, "old1", true, now);

  const activeLaundryIds = getLaundryIds(state, garments);
  assert.deepEqual(Array.from(activeLaundryIds).sort(), ["ow1", "ts1"]);

  // washSelectedItems clears only ow1
  const afterWashOne = washSelectedItems(state, ["ow1"]);
  assert.equal(isGarmentInLaundry(afterWashOne, "ow1"), false);
  assert.equal(afterWashOne.items.ow1.wears_since_wash, 0);
  assert.equal(isGarmentInLaundry(afterWashOne, "ts1"), true);
  assert.equal(afterWashOne.items.jp1.wears_since_wash, 2);

  // washAllLaundry clears all in_laundry items while keeping partial wears on jp1
  const afterWashAll = washAllLaundry(state);
  assert.equal(isGarmentInLaundry(afterWashAll, "ts1"), false);
  assert.equal(afterWashAll.items.ts1.wears_since_wash, 0);
  assert.equal(isGarmentInLaundry(afterWashAll, "ow1"), false);
  assert.equal(afterWashAll.items.jp1.wears_since_wash, 2);
  assert.equal(afterWashAll.items.jp1.in_laundry, false);

  // toggleLaundryManual toggles off and resets wears
  const toggledOff = toggleLaundryManual(state, "ts1", false, now);
  assert.equal(isGarmentInLaundry(toggledOff, "ts1"), false);
  assert.equal(toggledOff.items.ts1.wears_since_wash, 0);

  // pruneLaundryState removes non-active and deleted garment entries
  const withDeleted = toggleLaundryManual(state, "deleted_id", true, now);
  const pruned = pruneLaundryState(withDeleted, garments);
  assert.equal(pruned.items.old1, undefined);
  assert.equal(pruned.items.deleted_id, undefined);
  assert.ok(pruned.items.ts1);
  assert.ok(pruned.items.ow1);
});

test("normalizeLaundryState fails closed safely on null/undefined/corrupt data", () => {
  assert.deepEqual(normalizeLaundryState(null), { items: {} });
  assert.deepEqual(normalizeLaundryState(undefined), { items: {} });
  assert.deepEqual(normalizeLaundryState("bad"), { items: {} });
  assert.deepEqual(normalizeLaundryState({ items: null }), { items: {} });

  const normalized = normalizeLaundryState({
    items: {
      valid1: { wears_since_wash: 2, in_laundry: true, marked_at: "2026-06-01T10:00:00Z" },
      badNegative: { wears_since_wash: -1, in_laundry: true, marked_at: null },
      badNaN: { wears_since_wash: Number.NaN, in_laundry: false, marked_at: null },
      badBool: { wears_since_wash: 1, in_laundry: "yes", marked_at: null },
      badNullEntry: null,
    },
  });

  assert.deepEqual(Object.keys(normalized.items), ["valid1"]);
  assert.deepEqual(normalized.items.valid1, {
    wears_since_wash: 2,
    in_laundry: true,
    marked_at: "2026-06-01T10:00:00Z",
  });
});
