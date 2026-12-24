// マージの前の CI の確かめ（INF-006、#38）。合否の根拠は PR の先頭の SHA の結果だけ
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { CHECK_NAMES, stateOf, verdict } from "../lib/ci-gate.mjs";
import { judge } from "../lib/guard.mjs";

const HEAD = "a".repeat(40), OLD = "b".repeat(40);
let id = 1;
const run = (name, conclusion = "success", { sha = HEAD, status = "completed", app = "github-actions" } = {}) => ({ id: id++, name, status, conclusion: status === "completed" ? conclusion : null, head_sha: sha, html_url: `https://github.com/x/runs/${id}`, app: { slug: app } });
const green = (...names) => names.map((n) => run(n));
const pr = (files, extra = {}) => ({ number: 1, headSha: HEAD, isDraft: false, files, ...extra });

test("文書だけの PR：選ぶジョブと軽いチェックが先頭の SHA で通れば、マージできる", () => {
  const v = verdict({ pr: pr(["docs/voice.md"]), runs: green("動かすものを選ぶ", "check") });
  assert.equal(v.ok, true, v.problems.join());
  assert.equal(v.sha, HEAD);
});

test("古い SHA の合格は数えない", () => {
  const v = verdict({ pr: pr(["docs/voice.md"]), runs: [run("動かすものを選ぶ", "success", { sha: OLD }), run("check", "success", { sha: OLD })] });
  assert.equal(v.ok, false);
  assert.match(v.problems.join(), /check：結果がない/);
});

test("Rust の PR：Windows が飛ばされた・取り消された・まだ動いている・落ちたなら、マージしない", () => {
  const files = ["app/src-tauri/src/voice.rs"];
  for (const [w, say] of [[run("Windows のインストーラー", "skipped"), "飛ばされた"], [run("Windows のインストーラー", "cancelled"), "取り消された"], [run("Windows のインストーラー", null, { status: "in_progress" }), "まだ動いている"], [run("Windows のインストーラー", "failure"), "落ちた"], [null, "結果がない"]]) {
    const v = verdict({ pr: pr(files), runs: [...green("動かすものを選ぶ", "check"), ...(w ? [w] : [])] });
    assert.equal(v.ok, false, say);
    assert.match(v.problems.join(), new RegExp(`Windows のインストーラー：${say}`));
  }
  assert.equal(verdict({ pr: pr(files), runs: green("動かすものを選ぶ", "check", "Windows のインストーラー") }).ok, true);
});

test("要るものは手元の選び方で決める：PR のワークフローが Windows を飛ばしても、要るものは減らない", () => {
  // nemu-character.md は include_str! で読まれる。PR の側が「軽いチェックだけ」にしていても Windows が要る
  const v = verdict({ pr: pr(["app/src-tauri/src/chat/nemu-character.md"]), runs: [...green("動かすものを選ぶ", "check"), run("Windows のインストーラー", "skipped")] });
  assert.equal(v.ok, false);
  assert.equal(v.need.windows, true);
});

test("やり直した実行は、いちばん新しいものを見る。GitHub Actions 以外の同じ名前は数えない", () => {
  const files = ["app/src/house.ts"];
  const failedThenPassed = [run("フロントエンド", "failure"), run("フロントエンド", "success")];
  assert.equal(verdict({ pr: pr(files), runs: [...green("動かすものを選ぶ", "check"), ...failedThenPassed] }).ok, true);
  const passedThenFailed = [run("フロントエンド", "success"), run("フロントエンド", "failure")];
  assert.equal(verdict({ pr: pr(files), runs: [...green("動かすものを選ぶ", "check"), ...passedThenFailed] }).ok, false);
  const fake = [run("フロントエンド", "success", { app: "someone-else" })];
  assert.equal(verdict({ pr: pr(files), runs: [...green("動かすものを選ぶ", "check"), ...fake] }).ok, false);
});

test("GitHub を読めないときは、合格にしない", () => {
  assert.equal(verdict({ pr: null, runs: [] }).ok, false);
  const v = verdict({ pr: pr(["docs/voice.md"]), runs: null });
  assert.equal(v.ok, false);
  assert.match(v.problems.join(), /読めなかった/);
  // 変わったファイルを読めなければ、全部が要る
  const all = verdict({ pr: pr(null), runs: green("動かすものを選ぶ", "check") });
  assert.equal(all.ok, false);
  assert.equal(all.need.windows, true);
});

