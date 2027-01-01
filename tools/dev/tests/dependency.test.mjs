// 依存の判定の回帰試験（INF-002、#34）。架空の Issue だけを使う。
// T01〜T11 は依頼の番号。前の model.mjs（0d4b1b4）で落ちたものは、記録 docs/records/2026/ の INF-002 に書いた。
import assert from "node:assert/strict";
import { test } from "node:test";
import { config } from "../lib/config.mjs";
import { build, components, judge, lifecycleOf } from "../lib/model.mjs";
import { brief } from "../lib/report.mjs";

const REPO = config.repo, NOW = Date.parse("2026-12-20T00:00:00Z");
const issue = (number, o = {}) => ({ number, title: `t${number}`, state: "OPEN", stateReason: null, body: "- [ ] 動く", labels: ["機能", "領域:画面"], blockedBy: [], updatedAt: "2026-12-01T00:00:00Z", ...o });
const on = (...n) => n.map((number) => ({ number, repo: REPO }));
const done = { state: "CLOSED", stateReason: "COMPLETED" };
const make = (issues, more = {}) => {
  const r = build({ issues, ...more }, config, NOW);
  return { ...r, at: (n) => r.issues.find((i) => i.n === n), codes: r.problems.map((p) => `${p.code}:${p.n}`) };
};
const blocked = (i) => { assert.equal(i.canStart, false, `#${i.n} は着手できないはず`); assert.equal(i.canAutoStart, false); };

test("T01 存在しない依存先は、着手できない", () => {
  const r = make([issue(2, { blockedBy: on(99) })]);
  blocked(r.at(2));
  assert.equal(r.at(2).status, "wait");
  assert.ok(r.at(2).reasonCodes.includes("dependency-missing"));
  assert.ok(r.codes.includes("missing:2"));
});

test("T02 中止（対応しない）・重複で閉じた依存先は、終わったことにしない", () => {
  for (const stateReason of ["NOT_PLANNED", "DUPLICATE"]) {
    const r = make([issue(1, { state: "CLOSED", stateReason }), issue(2, { blockedBy: on(1) })]);
    blocked(r.at(2));
    assert.ok(r.at(2).reasonCodes.includes("dependency-dropped"));
    assert.ok(r.codes.includes("dead:2"));
  }
  assert.equal(make([issue(1, { state: "CLOSED", stateReason: "DUPLICATE" })]).at(1).status, "dropped");
});

test("T03 作業中に前提が欠けたら、作業中とブロックを同時に出す", () => {
  const claim = { issue: 2, ai: "codex", branch: "fix/2", state: "active", at: "2026-12-19T00:00:00Z" };
  const r = make([issue(1), issue(2, { blockedBy: on(1) })], { claims: { 2: claim } });
  const i = r.at(2);
  assert.equal(i.status, "wip");
  assert.equal(i.work, "active");
  assert.equal(i.readiness, "waiting");
  assert.equal(i.canMerge, false);
  assert.ok(r.codes.includes("early:2"));
  // 中断中も同じ
  const p = make([issue(1), issue(2, { blockedBy: on(1) })], { claims: { 2: { ...claim, state: "paused" } } }).at(2);
  assert.deepEqual([p.status, p.work, p.readiness], ["paused", "paused", "waiting"]);
});

test("T04 自己依存", () => {
  const r = make([issue(1, { blockedBy: on(1) })]);
  blocked(r.at(1));
  assert.ok(r.at(1).reasonCodes.includes("dependency-self"));
  assert.ok(r.codes.includes("cycle:1"));
  assert.equal(r.at(1).impact, 0);
});

test("T05 複数 Issue の循環", () => {
  const r = make([issue(3, { blockedBy: on(4) }), issue(4, { blockedBy: on(5) }), issue(5, { blockedBy: on(3) })]);
  for (const n of [3, 4, 5]) { blocked(r.at(n)); assert.ok(r.at(n).reasonCodes.includes("cycle")); assert.deepEqual(r.at(n).conflicts.find((c) => c.kind === "cycle").members, [3, 4, 5]); }
  assert.equal(r.problems.filter((p) => p.code === "cycle").length, 1);
});

