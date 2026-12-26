import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// 実行：app/ で `node --test tests/living.test.mjs`
// 何もしていないあいだの、呼吸・まばたき・目の小さな動き・つま先のトントン（src/characters/living.ts）と、待機の動きの速さ（src/idle.ts）
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const { Blinker, breathAt, glanceAt, nodOffAt, swayAt, tapping } = await vite.ssrLoadModule("/src/characters/living.ts");
const { IdleClock } = await vite.ssrLoadModule("/src/idle.ts");
const DT = 1 / 60;

function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("呼吸は -1〜1 におさまり、1 コマで飛ばない。長さは 1 回ごとに違い、吸うより吐くほうが長い", () => {
  const starts = [];
  let up = 0;
  let down = 0;
  let last = breathAt(0);
  let rising = false;
  for (let t = DT; t < 600; t += DT) {
    const b = breathAt(t);
    assert.ok(b >= -1 && b <= 1, `${t} 秒で ${b}`);
    assert.ok(Math.abs(b - last) < 0.06, `${t} 秒で ${b - last} 飛んだ`);
    if (b > last + 1e-6) {
      up++;
      if (!rising) starts.push(t);
      rising = true;
    } else {
      if (b < last - 1e-6) down++;
      rising = false;
    }
    last = b;
  }
  const lengths = starts.slice(1).map((t, i) => t - starts[i]);
  assert.ok(Math.min(...lengths) > 2.4 && Math.max(...lengths) < 6, `${Math.min(...lengths)}〜${Math.max(...lengths)} 秒`);
  assert.ok(Math.max(...lengths) - Math.min(...lengths) > 0.8);
  assert.ok(down > up * 1.1);
});

test("まばたきは、最後まで閉じてから開き、間隔がばらつく。ときどき 2 回続く", () => {
  const blinker = new Blinker(seeded(5));
  const at = [];
  let was = 0;
  let top = 0;
  for (let n = 1; n < 60 * 1200; n++) {
    const k = blinker.update(n * DT, DT);
    if (k > 0 && was === 0) at.push(n * DT);
    top = Math.max(top, k);
    if (k === 0 && was > 0) {
      assert.ok(top > 0.95, `閉じきらない ${top}`);
      top = 0;
    }
    was = k;
  }
  const gaps = at.slice(1).map((t, i) => t - at[i]);
  const mean = gaps.reduce((a, b) => a + b) / gaps.length;
  assert.ok(mean > 2.5 && mean < 5, `平均 ${mean} 秒`);
  assert.ok(gaps.some((g) => g < 0.5), "続けて 2 回");
  assert.ok(gaps.some((g) => g > 6), "長くあく");
  assert.ok(Math.max(...gaps) < 10);
});

test("顔を大きく振り向けると、まばたきする。ゆっくり向くだけなら、しない", () => {
  const turn = (speed) => {
    const blinker = new Blinker(() => 0.5);
    for (let n = 1; n < 60; n++) blinker.update(n * DT, DT, 0);
    for (let n = 60; n < 75; n++) if (blinker.update(n * DT, DT, (n - 59) * DT * speed) > 0) return true;
    return false;
  };
  assert.equal(turn(4), true);
  assert.equal(turn(0.5), false);
});

test("つま先のトントンは、1 回ごとに高さが違い、なめらかに上がる", () => {
  const tops = [];
  let rising = false;
  let last = 0;
  for (let t = 0; t < 30; t += DT) {
    const k = tapping(t, 2.2, 1000);
    assert.ok(k >= 0 && k <= 1);
    assert.ok(k - last < 0.15, `${t} 秒で飛んだ`);
    // 下り始めたら、その 1 回のいちばん高いところ
    if (k < last && rising) tops.push(last);
    rising = k > last;
    last = k;
  }
  assert.ok(new Set(tops.map((v) => v.toFixed(2))).size > 5);
});

test("目は、まわりを小さく見るだけで、大きくは動かない", () => {
  const seen = new Set();
  for (let t = 0; t < 120; t += 0.1) {
    const { x, y } = glanceAt(t);
    assert.ok(Math.abs(x) <= 0.24 && Math.abs(y) <= 0.12);
    seen.add(x.toFixed(3));
  }
  assert.ok(seen.size > 20);
});

test("台本のない待機の動きは、毎回かかる時間が違う。はっと気づく動きの速さは変えない", () => {
  const length = (act, seed) => {
    const clock = new IdleClock(seeded(seed));
    clock.play(act);
    for (let n = 1; n < 60 * 30; n++) if (clock.update(DT, false, [act])?.act !== act) return n * DT;
    throw new Error("終わらない");
  };
  const times = [1, 2, 3, 4, 5, 6].map((seed) => length("stretch", seed));
  assert.ok(Math.max(...times) - Math.min(...times) > 0.2, times.join(" "));
  for (const t of times) assert.ok(t > 3.8 * 0.8 && t < 3.8 * 1.3, `${t} 秒`);
  assert.equal(length("startle", 1), length("startle", 2));
});

test("くり返すゆれは -1〜1 におさまり、間隔が 1 回ごとに違う", () => {
  for (const rate of [1.5, 5.2, 26]) {
    const gaps = [];
    let crossed = 0;
    const step = 0.02 / rate;
    let last = swayAt(0, rate);
    for (let t = step; t < 300 / rate; t += step) {
      const v = swayAt(t, rate);
      assert.ok(Math.abs(v) <= 1);
      assert.ok(Math.abs(v - last) < 0.03, `${rate}：${t} 秒で飛んだ`);
      if (last < 0 && v >= 0) {
        if (crossed) gaps.push((t - crossed) * rate);
        crossed = t;
      }
      last = v;
    }
    assert.ok(Math.min(...gaps) > 4.5 && Math.max(...gaps) < 9, `${Math.min(...gaps)}〜${Math.max(...gaps)}`);
    assert.ok(Math.max(...gaps) - Math.min(...gaps) > 1);
  }
});

test("こっくりは 0〜1 で飛ばず、落ちるより戻るほうが速い", () => {
  let down = 0;
  let up = 0;
  let last = nodOffAt(0);
  for (let t = DT; t < 300; t += DT) {
    const v = nodOffAt(t);
    assert.ok(v >= 0 && v <= 1);
    assert.ok(Math.abs(v - last) < 0.06, `${t} 秒で ${v - last} 飛んだ`);
    if (v > last) down++;
    else if (v < last) up++;
    last = v;
  }
  assert.ok(down > up * 1.8, `落ちる ${down}・戻る ${up}`);
});
