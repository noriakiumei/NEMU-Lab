import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

test("クリック判定と fps は初期オフで、別画面での切り替えと次の起動に反映される", async (t) => {
  const vite = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { saveDesktopStatus, watchDesktopStatus } = await vite.ssrLoadModule("/src/desktop-status.ts");

  // 設定画面から書き込むと、ネム側のウィンドウに storage イベントが届く。
  const values = new Map();
  const win = new EventTarget();
  const notify = (key) => win.dispatchEvent(Object.assign(new Event("storage"), { key }));
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem(key, value) {
      values.set(key, value);
      notify(key);
    },
  };
  for (const [name, value] of Object.entries({ window: win, localStorage: storage })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }

  const changes = [];
  watchDesktopStatus((on) => changes.push(on));
  storage.setItem("nemu.motionLabel", "on");
  assert.deepEqual(changes, [false]);
  saveDesktopStatus(true);
  assert.deepEqual(changes, [false, true]);
  const restarted = [];
  watchDesktopStatus((on) => restarted.push(on));
  assert.deepEqual(restarted, [true]);
  saveDesktopStatus(false);
  assert.deepEqual(changes, [false, true, false]);
  saveDesktopStatus(true);
  values.clear();
  notify(null);
  assert.deepEqual(restarted, [true, false, true, false]);
});
