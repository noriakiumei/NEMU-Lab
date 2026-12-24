// 重さ・試験の結果・完了の判定・Skills の写し・使い方の集計
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { jobs, plan } from "../ci-plan.mjs";
import { claimed, criteria, judgeDone, reviewed } from "../lib/done.mjs";
import { LEVELS, countLines, levelOf } from "../lib/level.mjs";
import { SOURCE, drift, front, list, sync } from "../lib/skills.mjs";
import { choose, digest, execute, resultOf, settle } from "../lib/test-run.mjs";
import { counter } from "../lib/usage.mjs";
import "./tmp.mjs";

const top = fileURLToPath(new URL("../../../", import.meta.url));

test("重さ：小さな直しは軽く、壊すと戻しにくいところは 1 行でも重くする", () => {
  const key = (files, lines) => levelOf(files, { lines }).key;
  assert.equal(key(["docs/voice.md"], 500), "light");
  assert.equal(key(["app/src/house.ts"], 10), "light");
  assert.equal(key(["app/src/house.ts"], 200), "standard");
  assert.equal(key(["app/src/house.ts"], null), "standard", "行数が分からなければ軽くしない");
  assert.equal(key(["app/src/voice.ts"], 5), "standard", "共通の境目の小さな変更は、重くしない");
  assert.equal(key(["app/src/voice.ts"], 100), "deep");
  for (const f of ["app/src-tauri/experience/src/db.rs", "server/migrations/1.sql", "app/src-tauri/capabilities/main.json", "server/src/index.ts", "tools/dev/lib/guard.mjs", ".claude/settings.json"]) assert.equal(key([f], 1), "deep", f);
  assert.equal(key(null), "standard");
  assert.deepEqual(Object.values(LEVELS).map((l) => [l.effort, l.review]), [["low", false], ["medium", false], ["high", true]]);
  assert.equal(countLines("3\t2\tapp/a.ts\n-\t-\ta.png\n90\t0\tdocs/records/2026/x.md\n"), 5);
});

test("試験の結果：異常終了・起動の失敗・途中の変化を、通ったことにしない（#55）", () => {
  const run = (r) => execute("x", { cwd: ".", spawn: () => r });
  assert.equal(run({ status: 0, signal: null }).status, "passed");
  assert.match(run({ status: null, signal: "SIGKILL" }).why, /SIGKILL/);
  assert.equal(run({ status: null, signal: "SIGKILL" }).status, "failed");
  assert.equal(run({ status: null, signal: null, error: { code: "ENOENT" } }).status, "failed");
  const s = (...l) => resultOf(l.map((status) => ({ status })));
  assert.deepEqual([s("passed"), s("passed", "skipped"), s("skipped"), s("passed", "failed"), s()], ["passed", "partial", "skipped", "failed", "skipped"]);
  const a = { tree: "t1", head: "h1" };
  assert.equal(settle("passed", a, { ...a }), "passed");
  assert.equal(settle("passed", a, { tree: "t2", head: "h1" }), "unknown");
  assert.equal(settle("passed", a, { tree: "t1", head: "h2" }), "unknown");
  assert.equal(settle("passed", { tree: null, head: "h" }, { tree: null, head: "h" }), "unknown");
  assert.equal(settle("failed", a, { tree: "t2", head: "h1" }), "failed");
});

test("--only の知らない名前・空・--all との同時の指定は止める（#55）", () => {
  const j = { light: {}, frontend: {} };
  assert.deepEqual(choose({ only: "light", want: {}, jobs: j }).names, ["light"]);
  assert.deepEqual(choose({ want: { light: true }, jobs: j }).names, ["light"]);
  assert.deepEqual(choose({ all: true, jobs: j }).names, ["light", "frontend"]);
  for (const o of [{ only: "lihgt" }, { only: "" }, { only: "light", all: true }]) assert.ok(choose({ want: {}, jobs: j, ...o }).error, JSON.stringify(o));
});