test("T06 不具合ラベルだけ（領域なし）でも、前提がそろえば着手できる。知らせは出す", () => {
  const r = make([issue(1, { labels: ["不具合"] })]);
  assert.equal(r.at(1).canStart, true);
  assert.equal(r.at(1).canAutoStart, true);
  assert.ok(r.at(1).reasonCodes.includes("no-area"));
  assert.ok(r.codes.includes("labels:1"));
});

test("T07 ラベルなしで前提が未完なら、待ち。種類がないので自律でも選ばない", () => {
  const r = make([issue(1), issue(2, { labels: [], blockedBy: on(1) })]);
  blocked(r.at(2));
  assert.equal(r.at(2).status, "wait");
  const alone = make([issue(2, { labels: [] })]).at(2);
  assert.equal(alone.canStart, true);
  assert.equal(alone.canAutoStart, false);
});

test("T08 完了で閉じた中間の先で、前提が開き直された（監査 A-1）", () => {
  // 1 は開き直された。2 は 1 を待って閉じた。3 は 2 を待つ
  const r = make([issue(1, { stateReason: "REOPENED" }), issue(2, { ...done, blockedBy: on(1) }), issue(3, { blockedBy: on(2) })]);
  const i = r.at(3);
  blocked(i);
  assert.equal(i.status, "wait");
  assert.deepEqual(i.waitingFor, [1]);
  assert.deepEqual(i.blockingPaths, [[3, 2, 1]]);
  assert.ok(i.reasonCodes.includes("dependency-behind-closed"));
  assert.ok(r.codes.includes("reopened:2") && r.codes.includes("behind-closed:3"));
  assert.equal(r.at(1).impact, 1);
  // 2 段の閉じた中間でも
  const deep = make([issue(1), issue(2, { ...done, blockedBy: on(1) }), issue(5, { ...done, blockedBy: on(2) }), issue(3, { blockedBy: on(5) })]).at(3);
  assert.deepEqual(deep.blockingPaths, [[3, 5, 2, 1]]);
});

test("T09 完了条件がないと、人には着手できると見せるが、自律では着手しない", () => {
  const r = make([issue(1, { body: "やること" })]);
  assert.equal(r.at(1).status, "ready");
  assert.equal(r.at(1).canStart, true);
  assert.equal(r.at(1).canAutoStart, false);
  assert.ok(r.at(1).reasonCodes.includes("no-done-when"));
  // 要相談・用語は完了条件が要らないが、自律では着手しない
  const ask = make([issue(2, { body: "", labels: ["用語", "領域:画面"] })]).at(2);
  assert.ok(!ask.reasonCodes.includes("no-done-when"));
  assert.equal(ask.canAutoStart, false);
});

test("T10 CLOSED だが完了の理由が不明な依存先は、確認待ちにする", () => {
  for (const stateReason of [null, "REOPENED", "SOMETHING_NEW"]) {
    const r = make([issue(1, { state: "CLOSED", stateReason }), issue(2, { blockedBy: on(1) })]);
    blocked(r.at(2));
    assert.ok(r.at(2).reasonCodes.includes("dependency-unconfirmed"), String(stateReason));
    assert.ok(r.codes.includes("unconfirmed:2"));
    assert.equal(r.at(1).lifecycle, "closed-unknown");
  }
  assert.equal(lifecycleOf("CLOSED", "COMPLETED"), "completed");
});

test("T11 親が取れていないと、親の前提が分からないので着手できない", () => {
  const r = make([issue(2, { parent: 50 })]);
  const i = r.at(2);
  blocked(i);
  assert.equal(i.readiness, "unknown");
  assert.equal(i.dataQuality, "partial");
  assert.ok(i.reasonCodes.includes("parent-unavailable"));
  assert.ok(r.codes.includes("parent-missing:2"));
  // 親が取れれば、親の前提を継ぐ
  const ok = make([issue(50, { blockedBy: on(51) }), issue(51), issue(2, { parent: 50 })]).at(2);
  assert.deepEqual(ok.waitingFor, [51]);
  assert.ok(ok.reasonCodes.includes("dependency-inherited"));
});

