// しぐさの台本（src/characters/gesture/）：幅の中から選ぶこと、毎回違うこと、進みが途切れないこと
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const { coughAt, gestureAt, lookAt, reachEase, yawnAt } = await vite.ssrLoadModule("/src/characters/gesture/play.ts");
const { IdleClock } = await vite.ssrLoadModule("/src/idle.ts");
const { takeOf } = await vite.ssrLoadModule("/src/characters/gesture/script.ts");
const { SCRIPTS } = await vite.ssrLoadModule("/src/characters/gesture/scripts.ts");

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
      if (script.rub) assert.ok(t.strokes.length >= script.rub.count[0] && t.strokes.length <= script.rub.count[1]);
      if (script.hits) assert.ok(t.hits.length >= script.hits.count[0] && t.hits.length <= script.hits.count[1]);
      for (const [k, [min, max]] of Object.entries(script.extra ?? {})) assert.ok(t.extra[k] >= min && t.extra[k] <= max, k);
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

test("a gesture plays for the length of its own take, and a new one starts at full weight", () => {
  const clock = new IdleClock(seeded(7));
  const lengths = new Set();
  for (let i = 0; i < 5; i++) {
    clock.play("yawn", 1);
    const now = clock.update(1 / 60, false, []);
    assert.equal(now.w, 1);
    assert.equal(now.time, now.take.total);
    lengths.add(now.time);
    // 消えている途中で、次を始める
    for (let k = 0; k < 10; k++) clock.update(1 / 60, true, []);
  }
  assert.equal(lengths.size, 5);
});

test("yawn, cough and look start and end at rest, and move smoothly", () => {
  const random = seeded(4);
  for (const [act, at, limit] of [
    ["yawn", (k, t) => Object.values(yawnAt(k, t)).slice(0, 2), 0.09],
    ["cough", (k, t) => [coughAt(k, t).calm], 0.12],
    ["look", (k, t) => Object.values(lookAt(k, t)), 0.12],
  ]) {
    for (let i = 0; i < 20; i++) {
      const take = takeOf(SCRIPTS[act], random);
      let before = at(take, 0);
      for (const v of [...before, ...at(take, take.total)]) assert.ok(Math.abs(v) < 0.01, act);
      for (let t = 1 / 60; t <= take.total; t += 1 / 60) {
        const now = at(take, t);
        now.forEach((v, n) => assert.ok(Math.abs(v - before[n]) < limit, `${act} ${t}`));
        before = now;
      }
    }
  }
});

test("look: sometimes the hand shades the eyes, sometimes not", () => {
  const random = seeded(5);
  const uses = Array.from({ length: 60 }, () => takeOf(SCRIPTS.look, random).uses);
  assert.ok(uses.includes(true) && uses.includes(false));
});

test("cough: every cough comes after the hand has reached the mouth", () => {
  const random = seeded(6);
  for (let i = 0; i < 100; i++) {
    const take = takeOf(SCRIPTS.cough, random);
    for (const h of take.hits) assert.ok(gestureAt(take, h.at).hand > 0.99);
  }
});

test("reachEase: rounding never takes the hand past the end (the arm turns to NaN and its sleeve disappears)", () => {
  const u = 0.9999981499812566;
  assert.ok(u * u * u * (10 - 15 * u + 6 * u * u) > 1, "この値は、式のままだと丸めで 1 を超える");
  assert.equal(reachEase(u), 1);
});
