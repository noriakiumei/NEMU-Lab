import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { handler } from "../../nemu-zukan/serve.mjs";
import "./tmp.mjs";

const top = fileURLToPath(new URL("../../../", import.meta.url)), page = readFileSync(join(top, "tools/nemu-zukan/index.html"), "utf8");
test("図鑑は、作ったフォルダの中だけを返す", async (t) => {
  const out = mkdtempSync(join(tmpdir(), "zukan-"));
  t.after(() => rmSync(out, { recursive: true }));
  mkdirSync(join(out, "play"));
  writeFileSync(join(out, "play/index.html"), "play");
  writeFileSync(join(out, "secret.txt"), "外");
  const get = handler({ top, out, read: async () => "{}" }), at = (p) => get({ pathname: p });
  assert.equal(String((await at("/play/")).body), "play");
  assert.equal((await at("/zukan/progress.json")).body, "{}");
  assert.equal((await at("/zukan/")).type, "text/html");
  for (const p of ["/play/../secret.txt", "/play/%2e%2e/secret.txt", "/play/..%5csecret.txt", "/secret.txt", "/play/ない"]) assert.equal(await at(p), null, p);
});
test("図鑑のページは、外の場所・チーム版を読まない", () => {
  assert.doesNotMatch(page, /https?:\/\/|pre-06|sessionStorage|localStorage/);
});
test("README の推しポイントが、すべて図鑑に出る", () => {
  const part = readFileSync(join(top, "README.md"), "utf8").replace(/\r\n/g, "\n").split(/^## 推しポイント\s*$/m)[1].split(/^## /m)[0];
  const [, source] = /part\.matchAll\(\/(.+)\/gm\)/.exec(page);
  assert.equal([...part.matchAll(new RegExp(source, "gm"))].length, part.match(/^- /gm).length);
});
