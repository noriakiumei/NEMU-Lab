import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const vite = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), configFile: false, server: { middlewareMode: true, ws: false }, appType: "custom" });
after(() => vite.close());

// 画面の部品の代わり。押す・隠すだけを持つ
const element = () => {
  const handlers = {};
  return { hidden: true, disabled: false, textContent: "", srcObject: null, classList: { toggle() {} }, addEventListener: (name, f) => (handlers[name] = f), click: () => handlers.click() };
};
const parts = new Map(["#camera-now", "#camera", "#camera-note", "#camera-video", "#camera-shoot", "#camera-cancel"].map((id) => [id, element()]));
let opened = 0;
globalThis.document = { querySelector: (id) => parts.get(id), addEventListener() {}, dispatchEvent() {} };
globalThis.window = { addEventListener() {}, setTimeout: () => 0, setInterval: () => 0, clearTimeout() {}, clearInterval() {} };
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { mediaDevices: { getUserMedia: async () => (opened++, { getTracks: () => [] }) } } });

const { setupCamera } = await vite.ssrLoadModule("/src/camera.ts");

test("closing while still being asked never opens the camera", async () => {
  let allow;
  const camera = setupCamera({ ready: () => new Promise((done) => (allow = done)), visible: async () => true, shot: () => true });
  camera.open();
  parts.get("#camera-cancel").click();
  allow();
  await new Promise((done) => setImmediate(done));
  assert.equal(opened, 0);
  assert.equal(parts.get("#camera").hidden, true);
  camera.open();
  allow();
  await new Promise((done) => setImmediate(done));
  assert.equal(opened, 1);
});
