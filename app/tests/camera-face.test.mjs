import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const vite = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), configFile: false, server: { middlewareMode: true, ws: false }, appType: "custom" });
after(() => vite.close());
const { BASE_SAMPLES, angles, faceWatcher } = await vite.ssrLoadModule("/src/face.ts");

const still = { faces: 1, smile: 0.1, jaw: 0.05, blink: 0.2, yaw: 0, pitch: 5 };

/** 150 ミリ秒ごとに読ませて、出た出来事を集める */
function run() {
  const watcher = faceWatcher();
  let at = 0;
  const feed = (...readings) => readings.flatMap((r) => watcher.read({ ...still, ...r, at: (at += 150) }));
  const hold = (reading, times) => feed(...Array(times).fill(reading));
  hold({}, BASE_SAMPLES);
  return { feed, hold };
}

test("nothing is told while the usual face is learned or while it stays the same", () => {
  assert.deepEqual(run().hold({}, 40), []);
});

test("a smile is told once, as a change from the usual face", () => {
  const { hold } = run();
  assert.deepEqual(hold({ smile: 0.6 }, 30), ["smile"]);
});

test("a nod and a shake are told apart", () => {
  const nod = run();
  nod.hold({}, 3);
  assert.deepEqual(nod.feed({ pitch: 16 }, { pitch: 20 }, { pitch: 10 }, { pitch: 5 }), ["nod"]);
  const shake = run();
  shake.hold({}, 3);
  assert.deepEqual(shake.feed({ yaw: 12 }, { yaw: -12 }, { yaw: 12 }, { yaw: 0 }), ["shake"]);
});

test("a long look down and back is not a nod, and a lost face starts the count again", () => {
  const look = run();
  look.hold({}, 3);
  assert.ok(!look.feed(...Array(6).fill({ pitch: 22 }), {}, {}).includes("nod"));
  const blink = run();
  assert.deepEqual(blink.feed({ blink: 0.9 }, ...Array(20).fill({ faces: 0 })).filter((f) => f === "eyesClosed"), []);
  assert.deepEqual(blink.feed({ blink: 0.9 }).filter((f) => f === "eyesClosed"), []);
});

test("turning away and coming back, leaving and returning", () => {
  const { hold } = run();
  assert.deepEqual(hold({ yaw: 40 }, 20), ["facingAside"]);
  assert.deepEqual(hold({}, 20), ["facingScreen"]);
  assert.deepEqual(hold({ faces: 0 }, 30), ["gone"]);
  assert.deepEqual(hold({}, 3), ["back"]);
});

test("looking down makes the pitch positive", () => {
  const down = (20 * Math.PI) / 180;
  const matrix = [1, 0, 0, 0, 0, Math.cos(down), Math.sin(down), 0, 0, -Math.sin(down), Math.cos(down), 0, 0, 0, 0, 1];
  assert.ok(Math.abs(angles(matrix).pitch - 20) < 0.01 && Math.abs(angles(matrix).yaw) < 0.01);
});

test("the names match what Rust accepts", () => {
  const rust = readFileSync(new URL("../src-tauri/src/see/signs.rs", import.meta.url), "utf8");
  const names = [...rust.split("pub enum Face {")[1].split("\n}")[0].matchAll(/^ {4}([A-Z]\w*)/gm)].map(([, v]) => v[0].toLowerCase() + v.slice(1));
  const ts = readFileSync(new URL("../src/face.ts", import.meta.url), "utf8").split("export type Face = ")[1].split(";")[0];
  assert.deepEqual(names, [...ts.matchAll(/"(\w+)"/g)].map((m) => m[1]));
});

test("a miss right after a gap in reading is not told as gone", () => {
  const watcher = faceWatcher();
  let at = 0;
  const read = (faces, wait = 150) => watcher.read({ ...still, faces, at: (at += wait) });
  for (let i = 0; i < BASE_SAMPLES; i++) read(1);
  assert.deepEqual(read(0, 10_000), []);
  for (let i = 0; i < 12; i++) assert.deepEqual(read(0), []);
  assert.deepEqual([read(0), read(0), read(0)].flat(), ["gone"]);
});

test("looking aside is read only with one known face", () => {
  const watcher = faceWatcher();
  const now = (yaw, faces = 1) => ({ ...still, faces, yaw, at: 0 });
  assert.equal(watcher.aside(now(40)), null);
  for (let i = 0; i < BASE_SAMPLES; i++) watcher.read({ ...still, at: i * 150 });
  assert.deepEqual([watcher.aside(now(40)), watcher.aside(now(5)), watcher.aside(now(40, 0))], [true, false, null]);
});
