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
const { EXPIRED, afterLogin, loginCard } = await vite.ssrLoadModule("/src/login.ts");

const state = (phase, more = {}) => ({ phase, error: null, canOpen: false, ...more });

test("ログインが切れたときと、承認を待っているあいだだけカードを出す", () => {
  assert.equal(loginCard(state("idle"), false), null);
  assert.equal(loginCard(state("done"), false), null);
  const needed = loginCard(state("needed"), false);
  assert.ok(needed.start && !needed.cancel && !needed.code);
  assert.equal(loginCard(state("needed", { error: "時間切れ" }), false).text, "時間切れ");
  const waiting = loginCard(state("waiting"), false);
  assert.ok(!waiting.start && waiting.cancel && !waiting.open && !waiting.code);
});

test("ブラウザが開かないときは、ページを開いてコードを貼れる", () => {
  assert.equal(loginCard(state("waiting", { canOpen: true }), false).open, true);
  const manual = loginCard(state("waiting", { canOpen: true }), true);
  assert.ok(manual.code && !manual.open);
});

test("送り直すかを見分ける文が、バックエンドと同じ", () => {
  const rust = readFileSync(new URL("../src-tauri/src/login.rs", import.meta.url), "utf8");
  assert.ok(rust.includes(`pub const EXPIRED: &str = "${EXPIRED}";`));
});

test("ログイン切れで答えられなかった文だけ、手が空いてから送り直す", () => {
  assert.equal(afterLogin(true, EXPIRED), "wait");
  assert.equal(afterLogin(true, undefined), "wait");
  assert.equal(afterLogin(false, EXPIRED), "send");
  assert.equal(afterLogin(false, "Claude Code がうまく答えられなかった"), "drop");
  assert.equal(afterLogin(false, undefined), "drop");
});
