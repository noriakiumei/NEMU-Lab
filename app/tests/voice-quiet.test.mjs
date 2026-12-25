import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const vite = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), configFile: false, server: { middlewareMode: true, ws: false }, appType: "custom" });
after(() => vite.close());
const { quietNote } = await vite.ssrLoadModule("/src/voice-quiet.ts");

test("a muted or zero volume of Windows is told in one line", () => {
  assert.match(quietNote("muted"), /ミュートを外して/);
  assert.match(quietNote("zero"), /音量を上げて/);
  assert.equal(quietNote(null), "");
});
