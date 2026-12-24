import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CI_ONLY, classify, jobs, parseOutput, plan, union } from "../ci-plan.mjs";
import { changedFiles, git } from "../lib/sh.mjs";
import "./tmp.mjs";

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
  assert.equal(on(".github/workflows/app-build.yml"), "light frontend voice server core windows");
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

// INF-006（#38）：選び漏れを防ぐ。P08 への期待表は docs/records/2026/2026-12-17-2243-38-ci-supply.md
const sel = (files) => Object.entries(plan(files)).filter(([, v]) => v).map(([k]) => k).join(" ");
const ALL = "light frontend voice server core windows";
test("変更の種類ごとに、選ぶ検査の期待表どおりになる", () => {
  const table = [
    ["文書のみ", ["docs/voice.md", "README.md"], "light"],
    ["TypeScript のみ", ["app/src/house.ts"], "light frontend"],
    ["Rust のみ", ["app/src-tauri/src/voice.rs"], "light windows"],
    ["声のワーカー（Python）", ["app/src-tauri/voice/irodori_voice.py"], "light voice windows"],
    ["画面のテストも読む、声のワーカー", ["app/src-tauri/voice/patterns.py"], "light frontend voice windows"],
    ["声のワーカーのテスト", ["app/tests/speech_cpp_test.py"], "light frontend voice"],
    ["声のテストが使う numpy の版", ["app/tests/requirements.txt"], "light frontend voice"],
    ["声の道具", ["tools/voice/acting.py"], "light voice"],
    ["中核", ["app/src-tauri/experience/src/db.rs"], "light core windows"],
    ["設定のみ（Tauri）", ["app/src-tauri/tauri.conf.json"], "light windows"],
    ["設定のみ（AI）", [".claude/settings.json", ".codex/hooks.json"], "light"],
    ["同期のみ", ["server/src/index.ts"], "light server"],
    ["LFS のモデル", ["app/public/models/nelka.vrm"], "light frontend windows"],
    ["LFS の設定", [".gitattributes"], "light windows"],
    ["外から取るものの期待値", ["tools/dev/supply.json"], "light windows"],
    ["ビルドのワークフロー", [".github/workflows/app-build.yml"], ALL],
    ["軽いチェックのワークフロー", [".github/workflows/check.yml"], "light"],
    ["複数領域", ["app/src/house.ts", "server/src/index.ts", "docs/voice.md"], "light frontend server"],
    ["Rust が読む人格の文書", ["app/src-tauri/src/chat/nemu-character.md"], "light windows"],
    ["アプリに入れる文書", ["app/public/licenses/LINE-Seed-JP-OFL.txt"], "light frontend"],
    ["未知のパス", ["scripts/new-tool.sh"], ALL],
    ["未知のパス（文書と一緒）", ["docs/voice.md", "Makefile"], ALL],
    ["評価の入力（実際の AI が要るので CI では動かさない）", ["app/evals/cases/a.md"], "light"],
    ["削除と rename の前後（Rust → docs）", ["app/src-tauri/src/old.rs", "docs/old.md"], "light windows"],
    ["変わったものがない", [], "light"],
  ];
  for (const [what, files, want] of table) assert.equal(sel(files), want, what);
});
test("比べる元が分からないときは、黙って減らさず全部を選ぶ", () => {
  assert.equal(sel(null), ALL);
  const c = classify(["scripts/new-tool.sh"]);
  assert.deepEqual(c.unknown, ["scripts/new-tool.sh"]);
  assert.match(c.reason, /分からない/);
});
test("今のリポジトリのファイルは、すべてどこかに分類されている（未知のパスで全部が動き続けない）", () => {
  const top = fileURLToPath(new URL("../../../", import.meta.url));
  const files = (git(["ls-files"], { cwd: top }) ?? "").split("\n").filter(Boolean);
  assert.ok(files.length > 100);
  assert.deepEqual(files.filter((f) => classify([f]).unknown.length), []);
});
test("main の選び方との和：PR の側で選び方を弱めても減らない。main の出力を読めなければ使わない", () => {
  assert.deepEqual(union({ light: true, windows: false }, { light: true, windows: true }), { light: true, windows: true });
  assert.deepEqual(parseOutput("変わったファイル 1 件\nlight=true\nwindows=false\n"), { light: true, windows: false });
  assert.equal(parseOutput("Error: something"), null);
});
test("rename・削除は、前と後の両方の名前を数える。比べる元がなければ null", () => {
  const dir = mkdtempSync(join(tmpdir(), "nemu-plan-"));
  try {
    const g = (...a) => git(a, { cwd: dir });
    g("init", "-q", "-b", "main"); g("config", "user.email", "t@example.com"); g("config", "user.name", "t");
    mkdirSync(join(dir, "app/src-tauri/src"), { recursive: true });
    writeFileSync(join(dir, "app/src-tauri/src/old.rs"), "fn main() {}\n".repeat(20));
    writeFileSync(join(dir, "app/src-tauri/src/gone.rs"), "// gone\n");
    g("add", "-A"); g("commit", "-qm", "a"); const base = g("rev-parse", "HEAD");
    mkdirSync(join(dir, "docs"));
    g("mv", "app/src-tauri/src/old.rs", "docs/old.md"); g("rm", "-q", "app/src-tauri/src/gone.rs"); g("commit", "-qm", "b");
    const files = changedFiles({ base, head: "HEAD", cwd: dir });
    assert.deepEqual(files.sort(), ["app/src-tauri/src/gone.rs", "app/src-tauri/src/old.rs", "docs/old.md"]);
    assert.equal(plan(files).windows, true);
    assert.equal(changedFiles({ base: "no-such-ref", head: "HEAD", cwd: dir }), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("ビルドのワークフローは、どの PR でも選ぶジョブを動かし、main の選び方と和を取る", () => {
  const top = fileURLToPath(new URL("../../../", import.meta.url)), wf = readFileSync(join(top, ".github/workflows/app-build.yml"), "utf8").replace(/\r\n/g, "\n"); // Windows の作業場所は CRLF
  const on = /\non:\n([\s\S]*?)\n\S/.exec(wf)[1], pr = /pull_request:\n([\s\S]*?)(?=\n  \S)/.exec(on)[1];
  assert.doesNotMatch(pr, /paths/, "paths で絞ると、選び方とずれて要る検査が動かない");
  assert.match(wf, /ci-plan\.mjs --base HEAD\^1 --also/);
  assert.match(wf, /concurrency:[\s\S]*cancel-in-progress: true/);
});
test("CI だけで確かめるもの（手元の test --all の「未検証」）が書いてある", () => {
  assert.ok(CI_ONLY.length >= 3);
  assert.ok(jobs.light.local.some(([, c]) => c.includes("supply.mjs pointers")));
  assert.ok(jobs.windows.local.some(([, c]) => c.includes("supply.mjs models")));
});
