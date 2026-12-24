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
const { HeadphoneClock } = await vite.ssrLoadModule("/src/actor/headphones.ts");
const DT = 1 / 60;
const run = (c, seconds, allowed = true, each) => {
  let h = null;
  for (let t = 0; t < seconds; t += DT) {
    h = c.update(DT, allowed, false, true);
    each?.(h);
  }
  return h;
};

test("手が触れるまで動かず、動いているあいだは両手が触れている（跳ばない）", () => {
  const c = new HeadphoneClock(() => 0.9);
  c.put(true);
  let last = 0;
  run(c, 4, true, (h) => {
    if (!h) return;
    if (h.k > 0.001 && h.k < 0.999) assert.ok(h.left > 0.98 && h.right > 0.98);
    assert.ok(Math.abs(h.k - last) < 0.05);
    last = h.k;
  });
  assert.equal(c.worn, true);
  const h = run(c, 1);
  assert.equal(h.k, 1);
  assert.ok(h.left < 0.01 && h.right < 0.01);
});
test("持ち上げている途中でつかまれたら、近いほうへ収めて、次はそこから始まる", () => {
  for (const [at, worn] of [[1.1, false], [1.9, true]]) {
    const c = new HeadphoneClock(() => 0.9);
    c.put(true);
    run(c, at);
    const h = run(c, 1.5, false);
    assert.equal(c.worn, worn);
    assert.equal(h?.k ?? 0, worn ? 1 : 0);
    c.put(!worn);
    run(c, 4);
    assert.equal(c.worn, !worn);
  }
});
test("着けていないときに片耳を押さえると、着けてから押さえ、終わると手を離す", () => {
  const c = new HeadphoneClock(() => 0.1);
  c.press(3, 1);
  const h = run(c, 5);
  assert.ok(c.worn && h.press > 0.95 && h.left > 0.95 && h.right < 0.05);
  const end = run(c, 4);
  assert.ok(end.left < 0.01 && Math.abs(end.press) < 0.01 && !c.active);
});
test("曲に乗っていると着け、曲が止まると外す", () => {
  const c = new HeadphoneClock(() => 0.1);
  for (let t = 0; t < 14; t += DT) c.update(DT, true, true, true);
  assert.equal(c.worn, true);
  for (let t = 0; t < 12; t += DT) c.update(DT, true, false, false);
  assert.equal(c.worn, false);
});

// ---- 話しかけられたら外す（takeOff） ----
const groove = (c, seconds, each) => {
  let h = null;
  for (let t = 0; t < seconds; t += DT) {
    h = c.update(DT, true, true, true);
    each?.(h);
  }
  return h;
};
test("着けていないときに話しかけられても、何もしない", () => {
  const c = new HeadphoneClock(() => 0.9);
  assert.equal(c.takeOff(), false);
  assert.equal(c.active, false);
  assert.equal(run(c, 1), null);
});
test("着けているときに話しかけられたら、跳ばずに外す", () => {
  const c = new HeadphoneClock(() => 0.9);
  c.put(true);
  run(c, 4);
  assert.equal(c.worn, true);
  assert.equal(c.takeOff(), true);
  let last = 1;
  run(c, 3, true, (h) => {
    const k = h?.k ?? 0;
    assert.ok(Math.abs(k - last) < 0.05);
    last = k;
  });
  assert.equal(c.worn, false);
  assert.equal(run(c, 1), null);
});
test("着けている途中で話しかけられたら、跳ばずに首へ戻る（耳に近ければ、着け終えてすぐ外す）", () => {
  for (const at of [1.1, 1.9]) {
    const c = new HeadphoneClock(() => 0.9);
    c.put(true);
    let last = 0;
    const smoothly = (h) => {
      const k = h?.k ?? 0;
      assert.ok(Math.abs(k - last) < 0.09, `${at}: ${last} → ${k}`);
      last = k;
    };
    run(c, at, true, smoothly);
    assert.equal(c.takeOff(), true);
    run(c, 6, true, smoothly);
    assert.equal(c.worn, false);
    assert.equal(c.active, false);
    assert.equal(run(c, 1), null);
  }
});
test("話しかけられて外したあとは、曲がしばらくつづくまで着け直さない", () => {
  // random が 0.1 なら、着けたい曲（60% の側）
  const c = new HeadphoneClock(() => 0.1);
  groove(c, 12);
  assert.equal(c.worn, true, "曲に乗っていたら、自分で着ける");
  assert.equal(c.takeOff(), true);
  groove(c, 3);
  assert.equal(c.worn, false);
  groove(c, 20);
  assert.equal(c.worn || c.active, false, "外してすぐは着け直さない");
  groove(c, 20);
  assert.equal(c.worn, true, "曲がつづけば、また着ける");
});
