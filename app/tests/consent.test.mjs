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
const { readyToAgree, consentText, copilotSeenNote, copilotWindowsNote } = await vite.ssrLoadModule("/src/consent.ts");

test("同意して接続は、送るデータと料金の 2 つにチェックするまで押せない", () => {
  assert.equal(readyToAgree({ read: true, cost: true }), true);
  assert.equal(readyToAgree({ read: false, cost: true }), false);
  assert.equal(readyToAgree({ read: true, cost: false }), false);
});

test("同意していないときは、AI につないでいないと出す", () => {
  assert.match(consentText({ ai: false, at: 0 }), /つないでいません/);
  assert.match(consentText({ ai: true, at: 0 }), /同意しました/);
});

test("Copilot キーが押されたのを見るまでは、ないかもしれないと出す", () => {
  assert.notEqual(copilotSeenNote({ available: true, seen: false, replace: false }), "");
  assert.equal(copilotSeenNote({ available: true, seen: true, replace: false }), "");
});

test("セットアップに、注意書きと「すべてに同意する」と 2 つの確認がある", () => {
  const html = readFileSync(new URL("../settings.html", import.meta.url), "utf8");
  assert.match(html, /トークン（利用量）を消費/);
  assert.match(html, /利用料金が発生する場合があります/);
  for (const id of ["all", "read", "cost"]) assert.match(html, new RegExp(`id="setup-check-${id}"`));
  // 言質の要らない確認（Copilot キー・取り消せること）は、チェックにしない（#664）
  for (const id of ["copilot", "revoke"]) assert.doesNotMatch(html, new RegExp(`id="setup-check-${id}"`));
  assert.match(html, /いつでも取り消せます/);
  assert.match(html, /同意して接続/);
});

test("Windows の設定を書きかえられなかったら、動いているあいだだけ置き換えていると出す", () => {
  assert.equal(copilotWindowsNote({ available: true, seen: true, replace: true, windowsError: null }), "");
  assert.match(copilotWindowsNote({ available: true, seen: true, replace: true, windowsError: "アクセスが拒否されました" }), /動いているあいだだけ/);
  assert.equal(copilotWindowsNote({ available: true, seen: true, replace: false, windowsError: "x" }), "");
});

test("インストーラーにも、同じ注意書きと確認がある", () => {
  const hooks = readFileSync(new URL("../src-tauri/windows/hooks.nsh", import.meta.url), "utf8");
  assert.match(hooks, /トークン（利用量）を消費/);
  assert.match(hooks, /利用料金が発生する場合があります/);
  for (const text of ["すべてに同意する", "接続先と、送るデータの種類を読んだ", "料金がかかる場合があることを理解した", "いつでも取り消せます", "同意して接続"]) {
    assert.ok(hooks.includes(text), `hooks.nsh に「${text}」がない`);
  }
  for (const text of ["Copilot キーを NEMU. の入力に置き換えることを理解した", "同意はいつでも設定から取り消せることを理解した"]) {
    assert.ok(!hooks.includes(text), `hooks.nsh に「${text}」が残っている`);
  }
});

test("アプリを起動したときには、セットアップを出さない（同意はインストーラーで確かめる）", () => {
  const source = readFileSync(new URL("../src/consent.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /needsSetup/);
  // セットアップを開くのは、設定の「AI との接続」のボタンだけ
  assert.equal(source.match(/showSetup\(/g)?.length, 1, "設定のボタンのほかにも showSetup を呼んでいる");
});
