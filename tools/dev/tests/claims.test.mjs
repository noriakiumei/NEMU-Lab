// 着手の予約の試験（INF-003、#35）。模擬の refs（fake-refs.mjs）と一時的なフォルダだけを使い、本物の予約には触れない。
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Conflict, claimsWith, continues, currentSession, dropToken, keepOrStop, loadToken, owns, parseClaim, saveToken, dropOwnToken } from "../lib/claims.mjs";
import { config } from "../lib/config.mjs";
import { load } from "../lib/github.mjs";
import { fakeGitHub } from "./fake-github.mjs";
import { fakeRefs, network } from "./fake-refs.mjs";
import "./tmp.mjs";

const base = { issue: 35, branch: "fix/35", base: "abc", scope: ["tools/dev/lib/claims.mjs"] };
const setup = () => {
  const g = fakeRefs();
  const pc = (name, hooks) => { const io = g.client(name, hooks); return { ...claimsWith(io), io }; };
  return { g, pc };
};
const token = (c) => ({ issue: c.issue, generation: c.generation, ownerId: c.ownerId, sha: c.sha, branch: c.branch });
const noDelete = (g) => assert.ok(!g.log.some((l) => l.startsWith("DELETE")), "予約の ref を消していない");

test("同じ Issue を 2 者が同時に取ると、片方だけが通る（作るときも、終了から取り直すときも）", () => {
  const { g, pc } = setup();
  const a = pc("a");
  let fromA;
  // B が ref を作る直前に、A が取り終える
  const b = pc("b", { before: (m, p) => { if (m === "POST" && p === "git/refs" && !fromA) fromA = a.take({ ...base, ai: "claude" }); } });
  assert.throws(() => b.take({ ...base, ai: "codex" }), Conflict);
  assert.equal(g.message(35).ownerId, fromA.ownerId);

  a.end(a.read(35));
  // 終了から取り直す：2 者とも「終了」を読んでから書く
  let second;
  const c = pc("c"), d = pc("d", { before: (m, p) => { if (m === "PATCH" && !second) second = c.take({ ...base, ai: "claude" }); } });
  assert.throws(() => d.take({ ...base, ai: "codex" }), Conflict);
  assert.equal(g.message(35).ownerId, second.ownerId);
  assert.equal(g.message(35).generation, 2);
  noDelete(g);
});

test("違う Issue は、同時に取れる", () => {
  const { g, pc } = setup();
  const a = pc("a"), b = pc("b");
  a.take({ ...base, ai: "claude" });
  b.take({ ...base, issue: 36, branch: "fix/36", ai: "codex" });
  assert.equal(g.message(35).ai, "claude");
  assert.equal(g.message(36).ai, "codex");
});

test("取った直後に止まった：予約は作業中のまま残り、時間がたっても消えない。理由を付けた引き取りだけで動く", () => {
  const { g, pc } = setup();
  const a = pc("a"), b = pc("b");
  a.take({ ...base, ai: "claude" }); // ここで止まり、控えも worktree もない
  const c = b.read(35);
  assert.equal(c.state, "active");
  assert.equal(owns(c, null).ok, false);
  assert.throws(() => b.take({ ...base, ai: "codex" }), /すでに claude が着手/);
  // 古い着手の扱い（3 日）は status の知らせだけ。判定のほうは model.test.mjs
  const after = b.takeover(c, { ai: "codex", reason: "止まっていると確かめた" });
  assert.equal(after.generation, 2);
  assert.notEqual(after.ownerId, c.ownerId);
  assert.equal(g.message(35).reason, "止まっていると確かめた");
  noDelete(g);
});

test("worktree が作れずに start が止まったら、自分の予約だけを「終了」にする", async () => {
  const { g, pc } = setup();
  const a = pc("a");
  await assert.rejects(a.begin({ ...base, ai: "claude" }, () => { throw new Error("worktree を作れない"); }), /worktree を作れない\n自分の予約は「終了」にした/);
  assert.equal(g.message(35).state, "done");
  assert.equal(a.take({ ...base, ai: "claude" }).generation, 2);
  noDelete(g);
});

