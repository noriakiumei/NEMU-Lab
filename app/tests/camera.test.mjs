import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const vite = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), configFile: false, server: { middlewareMode: true, ws: false }, appType: "custom" });
after(() => vite.close());
const { LONGEST, cameraSession, fit, problemText } = await vite.ssrLoadModule("/src/camera.ts");
const { canCamera, mark } = await vite.ssrLoadModule("/src/see-view.ts");

function stream() {
  const made = { stopped: 0 };
  made.getTracks = () => [{ stop: () => made.stopped++ }];
  return made;
}

test("the picture is made small enough without stretching", () => {
  assert.deepEqual(fit(1920, 1080), [LONGEST, 720]);
  assert.deepEqual(fit(320, 240), [320, 240]);
});

test("closing stops the camera", async () => {
  const opened = stream();
  const session = cameraSession(async () => opened);
  assert.equal(await session.start(), opened);
  assert.equal(opened.stopped, 0);
  session.stop();
  assert.equal(opened.stopped, 1);
});

test("a camera that opens after closing is stopped at once", async () => {
  const opened = stream();
  let arrive;
  const session = cameraSession(() => new Promise((done) => (arrive = done)));
  const waiting = session.start();
  session.stop();
  arrive(opened);
  assert.equal(await waiting, null);
  assert.equal(opened.stopped, 1);
});

test("the button shows only while the camera is on and not paused", () => {
  assert.equal(canCamera({ on: ["camera"], pausedUntil: null }), true);
  assert.equal(canCamera({ on: ["camera"], pausedUntil: 1 }), false);
  assert.equal(canCamera({ on: ["screen"], pausedUntil: null }), false);
  assert.match(mark({ on: ["camera"], pausedUntil: null, listening: false }).title, /カメラ/);
});

test("problems are told in plain words", () => {
  assert.match(problemText(Object.assign(new Error("x"), { name: "NotAllowedError" })), /許可/);
  assert.equal(problemText("通話中かもしれない"), "通話中かもしれない");
});
