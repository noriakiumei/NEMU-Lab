// しぐさの台本（src/characters/gesture/）：幅の中から選ぶこと、毎回違うこと、進みが途切れないこと
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gestureAt } from "../src/characters/gesture/play.ts";
import { takeOf } from "../src/characters/gesture/script.ts";
import { SCRIPTS } from "../src/characters/gesture/scripts.ts";

function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

for (const [act, script] of Object.entries(SCRIPTS)) {
  test(`${act}: every take stays inside the ranges of the script`, () => {
    const random = seeded(1);
    for (let i = 0; i < 200; i++) {
      const t = takeOf(script, random);
      assert.ok(Math.hypot(...t.off) <= script.touch.spread + 1e-9);
      assert.ok(t.strokes.length >= script.rub.count[0] && t.strokes.length <= script.rub.count[1]);
      for (const k of ["lead", "raise", "before", "after", "lower"]) assert.ok(t[k] >= script.time[k][0] && t[k] <= script.time[k][1], k);
    }
  });

  test(`${act}: takes in a row are not the same`, () => {
    const random = seeded(2);
    let last = null;
    for (let i = 0; i < 50; i++) {
      const t = takeOf(script, random, last);
      if (last) assert.ok(Math.abs(t.total - last.total) > 0.01 || Math.hypot(t.off[0] - last.off[0], t.off[1] - last.off[1]) > 0.003);
      last = t;
    }
  });

  test(`${act}: the hand starts and ends at rest, and never jumps`, () => {
    const random = seeded(3);
    for (let i = 0; i < 20; i++) {
      const take = takeOf(script, random);
      let before = gestureAt(take, 0);
      assert.equal(before.hand, 0);
      for (let t = 1 / 60; t <= take.total; t += 1 / 60) {
        const now = gestureAt(take, t);
        assert.ok(Math.abs(now.hand - before.hand) < 0.05);
        assert.ok(Math.hypot(now.rub[0] - before.rub[0], now.rub[1] - before.rub[1]) < 0.012);
        before = now;
      }
      assert.ok(gestureAt(take, take.total).hand < 0.001);
    }
  });
}

test("the app keeps the motion it has now: scripts are off by default", () => {
  assert.match(readFileSync(new URL("../src/idle.ts", import.meta.url), "utf8"), /scripted = false;/);
});