test("複数の依存の一部だけ完了なら待ち、全部そろえば自動で着手できるに戻る", () => {
  let r = make([issue(1, done), issue(2), issue(3, { blockedBy: on(1, 2) })]);
  assert.deepEqual(r.at(3).waitingFor, [2]);
  r = make([issue(1, done), issue(2, done), issue(3, { blockedBy: on(1, 2) })]);
  assert.equal(r.at(3).status, "ready");
  assert.equal(r.at(3).canAutoStart, true);
});

test("推奨の順・関連・本文の古い Depends on は、必須の依存にしない（監査 A-2）", () => {
  const r = make([issue(1), issue(2, { body: "- [ ] 動く\n推奨の順：#1 のあと。関連 #1\nDepends on #1" })]);
  const i = r.at(2);
  assert.equal(i.status, "ready");
  assert.deepEqual(i.waitingFor, []);
  assert.deepEqual(i.bodyDeps, [1]);
  assert.equal(i.canStart, true);
  assert.equal(i.canAutoStart, false);
  assert.ok(r.codes.includes("body-deps:2"));
  // 照合済みにした本文は知らせず、本文を変えても依存には戻らない
  const m = make([issue(1), issue(2, { body: "- [ ] 動く\nDepends on #1" })], { migrated: { 2: ["#1"] } }).at(2);
  assert.deepEqual([m.bodyDeps, m.canAutoStart, m.waitingFor], [[], true, []]);
  const again = make([issue(1), issue(2, { body: "- [ ] 動く\nDepends on #1, #7" })], { migrated: { 2: ["#1"] } }).at(2);
  assert.deepEqual([again.bodyDeps, again.waitingFor], [[7], []]);
  // GitHub の依存と本文が同じなら、知らせない
  assert.deepEqual(make([issue(1), issue(2, { body: "- [ ] x\nDepends on #1", blockedBy: on(1) })]).at(2).bodyDeps, []);
});

test("親子の混合循環・不正な親子", () => {
  // 8 は 7 の子で 9 を待つ。9 は 7 を待つ
  const r = make([issue(7), issue(8, { parent: 7, blockedBy: on(9) }), issue(9, { blockedBy: on(7) })]);
  assert.ok(r.codes.includes("cycle:7"));
  blocked(r.at(9));
  // 子が親を待つ（親は子を待つ）
  assert.ok(make([issue(1), issue(2, { parent: 1, blockedBy: on(1) })]).codes.includes("cycle:1"));
  // 親子が輪になっている（壊れたデータ）
  const loop = make([issue(1, { parent: 2 }), issue(2, { parent: 1 })]);
  assert.ok(loop.codes.includes("parent-cycle:1"));
  blocked(loop.at(1));
  // 親が子孫を待っても、子に自己依存は生まれない。兄弟は止まらない
  const fam = make([issue(2, { blockedBy: on(4) }), issue(3, { parent: 2 }), issue(4, { parent: 3 }), issue(5, { parent: 2 })]);
  assert.deepEqual(fam.at(4).allDeps, []);
  assert.equal(fam.at(5).status, "ready");
  assert.ok(!fam.codes.some((c) => c.startsWith("cycle")));
});

test("別のリポジトリの同じ番号を混ぜない", () => {
  const r = make([issue(1, done), issue(2, { blockedBy: [{ number: 1, repo: "someone/other" }] }), issue(3, { parent: { number: 1, repo: "someone/other" } })]);
  assert.deepEqual(r.at(2).deps, []);
  assert.deepEqual(r.at(2).waitingOutside, ["someone/other#1"]);
  blocked(r.at(2));
  assert.equal(r.at(3).parent, null);
  assert.ok(r.at(3).reasonCodes.includes("parent-other-repo"));
  assert.deepEqual(r.at(1).children, []);
  // リポジトリ名の大文字・小文字は同じものとみなす
  assert.deepEqual(make([issue(1), issue(2, { blockedBy: [{ number: 1, repo: REPO.toUpperCase() }] })]).at(2).waitingFor, [1]);
});

