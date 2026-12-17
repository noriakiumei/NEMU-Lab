import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { plan } from "../ci-plan.mjs";

const on = (...files) => Object.entries(plan(files)).filter(([, v]) => v).map(([k]) => k).join(" ");
test("変わったものに合うテストだけを選ぶ", () => {
  assert.equal(on("docs/voice.md", "AGENTS.md", "app/README.md"), "light");
  assert.equal(on("tools/dev/dev.mjs", "tools/dev/ci-plan.mjs"), "light");
  assert.equal(on("app/src/house.ts"), "light frontend");
  assert.equal(on("DESIGN.md"), "light frontend");
  assert.equal(on("server/src/index.ts"), "light server");
  assert.equal(on("app/src-tauri/src/voice.rs"), "light windows");
  assert.equal(on("app/src-tauri/experience/src/db.rs"), "light core windows");
  assert.equal(on("app/src/ui.json"), "light frontend windows");
  assert.equal(on("app/package-lock.json"), "light frontend windows");
  assert.equal(on("app/public/models/nemu.vrm"), "light frontend windows");
  assert.equal(on(".github/workflows/app-build.yml"), "light frontend server core windows");
});
test("Rust のコードが読み込む画面側のファイルが変わったら、Windows で確かめる", () => {
  const top = fileURLToPath(new URL("../../../", import.meta.url)), src = join(top, "app/src-tauri/src"), missing = new Set();
  for (const f of readdirSync(src, { recursive: true }).filter((f) => f.endsWith(".rs"))) {
    for (const [, path] of readFileSync(join(src, f), "utf8").matchAll(/include_(?:str|bytes|image)!\(\s*"([^"]+)"/g)) {
      const name = relative(top, resolve(dirname(join(src, f)), path)).replace(/\\/g, "/");
      if (!name.startsWith("..") && !name.endsWith(".md") && !plan([name]).windows) missing.add(name);
    }
  }
  assert.deepEqual([...missing], []);
});
