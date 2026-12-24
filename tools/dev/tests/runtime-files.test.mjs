// 「実行に効く文書」の一覧の漏れを見つける（INF-004、#36）。
// アプリのコードが中に取り込む・読む .md・.txt は、すべて runtime-files.mjs の一覧に入っていなければならない。
import assert from "node:assert/strict";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { isRuntimeFile, runtimeReason } from "../lib/runtime-files.mjs";
import { git } from "../lib/sh.mjs";

const top = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

test("include_str!・?raw で読む .md・.txt は、一覧に入っている", () => {
  const hits = (git(["grep", "-n", "-I", "-E", String.raw`include_(str|bytes)!\(\s*"[^"]+\.(md|txt)"|from\s+["'][^"']+\.(md|txt)\?raw["']`, "--", "app", "server"], { cwd: top, quiet: true }) ?? "").split("\n").filter(Boolean);
  assert.ok(hits.length >= 1, "今は nemu-character.md を include_str! で読んでいる。見つからなければ、探し方が古い");
  for (const h of hits) {
    const [file] = h.split(":");
    const name = /["']([^"']+\.(?:md|txt))(?:\?raw)?["']/.exec(h)[1];
    const path = posix.normalize(posix.join(posix.dirname(file), name));
    assert.ok(isRuntimeFile(path), `${path}（${file} が読む）が runtime-files.mjs にない`);
  }
});

test("一覧のものには理由があり、ふつうの文書は入らない", () => {
  assert.match(runtimeReason("app/src-tauri/src/chat/nemu-character.md"), /人格/);
  for (const f of ["docs/voice.md", "README.md", "app/README.md", "docs/development/FOUNDATION.md", "docs/records/README.md"]) assert.equal(isRuntimeFile(f), false, f);
});