test("落ちたログは、落ちた印のまわりと終わりだけにする", () => {
  const log = [...Array(400).fill("✔ 通った"), "✖ 落ちた試験", "  AssertionError: 1 !== 2", ...Array(200).fill("✔ 通った"), "# fail 1"].join("\n"), out = digest(log);
  assert.match(out, /✖ 落ちた試験\n {2}AssertionError/);
  assert.match(out, /# fail 1$/);
  assert.ok(out.split("\n").length <= 61);
});

const base = (over = {}) => ({
  f: { key: "issue-1", dirty: [], changed: ["app/src/house.ts"] }, jobs, want: plan(["app/src/house.ts"]), level: levelOf(["app/src/house.ts"], { lines: 99 }),
  tests: [{ job: "light", result: "passed", changed: [] }, { job: "frontend", result: "passed", changed: [] }], recordErrors: [], recordText: "- 受け入れ条件：2/2", review: null, issue: { n: 1, criteria: ["あ", "い"] }, ...over,
});
const bad = (over) => { const v = judgeDone(base(over)); return v.ok ? null : v.rows.filter((r) => r.state === "no").map((r) => r.name).join(); };

test("完了の判定：そろえば通り、1 つでも欠ければ理由を出す", () => {
  assert.equal(bad({}), null);
  assert.deepEqual(judgeDone(base()).human, ["あ", "い"], "申告どおりでも、中身は確かめるものとして出す");
  assert.equal(bad({ f: { ...base().f, key: null } }), "作業のブランチ");
  assert.equal(bad({ f: { ...base().f, changed: [] } }), "変更");
  assert.equal(bad({ f: { ...base().f, dirty: ["a"] } }), "コミット");
  assert.equal(bad({ recordErrors: ["ない"] }), "開発記録");
  for (const t of [{ result: "failed" }, { result: "partial", changed: [] }, { result: "unknown", changed: [] }, { result: "passed", changed: ["app/src/a.ts"] }, { result: "passed", changed: null }]) assert.equal(bad({ tests: [base().tests[0], { job: "frontend", ...t }] }), "試験：フロントエンド", JSON.stringify(t));
  assert.equal(bad({ tests: [base().tests[0]] }), "試験：フロントエンド");
  assert.equal(bad({ recordText: "" }), "受け入れ条件");
  const light = judgeDone(base({ recordText: "", level: levelOf(["app/src/house.ts"], { lines: 3 }) }));
  assert.deepEqual([light.ok, light.human], [true, ["あ", "い"]], "軽い作業には、記録の申告を求めない");
  assert.equal(bad({ recordText: "", issue: { n: 1, criteria: [], unread: true } }), "受け入れ条件");
  for (const recordText of ["受け入れ条件：2/5", "受け入れ条件：0/0"]) assert.equal(bad({ recordText, issue: { n: 1, criteria: [], unread: true } }), "受け入れ条件", recordText);
  assert.match(judgeDone(base({ issue: { n: 1, criteria: [] } })).human.join(), /見つからない/);
  assert.match(judgeDone(base({ issue: { n: 1, criteria: [], unread: true } })).human.join(), /読めなかった/);
  assert.equal(bad({ recordText: "- 受け入れ条件：1/2" }), "受け入れ条件");
  assert.equal(bad({ recordText: "- 受け入れ条件：3/3" }), "受け入れ条件");
  assert.equal(bad({ issue: null, issueError: "つながらない" }), "受け入れ条件");
  assert.equal(bad({ issue: null, recordText: "" }), null, "Issue のない作業に、受け入れ条件を求めない");
});

test("完了の判定：Windows の試験は CI に任せてよいが、落ちたら通さない。重い作業だけ独立レビューを求める", () => {
  const files = ["app/src-tauri/src/voice.rs"], w = { want: plan(files), tests: [base().tests[0]] };
  const v = judgeDone(base(w));
  assert.equal(v.ok, true);
  assert.equal(v.rows.find((r) => /Windows/.test(r.name)).state, "ci");
  assert.match(bad({ ...w, tests: [base().tests[0], { job: "windows", result: "failed" }] }), /Windows/);
  const deep = { level: levelOf(["server/src/index.ts"], { lines: 1 }) };
  assert.equal(bad(deep), "独立レビュー");
  assert.equal(bad({ ...deep, review: { changed: [] } }), "独立レビュー", "差分を作っただけでは通さない");
  assert.equal(bad({ ...deep, review: { changed: [] }, recordText: "- 受け入れ条件：2/2\n- 独立レビュー：lab-reviewer、指摘 2 件、2 件直した" }), null);
});

test("Issue の条件と、記録の申告を読む", () => {
  assert.deepEqual(criteria("## 受け入れ条件\n\n- [ ] 一\n- [x] 二\n\n## 完了条件\n\n- [ ] 三").list, ["一", "二"]);
  assert.deepEqual(criteria("### 完了条件\r\n\r\n- [ ] 三\r\n").list, ["三"]);
  assert.deepEqual(criteria("## 受け入れ条件\n\n### A\n* [ ] 一\n### B\n- [ ] 二\n## 次\n- [ ] 外").list, ["一", "二"]);
  assert.deepEqual(criteria("## 完了条件\n- ふつうの行").list, ["ふつうの行"]);
  assert.deepEqual(criteria("## 完了条件\n\n全部動くこと"), { list: [], unread: true });
  assert.deepEqual(criteria("## 完了条件\n1. 一\n2. 二").list, ["一", "二"]);
  assert.deepEqual(criteria("## 完了条件\n- [x] 一\n- 二").list, ["一", "二"], "印のない行を落として、全部済んだことにしない");
  for (const t of ["**受け入れ条件**\n- [ ] 一", "受け入れ条件：\n- [ ] 一"]) assert.deepEqual(criteria(t).list, ["一"], t);
  assert.equal(criteria("## 受け入れ条件\n\n## 次").unread, true, "空の見出しを、条件なしにしない");
  assert.deepEqual(criteria("なし"), { list: [], unread: false });
  for (const t of ["- 独立レビュー：未実施", "- 独立レビュー：未実施（前回の指摘 2 件は別件）", "- 独立レビュー：していない（時間がない）", "- 独立レビュー：\n- 指摘 2 件", "- 独立レビュー：（誰が）、指摘 <数> 件"]) assert.equal(reviewed(t), false, t);
  for (const t of ["- 独立レビュー：lab-reviewer、指摘 3 件、すべて直した", "独立レビュー：別のセッション、指摘なし", "- **独立レビュー**：Codex、指摘は 2 件"]) assert.equal(reviewed(t), true, t);
  assert.deepEqual(claimed("x\n- 受け入れ条件：5 / 6（残り：実機）"), { met: 5, of: 6 });
});

test("Skills：正本と写しが同じ。頭に name と description があり、短い", () => {
  assert.deepEqual(drift(top).filter((x) => x.why !== "正本がない"), [], "node tools/dev/dev.mjs skills で写す");
  const names = list(top);
  assert.ok(names.length >= 3);
  let always = 0;
  for (const n of names) {
    const text = readFileSync(join(top, SOURCE, n, "SKILL.md"), "utf8").replace(/\r\n/g, "\n"), f = front(text);
    assert.equal(f?.name, n);
    assert.ok(f.description?.length > 20 && f.description.length <= 200, `${n}: description は 200 字まで`);
    assert.ok(Buffer.byteLength(text) <= 4096, `${n}: 4 KB まで`);
    assert.doesNotMatch(text, /opus|sonnet|haiku|gpt-|fable/i, `${n}: モデルの名前を書かない`);
    always += Buffer.byteLength(f.name + f.description);
  }
  assert.ok(always <= 2048, "毎回読まれる分（名前と説明）は、合わせて 2 KB まで");
});

test("Skills を写す：足りない写しを作り、正本のない写しは消さずに知らせる", () => {
  const dir = mkdtempSync(join(tmpdir(), "nemu-skills-"));
  try {
    for (const [d, n] of [[".agents/skills", "a"], [".claude/skills", "mine"]]) { mkdirSync(join(dir, d, n), { recursive: true }); writeFileSync(join(dir, d, n, "SKILL.md"), n); }
    assert.deepEqual(sync(dir).map((c) => c.name).sort(), ["a", "mine"]);
    assert.deepEqual(list(dir, ".claude/skills"), ["a", "mine"]);
    assert.deepEqual(drift(dir), [{ name: "mine", why: "正本がない" }]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("レビューの係は、書き換える道具を持たない。深さは high、モデルは決めない", () => {
  const claude = readFileSync(join(top, ".claude/agents/lab-reviewer.md"), "utf8"), f = front(claude);
  assert.equal(f.tools, "Read, Grep, Glob");
  assert.equal(f.effort, "high");
  assert.equal(f.model, undefined);
  const codex = readFileSync(join(top, ".codex/agents/lab-reviewer.toml"), "utf8").replace(/\r\n/g, "\n");
  assert.match(codex, /^model_reasoning_effort = "high"$/m);
  assert.doesNotMatch(codex, /^model = /m);
  // 2 つの係への指示は同じ文
  const body = claude.replace(/\r\n/g, "\n").split("\n---\n")[1].trim();
  assert.equal(/developer_instructions = """\n([\s\S]*?)\n"""/.exec(codex)[1].trim(), body);
});

test("使い方の集計：同じ応答を 2 回数えない。ほかのフォルダのセッションは数えない", () => {
  const u = (id, read, out) => ({ type: "assistant", timestamp: "2026-12-19T00:00:00Z", cwd: "C:\\x\\NEMU-Lab", message: { id, usage: { input_tokens: 1, cache_creation_input_tokens: 9, cache_read_input_tokens: read, output_tokens: out } } });
  const c = counter(/\/NEMU-Lab(\/|$)/);
  for (const l of [u("a", 100, 1), u("a", 100, 5), u("b", 200, 5)]) c.add(l);
  assert.deepEqual(c.total(), { ai: "claude", at: "2026-12-19T00:00:00Z", sub: false, replies: 2, start: 110, peak: 210, fresh: 20, read: 300, out: 10, toolKB: 0 });
  const other = counter(/\/Other$/);
  other.add(u("a", 1, 1));
  assert.equal(other.total(), null);
});
test("使ったトークン：子（subagent）だけの記録は、親のセッションと分ける", () => {
  const u = (id, isSidechain) => ({ type: "assistant", isSidechain, cwd: "/x/NEMU-Lab", message: { id, usage: { input_tokens: 5, cache_read_input_tokens: 10 } } });
  const run = (...l) => { const c = counter(/\/NEMU-Lab$/); l.forEach((x) => c.add(x)); return c.total(); };
  assert.deepEqual([run(u("a", true)).sub, run(u("a", true)).start], [true, 15]);
  assert.equal(run(u("a", false), u("b", true)).sub, false);
});