test("手元で確かめた SHA が先頭と違う・下書き・検査を変える PR は、マージしない", () => {
  const runs = green("動かすものを選ぶ", "check");
  assert.match(verdict({ pr: pr(["docs/voice.md"]), runs, localHead: OLD }).problems.join(), /先頭.*と違う/);
  assert.match(verdict({ pr: pr(["docs/voice.md"], { isDraft: true }), runs }).problems.join(), /下書き/);
  const gate = verdict({ pr: pr(["tools/dev/ci-plan.mjs"]), runs });
  assert.equal(gate.ok, false);
  assert.match(gate.problems.join(), /検査そのものを変える PR/);
});

test("check run の状態の読み方と、ジョブの名前の対応", () => {
  assert.equal(stateOf(undefined), "missing");
  assert.equal(stateOf({ status: "queued" }), "pending");
  assert.equal(stateOf({ status: "completed", conclusion: "neutral" }), "skipped");
  assert.equal(stateOf({ status: "completed", conclusion: "startup_failure" }), "failed");
  assert.equal(stateOf({ status: "completed", conclusion: "something-new" }), "unknown");
  assert.equal(CHECK_NAMES.core, CHECK_NAMES.windows);
});

test("ジョブの名前は、ワークフローの名前と同じ（名前を変えたら、ここも変える）", async () => {
  const { readFileSync } = await import("node:fs");
  const read = (f) => readFileSync(new URL(`../../../.github/workflows/${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n"); // Windows の作業場所は CRLF
  const build = read("app-build.yml"), check = read("check.yml");
  for (const k of ["plan", "frontend", "server", "windows"]) assert.match(build, new RegExp(`\\n    name: ${CHECK_NAMES[k]}\\n`), k);
  assert.match(check, /\njobs:\n  check:\n    runs-on/, "軽いチェックのジョブは name を付けず、check のまま");
});

test("変わったファイルの一覧が読めない・空・件数が合わないなら、全部のジョブが通っていてもマージしない（#52）", () => {
  const runs = green(...new Set(Object.values(CHECK_NAMES)));
  assert.equal(verdict({ pr: pr(["docs/voice.md"], { count: 1, changedFiles: 1 }), runs }).ok, true);
  assert.match(verdict({ pr: pr(null), runs }).problems.join(), /一覧を読めなかった/);
  assert.match(verdict({ pr: pr([]), runs }).problems.join(), /一覧を読めなかった/);
  const cut = verdict({ pr: pr(["docs/voice.md"], { count: 1, changedFiles: 3001 }), runs });
  assert.equal(cut.ok, false);
  assert.equal(cut.need.windows, true);
  // rename は名前が 2 つでも 1 件
  assert.equal(verdict({ pr: pr(["docs/a.md", "docs/b.md"], { count: 1, changedFiles: 1 }), runs }).ok, true);
});

test("検査・判定・予約・書き先・決まりを変える PR は、どのファイルでも「検査を変える PR」になる（#52）", () => {
  const runs = green(...new Set(Object.values(CHECK_NAMES)));
  const gate = (f) => verdict({ pr: pr([f]), runs }).gate.length === 1;
  const lib = readdirSync(new URL("../lib/", import.meta.url)).map((f) => `tools/dev/lib/${f}`);
  for (const f of [...lib, "tools/dev/lib/new-file.mjs", "tools/dev/new.mjs", "tools/dev/areas.json", "tools/dev/tests/claims.test.mjs", "tools/glossary-check/check.py", "tools/kit/kit.mjs", "tools/kit/kit.lock.json", "tools/discord/channels.json", ".github/workflows/discord.yml", "CLAUDE.md", "AGENTS.md", ".mcp.json",
    ".agents/skills/lab-work/SKILL.md", ".claude/agents/lab-reviewer.md", ".codex/agents/lab-reviewer.toml", "docs/development/CLAIMS.md", "docs/development/ISSUES.md", "docs/development/RECORDS.md", "docs/development/NEW.md"]) assert.ok(gate(f), f);
  for (const f of ["app/src/house.ts", "docs/voice.md", "README.md", "docs/development/FOUNDATION.md", "docs/development/WRITING.md", "tools/dev/map/map.css", "tools/voice/record.py", "docs/records/2026/2026-12-19-0000-x.md"]) assert.ok(!gate(f), f);
});

test("dev.mjs ci が出すマージのコマンドは、フックに止められない（#52）", () => {
  const line = /gh pr merge [^`]+/.exec(readFileSync(new URL("../dev.mjs", import.meta.url), "utf8"))[0];
  const command = line.replace("${n}", "1").replace("${config.repo}", "noriakiumei/NEMU-Lab").replace("${v.sha}", HEAD);
  assert.doesNotMatch(command, /\$\{/);
  assert.equal(judge({ command, branch: "fix/1" }), null);
});