test("同じ辺の重複は 1 本に数える", () => {
  const r = make([issue(1), issue(2, { blockedBy: [...on(1), ...on(1)] })]);
  assert.deepEqual(r.at(2).deps, [1]);
  assert.deepEqual(r.at(1).blocks, [2]);
  assert.equal(r.at(1).impact, 1);
});

test("空の一覧でも動く", () => {
  const r = make([]);
  assert.deepEqual([r.issues, r.problems], [[], []]);
  assert.match(brief({ ...r, prs: [], claims: {} }), /開いている Issue はない/);
});

test("取得が不完全なら、関係のあるものだけ止め、予約が読めなければ全部止める", () => {
  // #9 の依存先の状態が取れなかった。#8 は関係がない
  let r = make([issue(8), issue(9, { blockedBy: on(5) })], { others: { 5: { type: "Unknown", why: "network" } }, quality: { gaps: [{ what: "依存先 #5", kind: "network" }] } });
  assert.equal(r.at(8).canStart, true);
  blocked(r.at(9));
  assert.equal(r.at(9).dataQuality, "partial");
  assert.ok(r.codes.includes("unknown:9"));
  // 予約が読めない
  r = make([issue(8)], { quality: { gaps: [{ what: "着手の予約", kind: "permission", blocksAll: true }] } });
  blocked(r.at(8));
  assert.equal(r.at(8).dataQuality, "unknown");
  assert.equal(r.at(8).readiness, "unknown");
  // 取り切れていない Issue
  r = make([issue(1, { ...done, partial: ["blockedBy"] }), issue(2, { blockedBy: on(1) })]);
  blocked(r.at(2));
  assert.ok(r.at(2).reasonCodes.includes("dependency-unknown"));
});

test("読む途中で依存先の状態が変わったら、決めない", () => {
  const r = make([issue(1, done), issue(2, { blockedBy: [{ number: 1, repo: REPO, state: "OPEN" }] })]);
  blocked(r.at(2));
  assert.ok(r.at(2).reasonCodes.includes("dependency-inconsistent"));
  // 同じ番号が 2 回来たら、新しいほうを使う
  const twice = make([issue(1, { updatedAt: "2026-12-01T00:00:00Z" }), issue(1, { ...done, updatedAt: "2026-12-02T00:00:00Z" }), issue(2, { blockedBy: on(1) })]);
  assert.equal(twice.at(2).status, "ready");
});

test("前提が開き直されたり、依存が変わったら、逆依存も数え直す", () => {
  const base = [issue(2, { blockedBy: on(1) }), issue(3, { blockedBy: on(2) })];
  let r = make([issue(1, done), ...base.map((i) => ({ ...i, ...(i.number === 2 ? done : {}) }))]);
  assert.equal(r.at(3).status, "ready");
  r = make([issue(1), ...base.map((i) => ({ ...i, ...(i.number === 2 ? done : {}) }))]);
  assert.equal(r.at(3).status, "wait");
  assert.equal(r.at(1).impact, 1);
  // 依存を外したら、もう待たない（本文に古い記述があっても）
  r = make([issue(1), issue(2, { body: "- [ ] x\nDepends on #1" })]);
  assert.equal(r.at(2).status, "ready");
  assert.equal(r.at(1).impact, 0);
});

