// マージの前の CI の確かめ（INF-006、#38）。合否の根拠は PR の先頭の SHA の結果だけ
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { CHECK_NAMES, advanced, linkedIssues, linkedNumbers, stateOf, verdict as judgeAll } from "../lib/ci-gate.mjs";
import { judge } from "../lib/guard.mjs";
import { config } from "../lib/config.mjs";
import { CHECK_STEPS, CHECK_WORKFLOWS } from "../local.mjs";
import { load } from "../lib/github.mjs";
import { git } from "../lib/sh.mjs";
import { fakeGitHub } from "./fake-github.mjs";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./tmp.mjs";

const HEAD = "a".repeat(40), OLD = "b".repeat(40);
let id = 1;
const run = (name, conclusion = "success", { sha = HEAD, status = "completed", app = "github-actions", suite = 1 } = {}) => ({ id: id++, name, status, conclusion: status === "completed" ? conclusion : null, head_sha: sha, html_url: `https://github.com/x/runs/${id}`, app: app && { slug: app }, suite });
const green = (...names) => names.map((n) => run(n));
/** この PR の、決まったワークフローの実行。suite 1 は check.yml */
const flow = (extra = {}) => ({ suite: 1, path: ".github/workflows/check.yml", event: "pull_request", prs: [1], createdAt: "2026-12-24T00:00:00Z", ...extra });
const still = () => ({ commits: 0, files: [] });
const RULES = { names: { light: "check" }, workflows: {}, steps: {} };
const verdict = (o) => judgeAll({ workflows: [flow()], moved: still, rules: RULES, ...o });
/** NEMU-Lab の本物の設定（local.mjs）で見る。check のほかは app-build.yml の実行にする */
const APP_BUILD = ".github/workflows/app-build.yml";
const real = ({ runs, ...o }) => verdict({ rules: undefined, workflows: [flow(), flow({ suite: 2, path: APP_BUILD })], runs: runs && runs.map((r) => (r.name === "check" ? r : { ...r, suite: 2 })), ...o });
const pr = (files, extra = {}) => ({ number: 1, headSha: HEAD, isDraft: false, files, ...extra });

test("文書だけの PR：選ぶジョブと軽いチェックが先頭の SHA で通れば、マージできる", () => {
  const v = real({ pr: pr(["docs/voice.md"]), runs: green("動かすものを選ぶ", "check") });
  assert.equal(v.ok, true, v.problems.join());
  assert.equal(v.sha, HEAD);
});

test("古い SHA の合格は数えない", () => {
  const v = real({ pr: pr(["docs/voice.md"]), runs: [run("動かすものを選ぶ", "success", { sha: OLD }), run("check", "success", { sha: OLD })] });
  assert.equal(v.ok, false);
  assert.match(v.problems.join(), /check：結果がない/);
});

test("Rust の PR：Windows が飛ばされた・取り消された・まだ動いている・落ちたなら、マージしない", () => {
  const files = ["app/src-tauri/src/voice.rs"];
  for (const [w, say] of [[run("Windows のインストーラー", "skipped"), "飛ばされた"], [run("Windows のインストーラー", "cancelled"), "取り消された"], [run("Windows のインストーラー", null, { status: "in_progress" }), "まだ動いている"], [run("Windows のインストーラー", "failure"), "落ちた"], [null, "結果がない"]]) {
    const v = real({ pr: pr(files), runs: [...green("動かすものを選ぶ", "check"), ...(w ? [w] : [])] });
    assert.equal(v.ok, false, say);
    assert.match(v.problems.join(), new RegExp(`Windows のインストーラー：${say}`));
  }
  assert.equal(real({ pr: pr(files), runs: green("動かすものを選ぶ", "check", "Windows のインストーラー") }).ok, true);
});

test("要るものは手元の選び方で決める：PR のワークフローが Windows を飛ばしても、要るものは減らない", () => {
  // nemu-character.md は include_str! で読まれる。PR の側が「軽いチェックだけ」にしていても Windows が要る
  const v = real({ pr: pr(["app/src-tauri/src/chat/nemu-character.md"]), runs: [...green("動かすものを選ぶ", "check"), run("Windows のインストーラー", "skipped")] });
  assert.equal(v.ok, false);
  assert.equal(v.need.windows, true);
});

