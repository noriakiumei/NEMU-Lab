import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
const { CONTENTS, SIGNS, lookText, mark, sentText, stateText } = await vite.ssrLoadModule("/src/see-view.ts");
const rust = (file) => readFileSync(new URL(`../src-tauri/src/see/${file}`, import.meta.url), "utf8");
/** Rust の enum の項目を、画面に渡る名前（camelCase）で */
const variants = (text, name) =>
  [...text.split(`pub enum ${name} {`)[1].split("\n}")[0].matchAll(/^ {4}([A-Z]\w*)/gm)].map(([, v]) => v[0].toLowerCase() + v.slice(1));

test("every kind the app knows has a switch", () => {
  assert.deepEqual([...CONTENTS, ...SIGNS].map(([kind]) => kind).sort(), variants(rust("mod.rs"), "Kind").sort());
});

test("every reason has words of its own", () => {
  for (const why of variants(rust("except.rs"), "Hide")) {
    assert.doesNotMatch(lookText({ app: "a.exe", seen: { seen: "hidden", why } }), /見分けられなかった/, why);
  }
  assert.match(lookText({ app: "", seen: { seen: "talking" } }), /だれかと話している/);
  for (const why of variants(rust("mod.rs"), "Why")) {
    assert.doesNotMatch(sentText({ at: 0, kind: "pc", why }), new RegExp(why));
  }
});

test("the mark shows only while something is on, and one press stops it", () => {
  assert.equal(mark({ on: [], pausedUntil: null }), null);
  assert.equal(mark({ on: [], pausedUntil: 100 }), null);
  const on = mark({ on: ["screen", "pc"], pausedUntil: null });
  assert.equal(on.pause, true);
  assert.match(on.title, /画面・PC の様子/);
  assert.equal(mark({ on: ["screen"], pausedUntil: 100 }).pause, false);
  assert.match(stateText({ on: ["screen"], pausedUntil: 100 }), /何も見せません/);
});

test("what cannot be prevented is written next to the switch", () => {
  const text = Object.fromEntries(CONTENTS);
  assert.ok(text.screen.leaks && text.titles.leaks);
});
