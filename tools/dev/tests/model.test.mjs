// node --test "tools/dev/tests/*.test.mjs"
import assert from "node:assert/strict";
import { test } from "node:test";
import { areasOf, config, parseConfig } from "../lib/config.mjs";
import { bodyDeps, build, byTurn, cycles } from "../lib/model.mjs";
import { BASE, HANG_MS, LIMIT, check } from "./perf.mjs";

const REPO = config.repo, NOW = Date.parse("2026-12-20T00:00:00Z");
const issue = (number, o = {}) => ({ number, title: `t${number}`, state: "OPEN", stateReason: null, body: "- [ ] 動く", labels: ["機能", "領域:画面"], blockedBy: [], createdAt: "", updatedAt: "", ...o });
const on = (...n) => n.map((number) => ({ number, repo: REPO }));
const make = (issues, claims, others) => {
  const r = build({ issues, claims, others }, config, NOW);
  return { ...r, at: (n) => r.issues.find((i) => i.n === n), codes: r.problems.map((p) => `${p.code}:${p.n}`) };
};

test("本文の依存を読む。コード・コメントの中は数えず、外のリポジトリは分ける", () => {
  assert.deepEqual(bodyDeps("Depends on #5, #6、#7\n`Depends on #8`\n<!-- Depends on #9 -->\n```\nDepends on #10\n```", REPO), { numbers: [5, 6, 7], external: [] });
  assert.deepEqual(bodyDeps(`Depends on https://github.com/a/b/issues/3\ndepends on a/c#4\nDepends on ${REPO}#2`, REPO), { numbers: [2], external: ["a/b#3", "a/c#4"] });
});
test("依存先が開いていれば待ち、完了で閉じれば着手できる。逆依存も出る", () => {
  let r = make([issue(1), issue(2, { blockedBy: on(1) })]);
  assert.equal(r.at(2).status, "wait");
  assert.deepEqual(r.at(1).blocks, [2]);
  r = make([issue(1, { state: "CLOSED", stateReason: "COMPLETED" }), issue(2, { blockedBy: on(1) })]);
  assert.equal(r.at(2).status, "ready");
});
test("対応しないで閉じた依存先は、終わったことにせず知らせる", () => {
  const r = make([issue(1, { state: "CLOSED", stateReason: "NOT_PLANNED" }), issue(2, { blockedBy: on(1) })]);
  assert.equal(r.at(2).status, "wait");
  assert.ok(r.codes.includes("dead:2"));
});
test("存在しない依存先を見つけ、着手できることにしない。マージ済みの PR なら通す", () => {
  let r = make([issue(2, { blockedBy: on(99) })]);
  assert.ok(r.codes.includes("missing:2"));
  assert.equal(r.at(2).status, "wait");
  r = make([issue(2, { blockedBy: on(99) })], {}, { 99: { type: "PullRequest", state: "MERGED" } });
  assert.equal(r.at(2).status, "ready");
  assert.ok(!r.codes.includes("missing:2"));
});
test("循環依存を見つける（2 件・3 件・自分自身・親子をまたぐもの）", () => {
  assert.ok(make([issue(1, { blockedBy: on(2) }), issue(2, { blockedBy: on(1) })]).codes.includes("cycle:1"));
  assert.ok(make([issue(3, { blockedBy: on(4) }), issue(4, { blockedBy: on(5) }), issue(5, { blockedBy: on(3) })]).codes.includes("cycle:3"));
  assert.ok(make([issue(6, { blockedBy: on(6) })]).codes.includes("cycle:6"));
  // 8 は 7 の子で、9 を待つ。9 は 7 を待つ → 7 は 8 が、8 は 9 が、9 は 7 が終わるのを待つ
  assert.ok(make([issue(7), issue(8, { parent: 7, blockedBy: on(9) }), issue(9, { blockedBy: on(7) })]).codes.includes("cycle:7"));
  assert.ok(!make([issue(1), issue(2, { blockedBy: on(1) }), issue(3, { blockedBy: on(1, 2) })]).codes.some((c) => c.startsWith("cycle")));
});
test("親が待つものは子も待つ。親が自分の子に依存していても、兄弟は止まらない", () => {
  let r = make([issue(1), issue(2, { blockedBy: on(1) }), issue(3, { parent: 2 })]);
  assert.equal(r.at(3).status, "wait");
  r = make([issue(2, { blockedBy: on(3) }), issue(3, { parent: 2 }), issue(4, { parent: 2 })]);
  assert.equal(r.at(4).status, "ready");
  assert.equal(r.at(2).status, "epic");
});
test("着手・中断・古い着手。コミットがあれば動いているとみなす", () => {
  const claim = { issue: 1, ai: "codex", branch: "fix/1", state: "active", at: "2026-12-10T00:00:00Z" };
  let r = make([issue(1)], { 1: claim });
  assert.equal(r.at(1).status, "wip");
  assert.ok(r.codes.includes("stale:1"));
  // 古い着手は知らせるだけ。予約は残り、ほかの AI は start できない（引き取りは resume --take だけ。#35）
  assert.equal(r.at(1).canStart, false);
  assert.equal(r.at(1).claim.ai, "codex");
  r = make([issue(1)], { 1: { ...claim, lastCommit: "2026-12-19T00:00:00Z" } });
  assert.ok(!r.codes.includes("stale:1"));
  r = make([issue(1)], { 1: { ...claim, state: "paused" } });
  assert.equal(r.at(1).status, "paused");
  assert.ok(!r.codes.includes("stale:1"));
});
test("多くを止めているもの・優先のものを先に並べる", () => {
  const r = make([issue(1), issue(2), issue(3, { blockedBy: on(2) }), issue(4, { blockedBy: on(3) }), issue(5, { labels: ["不具合", "優先:高"] })]);
  assert.equal(r.at(2).impact, 2);
  assert.deepEqual(r.issues.filter((i) => i.status === "ready").sort(byTurn).map((i) => i.n), [5, 2, 1]);
});
test("3,000 件の長い鎖でも、あふれずに終わる", () => {
  const t = performance.now();
  const r = make(Array.from({ length: 3000 }, (_, k) => issue(k + 1, { blockedBy: k ? on(k) : [] })));
  assert.equal(r.at(1).impact, 2999);
  assert.ok(performance.now() - t < HANG_MS, `${performance.now() - t} ms`);
});
test("循環の検査は、つながった別の組を混ぜない", () => {
  const g = { a: ["b"], b: ["a", "c"], c: ["d"], d: ["c"] };
  assert.deepEqual(cycles(Object.keys(g), (n) => g[n]).map((c) => c.sort()).sort(), [["a", "b"], ["c", "d"]]);
});
test("開発領域は 1 件足すだけで、ラベルと絞り込みに出る。重なりと色の抜けは止める", () => {
  const c = parseConfig(JSON.stringify({ repo: REPO, labels: [], areas: [{ key: "vr", name: "VR", color: "112233", paths: ["app/vr/"] }] }));
  assert.deepEqual(areasOf(["app/vr/a.ts"], c).map((a) => a.name), ["VR"]);
  const r = build({ issues: [issue(1, { labels: ["機能", "領域:VR"] })] }, c, NOW);
  assert.deepEqual(r.issues[0].areas, ["vr"]);
  assert.throws(() => parseConfig(JSON.stringify({ areas: [{ key: "a", name: "A", color: "red" }] })));
  assert.throws(() => parseConfig(JSON.stringify({ areas: [{ key: "a", name: "A", color: "112233" }, { key: "a", name: "B", color: "112233" }] })));
});
test("速さの測定（perf.mjs --check）：形ごとに 10 倍遅い退行を見つけ、1 回だけ遅い・PC ごと遅いのでは落ちない", () => {
  // times：決まった計算を 10 ms としたとき、ふだんの何倍かかるか（回ごと）。pc：PC そのものの遅さ
  const at = (times, pc = 1) => { const k = {}; return check({ runs: times.length, ref: () => 10 * pc, run: (_, shape) => ({ ms: BASE[shape] * 10 * pc * times[(k[shape] = (k[shape] ?? -1) + 1)] }) }); };
  assert.ok(at([50, 1]).every((r) => r.ok), "ほかの処理に割り込まれた回");
  assert.ok(at([1, 1], 20).every((r) => r.ok), "PC ごと遅い");
  assert.ok(at([10, 50]).every((r) => !r.ok), "どの回も 10 倍遅い");
  assert.ok(LIMIT < 10);
  assert.ok(HANG_MS >= 30_000, "ふつうのテストの上限は、PC の重さで届かない大きさ");
});