test("やり直した実行は、いちばん新しいものを見る。GitHub Actions 以外の同じ名前は数えない", () => {
  const files = ["app/src/house.ts"];
  const failedThenPassed = [run("フロントエンド", "failure"), run("フロントエンド", "success")];
  assert.equal(real({ pr: pr(files), runs: [...green("動かすものを選ぶ", "check"), ...failedThenPassed] }).ok, true);
  const passedThenFailed = [run("フロントエンド", "success"), run("フロントエンド", "failure")];
  assert.equal(real({ pr: pr(files), runs: [...green("動かすものを選ぶ", "check"), ...passedThenFailed] }).ok, false);
  const fake = [run("フロントエンド", "success", { app: "someone-else" })];
  assert.equal(real({ pr: pr(files), runs: [...green("動かすものを選ぶ", "check"), ...fake] }).ok, false);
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

test("下書きの PR：残りが Windows だけのときに限り、下書きを外してよいと言う。マージしてよいとは言わない", () => {
  const files = ["app/src-tauri/src/voice.rs"], skipped = () => run("Windows のインストーラー", "skipped");
  const judge1 = (runs, extra = {}, o = {}) => real({ pr: pr(files, { isDraft: true, ...extra }), runs, ...o });
  const good = judge1([...green("動かすものを選ぶ", "check"), skipped()]);
  assert.deepEqual([good.ready, good.ok], [true, false], good.problems.join());
  assert.equal(judge1([run("動かすものを選ぶ"), run("check", "failure"), skipped()]).ready, false, "ほかの検査が落ちている");
  assert.equal(judge1([run("動かすものを選ぶ"), run("check", null, { status: "in_progress" }), skipped()]).ready, false, "ほかの検査がまだ動いている");
  assert.equal(judge1([...green("動かすものを選ぶ", "check"), run("Windows のインストーラー", "failure")]).ready, false, "同じ中身で Windows が落ちている");
  assert.equal(judge1([...green("動かすものを選ぶ", "check"), skipped()], {}, { issues: null }).ready, false, "Issue を読めない");
  assert.equal(judge1([...green("動かすものを選ぶ", "check"), skipped()], {}, { moved: () => ({ commits: 1, files }) }).ready, false, "main と重なった");
  assert.equal(judge1(null).ready, false, "CI を読めない");
  // 下書きを外した直後は、前の「飛ばされた」が残っている。新しい結果が出るまで合格にしない
  const after = real({ pr: pr(files), runs: [...green("動かすものを選ぶ", "check"), skipped()] });
  assert.deepEqual([after.ready, after.ok], [false, false]);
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

test("検査ごとのワークフローとステップの名前は、本物のワークフローにある。中核の検査が飛んでいれば、Windows が通っていても止める（#53）", () => {
  for (const f of new Set(Object.values(CHECK_WORKFLOWS))) assert.ok(existsSync(new URL(`../../../${f}`, import.meta.url)), f);
  assert.deepEqual(Object.keys(CHECK_NAMES).filter((k) => !CHECK_WORKFLOWS[k]), ["light"], "check.yml で動くのは軽いチェックだけ");
  const build = readFileSync(new URL(`../../../${APP_BUILD}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  for (const s of Object.values(CHECK_STEPS)) assert.ok(build.includes(`\n      - name: ${s}\n`), s);
  const w = run(CHECK_NAMES.windows), o = { pr: pr(["app/src-tauri/experience/src/db.rs"]), runs: [...green("動かすものを選ぶ", "check"), w] };
  const steps = (conclusion) => ({ [w.id]: [{ name: CHECK_STEPS.core, conclusion }] });
  assert.equal(real({ ...o, steps: steps("success") }).ok, true, real({ ...o, steps: steps("success") }).problems.join());
  assert.match(real({ ...o, steps: steps("skipped") }).problems.join(), /中核のテストと clippy」：飛ばされた/);
  assert.match(real(o).problems.join(), /結果を読めない/);
  // 声のワーカーのテストも同じ（フロントエンドのジョブの中のステップ。#72）
  assert.equal(CHECK_NAMES.voice, CHECK_NAMES.frontend);
  const f = run(CHECK_NAMES.frontend), v = (conclusion) => real({ pr: pr(["app/tests/speech_cpp_test.py"]), runs: [...green("動かすものを選ぶ", "check"), f], steps: { [f.id]: [{ name: CHECK_STEPS.voice, conclusion }] } });
  assert.equal(v("success").ok, true, v("success").problems.join());
  assert.match(v("skipped").problems.join(), /声のワーカーのテスト」：飛ばされた/);
  // 同じ名前でも、check.yml の実行にある「Windows のインストーラー」は採らない
  assert.match(real({ ...o, steps: steps("success"), workflows: [flow(), flow({ suite: 2 })] }).problems.join(), /決まったワークフローのものではない/);
});

test("変わったファイルの一覧が読めない・空・件数が合わないなら、全部のジョブが通っていてもマージしない（#52）", () => {
  const runs = green("check");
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
    ".agents/skills/lab-work/SKILL.md", ".claude/agents/lab-reviewer.md", ".codex/agents/lab-reviewer.toml", "docs/development/CLAIMS.md", "docs/development/ISSUES.md", "docs/development/RECORDS.md", "docs/development/NEW.md", "app/tests/run_voice.py", "app/tests/requirements.txt"]) assert.ok(gate(f), f);
  for (const f of ["app/src/house.ts", "app/tests/speech_cpp_test.py", "docs/voice.md", "README.md", "docs/development/FOUNDATION.md", "docs/development/WRITING.md", "tools/dev/map/map.css", "tools/voice/record.py", "docs/records/2026/2026-12-19-0000-x.md"]) assert.ok(!gate(f), f);
});

test("dev.mjs ci が出すマージのコマンドは、フックに止められない（#52）", () => {
  const line = /gh pr merge [^`]+/.exec(readFileSync(new URL("../dev.mjs", import.meta.url), "utf8"))[0];
  const command = line.replace("${n}", "1").replace("${config.repo}", "noriakiumei/NEMU-Lab").replace("${v.sha}", HEAD);
  assert.doesNotMatch(command, /\$\{/);
  assert.equal(judge({ command, branch: "fix/1" }), null);
});

test("別のワークフロー・push・手動の実行・別の PR・App の分からない結果は、同じ名前でも採らない（NEMU-Lab#53）", () => {
  const files = ["docs/voice.md"], ok = (o) => verdict({ pr: pr(files), runs: green("check"), ...o });
  assert.equal(ok({}).ok, true);
  for (const bad of [{ path: ".github/workflows/other.yml" }, { event: "push" }, { event: "workflow_dispatch" }, { prs: [2] }, { prs: [] }, { prs: undefined }]) {
    const v = ok({ workflows: [flow(bad)] });
    assert.equal(v.ok, false, JSON.stringify(bad));
    assert.match(v.problems.join(), /決まったワークフローのものではない/);
  }
  assert.equal(ok({ workflows: [] }).ok, false, "出所が見つからない");
  assert.equal(ok({ workflows: null }).ok, false, "出所を読めない");
  for (const app of [null, undefined, "someone-else"]) assert.equal(ok({ runs: [{ ...run("check"), app: app === undefined ? { slug: null } : app && { slug: app } }] }).ok, false);
  // 採れないものがあとから来ても、正しい合格を隠さない。正しい不合格を、採れない合格で隠さない
  const mixed = [flow(), flow({ suite: 2, event: "push" })];
  assert.equal(ok({ runs: [run("check"), run("check", "failure", { suite: 2 })], workflows: mixed }).ok, true);
  assert.equal(ok({ runs: [run("check", "failure"), run("check", "success", { suite: 2 })], workflows: mixed }).ok, false);
});

test("ジョブの中のステップで動く検査は、ステップが飛んでいれば合格にしない（NEMU-Lab#53）", () => {
  const rules = { ...RULES, steps: { light: "中核のテスト" } }, r = run("check");
  const v = (steps) => verdict({ pr: pr(["docs/voice.md"]), runs: [r], rules, steps });
  assert.equal(v({ [r.id]: [{ name: "中核のテスト", conclusion: "success" }] }).ok, true);
  assert.match(v({ [r.id]: [{ name: "中核のテスト", conclusion: "skipped" }] }).problems.join(), /中核のテスト」：飛ばされた/);
  for (const steps of [{}, null, { [r.id]: null }, { [r.id]: [] }]) assert.match(v(steps).problems.join(), /結果を読めない/);
});

test("CI のあとに main が進んだ：同じファイルか共通の境目が変われば止め、重ならなければ知らせるだけ（NEMU-Lab#53）", () => {
  const go = (m) => verdict({ pr: pr(["docs/voice.md"]), runs: green("check"), moved: m });
  const far = go(() => ({ commits: 2, files: ["docs/other.md"] }));
  assert.equal(far.ok, true);
  assert.match(far.notes.join(), /main が 2 件進んだ/);
  assert.match(go(() => ({ commits: 1, files: ["docs/voice.md"] })).problems.join(), /main を取り込み/);
  assert.match(go(() => null).problems.join(), /確かめられなかった/);
  // 違うファイルでも、同じ約束を変えていれば止める
  const same = verdict({ pr: pr(["tools/dev/lib/model.mjs"]), runs: green("check"), moved: () => ({ commits: 1, files: ["tools/dev/lib/github.mjs"] }) });
  assert.match(same.problems.join(), /共通の境目/);
  let asked;
  go((at) => { asked = at; return still(); });
  assert.equal(asked, "2026-12-24T00:00:00Z", "実行が作られた時刻で比べる");
});

test("PR に結びつく Issue の前提が崩れていれば、CI が通っていてもマージできると言わない（NEMU-Lab#53）", () => {
  const repo = config.repo, done = { state: "CLOSED", stateReason: "COMPLETED" }, on1 = { blockedBy: [{ number: 1, repo }] };
  assert.deepEqual(linkedNumbers({ branch: "fix/2-x", repo, closing: [{ number: 2, repo }, { number: 3, repo }, { number: 9, repo: "someone/other" }] }), [2, 3]);
  assert.deepEqual(linkedNumbers({ branch: "docs/typo", repo }), []);
  const go = (issues, numbers = [2]) => {
    const claims = { 2: { schemaVersion: 2, issue: 2, generation: 1, ownerId: "x", ai: "claude", branch: "fix/2", state: "active", at: "2026-12-24T00:00:00Z" } };
    const data = load({ client: fakeGitHub({ issues, claims }), cacheDir: mkdtempSync(join(tmpdir(), "nemu-ci-")), migrated: {} });
    return verdict({ pr: pr(["docs/voice.md"]), runs: green("check"), issues: linkedIssues(numbers, data) });
  };
  assert.equal(go([{ number: 1, ...done }, { number: 2, ...on1 }]).ok, true, "自分の予約では止めない");
  const back = go([{ number: 1, stateReason: "REOPENED" }, { number: 2, ...on1 }]);
  assert.equal(back.ok, false);
  assert.match(back.problems.join(), /結びつく Issue #2：.*#1/);
  assert.equal(go([{ number: 2, state: "CLOSED", stateReason: "NOT_PLANNED" }]).ok, false);
  assert.match(go([{ number: 2, ...done }]).notes.join(), /もう完了/);
  assert.match(go([{ number: 2 }], [2026]).notes.join(), /Issue はない/);
  // Issue のない PR は今までどおり。読めなければ止める
  assert.equal(verdict({ pr: pr(["docs/voice.md"]), runs: green("check"), issues: [] }).ok, true);
  assert.equal(verdict({ pr: pr(["docs/voice.md"]), runs: green("check"), issues: null }).ok, false);
});

test("古い日時のコミットを CI のあとに push しても、main が進んだと分かる（NEMU-Lab#53）", () => {
  const cwd = mkdtempSync(join(tmpdir(), "nemu-adv-")), g = (...a) => git(["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...a], { cwd });
  const put = (file) => { writeFileSync(join(cwd, file), file); g("add", "-A"); g("commit", "-q", "--date=2020-01-01T00:00:00Z", "-m", file); return g("rev-parse", "HEAD"); };
  g("init", "-q", "-b", "main");
  const one = put("a.md"), two = put("plan.md"), row = (at, before, after) => ({ at, before, after });
  const activity = [row("2026-12-24T10:10:00Z", one, two), row("2026-12-24T09:00:00Z", "0".repeat(40), one)];
  assert.deepEqual(advanced({ at: "2026-12-24T10:05:00Z", activity, to: "main", cwd }), { commits: 1, files: ["plan.md"] });
  assert.deepEqual(advanced({ at: "2026-12-24T10:11:00Z", activity, to: "main", cwd }), { commits: 0, files: [] });
  // 巻き戻しでも、中身が違えば気づく
  assert.deepEqual(advanced({ at: "2026-12-24T10:11:00Z", activity, to: one, cwd }), { commits: 1, files: ["plan.md"] });
  // 記録がない・CI の時刻までさかのぼれない・その SHA が手元にないなら、分からない
  assert.equal(advanced({ at: "2026-12-24T10:05:00Z", activity: [], to: "main", cwd }), null);
  assert.equal(advanced({ at: "2026-12-24T08:00:00Z", activity, to: "main", cwd }), null);
  assert.equal(advanced({ at: "2026-12-24T10:05:00Z", activity: [row("2026-12-24T09:00:00Z", one, "f".repeat(40))], to: "main", cwd }), null);
});