test("start の途中でほかの誰かが予約を書いたら、片づけでもその予約に触らない", async () => {
  const { g, pc } = setup();
  const a = pc("a"), b = pc("b");
  await assert.rejects(a.begin({ ...base, ai: "claude" }, (mine) => { b.takeover(b.read(35), { ai: "codex", reason: "止まっていた" }); throw new Error("worktree を作れない"); }), /ほかの誰かが書き換えていたので、触っていない/);
  assert.equal(g.message(35).ai, "codex");
  assert.equal(g.message(35).state, "active");
  noDelete(g);
});

test("応答だけが届かなかった：読み直して、書けていれば成功にする", () => {
  for (const method of ["POST", "PATCH"]) {
    const { g, pc } = setup();
    let first = true;
    const a = pc("a", { after: (m, p) => { if (m === method && p.startsWith("git/refs") && first) { first = false; throw network(); } } });
    if (method === "PATCH") { first = false; a.take({ ...base, ai: "claude" }); first = true; }
    const c = method === "POST" ? a.take({ ...base, ai: "claude" }) : a.update(a.read(35), { next: "続き" });
    assert.equal(g.refs.get("refs/claims/issue-35"), c.sha, method);
  }
});

test("通信が切れて書けなかった：読み直して、変わっていなければそう言う。読み直せなければ「分からない」で止まる", () => {
  const { g, pc } = setup();
  let mode = null;
  const a = pc("a", { before: (m, p) => {
    if (mode === "write" && m === "PATCH") throw network();
    if (mode === "all" && (m === "PATCH" || m === "GET")) throw network();
  } });
  const c = a.take({ ...base, ai: "claude" });
  mode = "write";
  assert.throws(() => a.update(c, { next: "x" }), /書けなかった。予約は読んだときのまま/);
  assert.equal(g.refs.get("refs/claims/issue-35"), c.sha);
  mode = "all";
  assert.throws(() => a.update(c, { next: "x" }), /結果が分からない/);
});

test("引き取られたあと、古い担当の finish・pause は止まり、新しい予約は残る", () => {
  const { g, pc } = setup();
  const a = pc("a"), b = pc("b");
  const old = a.take({ ...base, ai: "claude" }), mine = token(old);
  const now = b.takeover(b.read(35), { ai: "codex", reason: "止まっていた" });
  assert.match(owns(a.read(35), mine).why, /引き取られている/);
  assert.throws(() => a.end(old), /ほかの誰かが書き換えた/); // 遅れて届いた古い終わり
  assert.throws(() => a.update(old, { state: "paused" }), Conflict); // 移管のあとの古い更新
  assert.equal(g.refs.get("refs/claims/issue-35"), now.sha);
  assert.equal(owns(b.read(35), token(now)).ok, true);
  noDelete(g);
});

test("前の版の道具が自分のあとに書いた（世代を進めない引き取り）ことも、SHA の違いで見つける", () => {
  const { g, pc } = setup();
  const a = pc("a");
  const c = a.take({ ...base, ai: "claude" });
  // 前の版の update：中身を広げて ai と at だけを替え、ownerId と世代はそのまま
  a.write(35, c.sha, { ...c, ai: "codex" });
  assert.match(owns(a.read(35), token(c)).why, /自分が最後に書いたあとに/);
});

test("競合した引き取りは、片方だけが通る", () => {
  const { g, pc } = setup();
  const a = pc("a");
  a.update(a.take({ ...base, ai: "claude" }), { state: "paused" });
  let won;
  const b = pc("b"), c = pc("c", { before: (m) => { if (m === "PATCH" && !won) won = b.takeover(b.read(35), { ai: "claude" }); } });
  const read = c.read(35);
  assert.throws(() => c.takeover(read, { ai: "codex" }), Conflict);
  assert.equal(g.message(35).ownerId, won.ownerId);
  assert.equal(g.message(35).generation, 2);
});