test("親・祖先の Blocked by が取り切れていなければ、子も着手できない（NEMU-Lab#57）", () => {
  const r = make([issue(1, { partial: ["blockedBy"] }), issue(2, { parent: 1 }), issue(3, { parent: 2 }), issue(4), issue(5, { parent: 4 })]);
  for (const n of [2, 3]) {
    blocked(r.at(n));
    assert.ok(r.at(n).reasonCodes.includes("parent-partial"));
    assert.equal(r.at(n).dataQuality, "partial");
  }
  assert.equal(r.at(5).canStart, true, "関係のない親の子は続けられる");
  // 判定に要らない欄（ラベルなど）だけなら、子は止めない
  assert.equal(make([issue(1, { partial: ["labels"] }), issue(2, { parent: 1 })]).at(2).canStart, true);
});

test("完了で閉じた中間の親が取れない・取り切れていないなら、その先を待つ Issue は着手できない（NEMU-Lab#57）", () => {
  for (const issues of [
    [issue(2, { ...done, parent: 77 })],
    [issue(1, { ...done, partial: ["blockedBy"] }), issue(2, { ...done, parent: 1 })],
  ]) {
    const r = make([...issues, issue(3, { blockedBy: on(2) })]);
    blocked(r.at(3));
    assert.ok(r.at(3).reasonCodes.includes("dependency-unknown"));
  }
  assert.equal(make([issue(1, done), issue(2, { ...done, parent: 1 }), issue(3, { blockedBy: on(2) })]).at(3).canStart, true);
});

test("マージ前の確認：前提がそろわなければマージできない。自分の予約では止めない", () => {
  const claim = { issue: 2, ai: "claude", branch: "fix/2", state: "active", at: "2026-12-19T00:00:00Z" };
  let r = make([issue(1, done), issue(2)], { claims: { 2: claim } });
  assert.equal(r.at(2).canMerge, true);
  assert.equal(r.at(2).canStart, false);
  r = make([issue(1, { stateReason: "REOPENED" }), issue(2, { blockedBy: on(1) })], { claims: { 2: claim } });
  assert.equal(r.at(2).canMerge, false);
  const j = judge({ ...r, at: "x", basis: { schema: 2 } }, 2);
  for (const k of ["lifecycle", "work", "readiness", "dataQuality", "blockingIssues", "blockingPaths", "conflicts", "canStart", "canMerge", "reasonCodes", "at", "basis"]) assert.ok(k in j, k);
  assert.deepEqual(j.conflicts, [{ kind: "claim", ai: "claude", branch: "fix/2", state: "active" }]);
});

test("status の「着手できる」と、共通の判定（canStart）が一致する", () => {
  const r = make([issue(1), issue(2, { blockedBy: on(1) }), issue(3, { body: "x" }), issue(4, { parent: 77 }), issue(5, { labels: ["要相談"] })]);
  const ready = r.issues.filter((i) => i.status === "ready").map((i) => i.n);
  assert.deepEqual(ready, r.issues.filter((i) => i.canStart).map((i) => i.n));
  const text = brief({ ...r, prs: [], claims: {} });
  assert.match(text, /#3 t3［自律では選ばない：完了条件/);
  assert.match(text, /#4 t4 ← .*親の Issue が取れていない/);
});

test("強連結成分は、行き止まりの側から出る", () => {
  const g = { a: ["b"], b: ["c"], c: ["b"], d: [] };
  assert.deepEqual(components(["a", "d"], (n) => g[n]).map((c) => c.sort()), [["b", "c"], ["a"], ["d"]]);
});

test("5,000 件の架空のグラフ（ふつう・閉じた長い鎖・同じ鎖を多くが待つ）でも、終わって答えが合う", async () => {
  const { HANG_MS, measure } = await import("./perf.mjs");
  for (const shape of ["random", "chain", "fan"]) {
    const m = measure(5000, shape);
    assert.ok(m.ms < HANG_MS, `${shape}: ${m.ms} ms`);
    if (shape === "chain") {
      const top = m.out.issues.find((i) => i.n === 5000);
      assert.equal(top.status, "wait");
      assert.ok(top.blockingPaths[0].length <= 51, "道筋は長くても 50 件ほどで切る");
      assert.deepEqual(top.waitingFor, [1]);
    }
  }
});
