import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// 実行：app/ で `node --test tests/idle-frequency.test.mjs`
// デバッグ用の「待機の動きの頻度」：倍率で、動きと動きのあいだの時間が縮む・のびる（src/idle.ts の IdleClock.frequency）
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
const { IdleClock, IDLE_FREQUENCY, IDLE_FREQUENCY_KEY, readIdleFrequency } = await vite.ssrLoadModule("/src/idle.ts");

const DT = 1 / 60;
const ACTS = ["look", "shift"];

/** 1 つめの動きが終わってから、次の動きが始まるまでの秒数 */
function gapAfterFirst(frequency) {
  const clock = new IdleClock(() => 0.5);
  clock.frequency = frequency;
  let n = 0;
  const step = () => {
    if (++n > 60 * 600) throw new Error("次の動きが始まらない");
    return clock.update(DT, false, ACTS);
  };
  while (!step());
  while (step());
  let t = 0;
  while (!step()) t += DT;
  return t;
}

test("ふだん（×1）は、あいだが 1.5〜4.5 秒のまま", () => {
  const gap = gapAfterFirst(1);
  assert.ok(gap > 2.9 && gap < 3.1, `あいだ ${gap}`);
});

test("倍率であいだが縮む・のびる", () => {
  const normal = gapAfterFirst(1);
  assert.ok(Math.abs(gapAfterFirst(4) - normal / 4) < 0.1);
  assert.ok(Math.abs(gapAfterFirst(10) - normal / 10) < 0.05);
  assert.ok(Math.abs(gapAfterFirst(0.5) - normal / 0.5) < 0.1);
});

test("保存した頻度を読む。ないとき・おかしいときは ×1、範囲の外は端にそろえる", () => {
  store.clear();
  assert.equal(readIdleFrequency(), IDLE_FREQUENCY.normal);
  localStorage.setItem(IDLE_FREQUENCY_KEY, "2.5");
  assert.equal(readIdleFrequency(), 2.5);
  localStorage.setItem(IDLE_FREQUENCY_KEY, "abc");
  assert.equal(readIdleFrequency(), 1);
  localStorage.setItem(IDLE_FREQUENCY_KEY, "100");
  assert.equal(readIdleFrequency(), IDLE_FREQUENCY.max);
  localStorage.setItem(IDLE_FREQUENCY_KEY, "0.001");
  assert.equal(readIdleFrequency(), IDLE_FREQUENCY.min);
});