test("終わった予約は、世代を進めて取り直す。古い控えでは何もできない", () => {
  const { g, pc } = setup();
  const a = pc("a");
  const first = a.take({ ...base, ai: "claude" }), ended = a.end(first);
  assert.equal(ended.state, "done");
  assert.equal(owns(a.read(35), token(ended)).ok, false);
  const again = a.take({ ...base, ai: "codex" });
  assert.equal(again.generation, 2);
  assert.equal(g.commits.get(again.sha).parents[0], ended.sha); // 終了の続きとして書いた
  assert.throws(() => a.end(ended), Conflict);
  noDelete(g);
});

test("読めない予約・新しすぎる形は、作業中として扱い、書き換えない", () => {
  const { g, pc } = setup();
  const a = pc("a");
  for (const text of ["壊れた", JSON.stringify({ issue: 35, schemaVersion: 9, generation: 1, ownerId: "x", state: "active" }), JSON.stringify({ issue: 35, schemaVersion: 2, state: "weird", generation: 1, ownerId: "x" })]) {
    g.put(35, text);
    const c = a.read(35);
    assert.equal(c.unreadable, true, text);
    assert.equal(c.state, "active");
    assert.equal(owns(c, null).ok, false);
    assert.throws(() => a.take({ ...base, ai: "claude" }), /中身が読めない/);
    assert.throws(() => a.takeover(c, { ai: "claude" }), /中身が読めない/);
  }
  // 一覧から読むとき（status・start の判定）も、始められない
  const d = load({ client: fakeGitHub({ issues: [{ number: 35 }], claims: { 35: "壊れた" } }), cacheDir: mkdtempSync(join(tmpdir(), "nemu-claims-")), migrated: {} });
  assert.equal(d.issues[0].canStart, false);
});

test("前の形の予約（世代なし）は読め、引き取ると今の形になる", () => {
  const { g, pc } = setup();
  const a = pc("a");
  g.put(35, JSON.stringify({ issue: 35, ai: "codex", branch: "fix/35", state: "paused", since: "2026-12-01T00:00:00Z", at: "2026-12-01T00:00:00Z", next: "続き" }));
  const old = a.read(35);
  assert.equal(old.legacy, true);
  assert.match(owns(old, { ownerId: null, generation: 0, sha: old.sha }).why, /前の形/);
  const now = a.takeover(old, { ai: "claude", reason: "今の形にする" });
  assert.equal(now.schemaVersion, 2);
  assert.equal(now.generation, 1);
  assert.equal(now.next, "続き");
});

test("別の端末（控えのない PC）では自分の予約にならない。控えは worktree の .git の中だけに置く", () => {
  const { pc } = setup();
  const a = pc("a"), b = pc("b");
  const dirA = mkdtempSync(join(tmpdir(), "nemu-pc-a-")), dirB = mkdtempSync(join(tmpdir(), "nemu-pc-b-"));
  const c = a.take({ ...base, ai: "claude" });
  saveToken(dirA, c);
  assert.equal(owns(a.read(35), loadToken(dirA, 35)).ok, true);
  assert.equal(owns(b.read(35), loadToken(dirB, 35)).ok, false);
  // 控えに入るのは番号・世代・所有者の乱数・SHA・ブランチだけ
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(dirA, "nemu-claims", "issue-35.json"), "utf8"))).sort(), ["branch", "generation", "issue", "ownerId", "replaced", "sessions", "sha"]);
});

test("休止のあと：中断した本人は終えられる。続ける（resume）と世代が進む", () => {
  const { pc } = setup();
  const a = pc("a");
  const paused = a.update(a.take({ ...base, ai: "claude" }), { state: "paused", next: "続き" });
  assert.equal(owns(a.read(35), token(paused)).ok, true);
  const back = a.takeover(a.read(35), { ai: "claude" });
  assert.equal(back.generation, 2);
  assert.equal(back.state, "active");
  assert.equal(owns(a.read(35), token(paused)).ok, false);
});

// ---- 続けるときの前提の確かめ（NEMU-Lab#56） ----
/** 予約は模擬の refs、Issue は模擬の GitHub から読む。issues を差し替えると、中断のあいだの変化になる */
const watching = (g, state) => async () => {
  if (state.down) throw network();
  const sha = g.refs.get("refs/claims/issue-35"), c = sha ? { 35: JSON.parse(g.commits.get(sha).message) } : {};
  return load({ client: fakeGitHub({ issues: state.issues, claims: c }), cacheDir: mkdtempSync(join(tmpdir(), "nemu-claims-")), migrated: {} }).issues.find((i) => i.n === 35);
};
const closed = { state: "CLOSED", stateReason: "COMPLETED" }, dep = { number: 1, repo: config.repo };
const fine = [{ number: 1, ...closed }, { number: 35, blockedBy: [dep] }];
const changes = [
  ["依存先が開き直された", [{ number: 1, stateReason: "REOPENED" }, { number: 35, blockedBy: [dep] }], /#1/],
  ["Blocked by が足された", [{ number: 1, ...closed }, { number: 2 }, { number: 35, blockedBy: [dep, { ...dep, number: 2 }] }], /#2/],
  ["要相談になった", [{ number: 1, ...closed }, { number: 35, blockedBy: [dep], labels: ["要相談"] }], /本人が決める/],
  ["Issue が閉じた", [{ number: 1, ...closed }, { number: 35, ...closed, blockedBy: [dep] }], /閉じている/],
];

test("中断のあいだに前提が変わったら、resume は予約を書かずに止まり、変わったことを言う", async () => {
  for (const [name, issues, text] of changes) for (const state of ["paused", "active"]) {
    const { g, pc } = setup(), a = pc("a"), b = pc("b");
    const old = a.update(a.take({ ...base, ai: "claude" }), { state });
    let prepared = false;
    await assert.rejects(b.renew(b.read(35), { ai: "codex", reason: "止まっていた", look: watching(g, { issues }), prepare: () => { prepared = true; } }), (e) => text.test(e.message) && /予約は変えていない/.test(e.message), name);
    assert.equal(g.refs.get("refs/claims/issue-35"), old.sha, name);
    assert.equal(prepared, false, "作業場所も作らない");
  }
});

test("GitHub から読めないとき、resume は予約を書かない", async () => {
  const { g, pc } = setup(), a = pc("a");
  const old = a.update(a.take({ ...base, ai: "claude" }), { state: "paused" });
  await assert.rejects(a.renew(a.read(35), { ai: "claude", look: watching(g, { down: true }) }), /connection reset/);
  assert.equal(g.refs.get("refs/claims/issue-35"), old.sha);
});

test("予約を書いた直後に前提が変わった・読めなくなったら、自分が書いた予約だけを元の状態に戻す", async () => {
  for (const next of [...changes.map(([, issues]) => ({ issues })), { down: true }]) {
    const { g, pc } = setup(), a = pc("a"), state = { issues: fine }, kept = [];
    const old = a.update(a.take({ ...base, ai: "claude" }), { state: "paused", next: "続き", reason: "休む" });
    await assert.rejects(a.renew(a.read(35), { ai: "codex", look: watching(g, state), prepare: () => Object.assign(state, next), keep: (c) => kept.push(c), drop: (c) => kept.push(`消す ${c.sha}`) }), /「中断」（claude）に戻した。前の担当の控えは、もう使えない：claude が続けるには resume 35 で/);
    const now = a.read(35);
    assert.deepEqual([now.state, now.ai, now.next, now.reason, now.at], ["paused", "claude", "続き", "休む", old.at]);
    assert.equal(now.generation, 2, "世代は戻さない");
    assert.equal(kept.at(-1), `消す ${kept[0].sha}`, "控えを残さない");
    noDelete(g);
  }
});

test("自分の作業中の予約で、書いたあとに止まっても、自分の予約のまま。ほかの誰かが書いていれば触らない", async () => {
  const { g, pc } = setup(), a = pc("a"), b = pc("b"), state = { issues: fine };
  a.take({ ...base, ai: "claude" });
  let mine;
  await assert.rejects(a.renew(a.read(35), { mine: true, ai: "claude", look: watching(g, state), prepare: () => { state.issues = changes[0][1]; }, keep: (c) => { mine = c; } }), /「作業中」/);
  assert.equal(owns(a.read(35), token(mine)).ok, true);
  let first = true, theirs;
  const look = watching(g, { issues: fine });
  await assert.rejects(a.renew(a.read(35), { mine: true, ai: "claude", look: async () => { if (first) first = false; else theirs = b.takeover(b.read(35), { ai: "codex", reason: "引き取り" }); return look(); } }), /触っていない/);
  assert.equal(g.refs.get("refs/claims/issue-35"), theirs.sha);
});

test("書いたあとに、同じ作業場所でほかの担当が引き取ったら、その担当の控えを消さない（NEMU-Lab#56）", async () => {
  const { g, pc } = setup(), a = pc("a"), b = pc("b"), gitDir = mkdtempSync(join(tmpdir(), "nemu-claims-"));
  a.update(a.take({ ...base, ai: "claude" }), { state: "paused" });
  let times = 0;
  const read = watching(g, { issues: fine }), look = async () => { if (times++) saveToken(gitDir, b.takeover(b.read(35), { ai: "codex", reason: "引き取り" })); return read(); };
  await assert.rejects(a.renew(a.read(35), { ai: "claude", look, keep: (c) => saveToken(gitDir, c), drop: (c) => dropOwnToken(gitDir, c) }), /触っていない/);
  assert.equal(owns(b.read(35), loadToken(gitDir, 35)).ok, true, "引き取った担当は、続けて pause・finish できる");
  // 自分の書いた控えなら消す
  dropOwnToken(gitDir, b.read(35));
  assert.equal(loadToken(gitDir, 35), null);
});

test("前提が変わっていなければ、自分の予約も、中断・--take の引き取りも続けられる", async () => {
  const { g, pc } = setup(), a = pc("a"), b = pc("b"), look = watching(g, { issues: fine });
  const first = a.take({ ...base, ai: "claude" });
  const same = await a.renew(a.read(35), { mine: true, ai: "claude", look });
  assert.deepEqual([same.generation, same.ownerId], [1, first.ownerId]);
  const taken = await b.renew(b.read(35), { ai: "codex", reason: "止まっていた", look });
  assert.deepEqual([taken.generation, taken.ai, taken.state], [2, "codex", "active"]);
  b.update(taken, { state: "paused" });
  assert.equal((await a.renew(a.read(35), { ai: "claude", look })).generation, 3);
});

test("予約に書くのは決まった欄だけ（会話・認証情報の欄を足しても入らない）", () => {
  const { g, pc } = setup();
  const a = pc("a");
  const c = a.take({ ...base, ai: "claude" });
  a.update(c, { token: "ghp_x", transcript: "会話" });
  assert.deepEqual(Object.keys(g.message(35)).sort(), ["ai", "at", "base", "branch", "generation", "issue", "next", "ownerId", "schemaVersion", "scope", "since", "state"]);
});

test("refs/claims/hold があれば、新しい予約を取らない（今ある予約は消さない）", () => {
  const { g, pc } = setup();
  const a = pc("a");
  a.take({ ...base, issue: 1, branch: "fix/1", ai: "claude" });
  g.refs.set("refs/claims/hold", "c1");
  assert.throws(() => a.take({ ...base, ai: "claude" }), /止められている/);
  assert.ok(g.refs.has("refs/claims/issue-1"));
});

test("一覧から読むと、終わった予約は「ない」として判定し、作業中・中断は止める", () => {
  const done = { schemaVersion: 2, issue: 1, generation: 1, ownerId: "x", ai: "codex", branch: "fix/1", state: "done", at: "2026-12-19T00:00:00Z" };
  const d = load({ client: fakeGitHub({ issues: [{ number: 1 }, { number: 2 }], claims: { 1: done, 2: { ...done, issue: 2, state: "paused" } } }), cacheDir: mkdtempSync(join(tmpdir(), "nemu-claims-")), migrated: {} });
  assert.equal(d.issues.find((i) => i.n === 1).canStart, true);
  assert.equal(d.issues.find((i) => i.n === 2).canStart, false);
  assert.deepEqual(Object.keys(d.claims), ["2"]);
  assert.equal(d.ended.length, 1);
});

test("parseClaim：番号がなければ null（呼ぶ側の番号があれば、読めない予約）", () => {
  assert.equal(parseClaim("x"), null);
  assert.equal(parseClaim("x", 3).unreadable, true);
});

test("同じ clone の持ち主：続きの別のセッションは通り、引き取られた前のセッションの遅れた pause・finish は止まる（NEMU-Lab#59）", () => {
  const { pc } = setup(), a = pc("a"), dir = mkdtempSync(join(tmpdir(), "nemu-claim-"));
  saveToken(dir, a.take({ ...base, ai: "claude" }), "s1");
  const can = (session) => owns(a.read(35), loadToken(dir, 35), session).ok;
  // 控えは予約のブランチの worktree に 1 つ。別の worktree・同じ worktree の別のセッション・ID の分からない道具も通る
  assert.deepEqual(["s1", "s2", null].map(can), [true, true, true]);
  // 同じ worktree で s2 が引き取る
  saveToken(dir, a.takeover(a.read(35), { ai: "codex", reason: "止まっていると確かめた" }), "s2");
  assert.deepEqual(["s1", "s2", "s3"].map(can), [false, true, true]);
  assert.match(owns(a.read(35), loadToken(dir, 35), "s1").why, /別のセッションに引き取られている/);
  // s2 が中断を書いても、s1 は止まったまま
  saveToken(dir, a.update(a.read(35), { state: "paused", next: "続き" }), "s2");
  assert.deepEqual(["s1", "s2"].map(can), [false, true]);
  // s1 が正しく取り直せば、入れ替わる
  saveToken(dir, a.takeover(a.read(35), { ai: "claude" }), "s1");
  assert.deepEqual(["s1", "s2"].map(can), [true, false]);
  assert.equal(currentSession({}), null);
  assert.ok(!currentSession({ CLAUDE_CODE_SESSION_ID: "abc-123" }).includes("abc"), "ID そのものは残さない");
});

test("同じ clone から同時に続けると、片方だけが通り、負けた側は控えを変えない（NEMU-Lab#59）", async () => {
  const { pc } = setup(), a = pc("a"), dir = mkdtempSync(join(tmpdir(), "nemu-claim-"));
  a.update(a.take({ ...base, ai: "claude" }), { state: "paused", next: "続き" });
  const seen = a.read(35); // 2 者とも、同じ中断を読んでいる
  const go = (c, session) => c.renew(seen, { ai: session, look: async () => ({ n: 35, reasonCodes: [], claim: a.read(35) }), keep: (x) => saveToken(dir, x, session), drop: (x) => dropOwnToken(dir, x) });
  const r = await Promise.allSettled([go(pc("b"), "s1"), go(pc("c"), "s2")]);
  assert.deepEqual(r.map((x) => x.status).sort(), ["fulfilled", "rejected"]);
  const won = r[0].status === "fulfilled" ? "s1" : "s2";
  assert.deepEqual(loadToken(dir, 35).sessions, [won]);
  assert.equal(owns(a.read(35), loadToken(dir, 35), won).ok, true);
});

test("控えを保存できなかったら、予約を戻し、取り直し方を言う（NEMU-Lab#59）", async () => {
  const { pc } = setup(), a = pc("a"), full = () => { throw new Error("ENOSPC: no space left on device"); };
  a.take({ ...base, ai: "claude" });
  const look = async () => ({ n: 35, reasonCodes: [], claim: a.read(35) });
  await assert.rejects(a.renew(a.read(35), { mine: true, ai: "claude", look, keep: full }), (e) => /ENOSPC/.test(e.message) && /resume 35 --take --reason/.test(e.message) && !/戻せなかった/.test(e.message));
  assert.equal(a.read(35).state, "active");
  a.update(a.read(35), { state: "paused", next: "続き" });
  await assert.rejects(a.renew(a.read(35), { ai: "codex", look, keep: full }), /ENOSPC[\s\S]*「中断」（claude）に戻した[\s\S]*resume 35/);
  assert.equal(a.read(35).state, "paused");
});

test("中の番号・ブランチが ref と合わない予約は、読めない予約として扱う（NEMU-Lab#59）", () => {
  const good = { schemaVersion: 2, issue: 35, generation: 1, ownerId: "o", ai: "claude", branch: "fix/35-x", state: "active" };
  assert.ok(!parseClaim(JSON.stringify(good), 35).unreadable);
  for (const bad of [{ issue: 36 }, { issue: "35" }, { branch: "fix/36" }, { branch: "main" }, { branch: null }, { branch: "fix/351" }]) {
    const c = parseClaim(JSON.stringify({ ...good, ...bad, state: "done" }), 35);
    assert.deepEqual([c.issue, c.state, c.unreadable], [35, "active", true], JSON.stringify(bad));
  }
});

test("作業中の予約でも、同じ worktree の別のセッションの resume --take は引き取りになり、前のセッションは全員止まる（NEMU-Lab#59）", async () => {
  const { pc } = setup(), a = pc("a"), dir = mkdtempSync(join(tmpdir(), "nemu-claim-"));
  const look = async () => ({ n: 35, reasonCodes: [], claim: a.read(35) });
  /** dev.mjs の resume と同じ順 */
  const resume = (session, take) => { const c = a.read(35); return a.renew(c, { mine: continues(c, loadToken(dir, 35), { take, session }), ai: session, reason: "試験", look, keep: (x) => saveToken(dir, x, session), drop: (x) => dropOwnToken(dir, x) }); };
  const can = (session) => owns(a.read(35), loadToken(dir, 35), session).ok;
  saveToken(dir, a.take({ ...base, ai: "claude" }), "s1");
  assert.equal((await resume("s1", true)).generation, 1, "自分の予約に --take と書いても、世代は進まない");
  assert.equal((await resume("s2", false)).generation, 1, "--take のない続きは、同じ予約のまま");
  assert.deepEqual(["s1", "s2"].map(can), [true, true]);
  assert.equal((await resume("s3", true)).generation, 2);
  assert.deepEqual(["s1", "s2", "s3"].map(can), [false, false, true]);
  // 終えて取り直したあとも、前のセッションは止まったまま
  a.end(a.read(35));
  dropToken(dir, 35);
  assert.equal(loadToken(dir, 35), null);
  saveToken(dir, a.take({ ...base, ai: "codex" }), "s4");
  assert.deepEqual(["s1", "s3", "s4"].map(can), [false, false, true]);
});

test("引き取りを元に戻しても、前のセッションの印は残る（NEMU-Lab#59）", async () => {
  const { pc } = setup(), a = pc("a"), dir = mkdtempSync(join(tmpdir(), "nemu-claim-"));
  saveToken(dir, a.take({ ...base, ai: "claude" }), "s1");
  saveToken(dir, a.update(a.read(35), { state: "paused", next: "続き" }), "s1");
  let k = 0;
  const go = (look) => a.renew(a.read(35), { ai: "codex", look, keep: (x) => saveToken(dir, x, "s2"), drop: (x) => dropOwnToken(dir, x) });
  const ok = async () => ({ n: 35, reasonCodes: [], claim: a.read(35) });
  await assert.rejects(go(async () => { if (k++) throw new Error("読めない"); return ok(); }), /戻した/);
  assert.equal(loadToken(dir, 35), null);
  await go(ok);
  assert.deepEqual(["s1", "s2"].map((s) => owns(a.read(35), loadToken(dir, 35), s).ok), [false, true]);
});

test("控えを保存できない start は予約を終え、pause は中断のまま知らせる（NEMU-Lab#59）", async () => {
  const { pc } = setup(), a = pc("a"), full = () => { throw new Error("ENOSPC: no space left on device"); };
  await assert.rejects(a.begin({ ...base, ai: "claude" }, async (mine) => keepOrStop(full, mine)), /ENOSPC[\s\S]*start 35 をやり直す[\s\S]*「終了」にした/);
  assert.equal(a.read(35).state, "done");
  const { lost } = a.pause(a.take({ ...base, ai: "claude" }), { next: "続き" }, full);
  assert.match(lost, /ENOSPC/);
  assert.deepEqual([a.read(35).state, a.read(35).next], ["paused", "続き"]);
});
