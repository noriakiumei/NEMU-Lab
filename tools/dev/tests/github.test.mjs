// GitHub から読むところの試験（INF-002、#34）。模擬の API だけを使い、本物の Issue・予約には触れない。
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { config } from "../lib/config.mjs";
import { errorKind, load } from "../lib/github.mjs";
import { brief } from "../lib/report.mjs";
import { failWith, fakeGitHub } from "./fake-github.mjs";
import "./tmp.mjs";

const REPO = config.repo, NOW = Date.parse("2026-12-20T00:00:00Z");
const on = (...n) => n.map((number) => ({ number, repo: REPO }));
const done = { state: "CLOSED", stateReason: "COMPLETED" };
const dir = () => mkdtempSync(join(tmpdir(), "nemu-dev-test-"));
const read = (client, o = {}) => {
  const cacheDir = o.cacheDir ?? dir();
  const data = load({ client, cacheDir, now: NOW, migrated: {}, fresh: o.fresh ?? false });
  return { ...data, at: (n) => data.issues.find((i) => i.n === n), cacheDir };
};

test("模擬の GitHub から読み、閉じた中間の先の開き直しを見つける", () => {
  const d = read(fakeGitHub({ issues: [{ number: 1, stateReason: "REOPENED" }, { number: 2, ...done, blockedBy: on(1) }, { number: 3, blockedBy: on(2) }] }));
  assert.equal(d.quality.status, "complete");
  assert.deepEqual(d.at(3).blockingPaths, [[3, 2, 1]]);
  assert.equal(d.at(3).canStart, false);
  assert.equal(d.basis.schema, 2);
});

test("ページの境目：100 件ちょうど・101 件・250 件を取りこぼさない", () => {
  for (const count of [100, 101, 250]) {
    const issues = Array.from({ length: count }, (_, k) => ({ number: k + 1 }));
    const d = read(fakeGitHub({ issues }));
    assert.equal(d.issues.length, count, String(count));
    assert.equal(d.quality.status, "complete");
  }
});

test("入れ子の上限（依存 100・ラベル 50）を超えても、続きを読む", () => {
  const many = Array.from({ length: 130 }, (_, k) => k + 100);
  const issues = [...many.map((number) => ({ number, ...done })), { number: 99, title: "多い", blockedBy: on(...many), labels: [...Array.from({ length: 60 }, (_, k) => `l${k}`), "機能", "領域:画面"] }, { number: 98 }];
  // 最後の依存先だけ開いている
  issues.find((i) => i.number === 229).state = "OPEN";
  const fake = fakeGitHub({ issues });
  const d = read(fake);
  assert.equal(d.at(99).deps.length, 130);
  assert.deepEqual(d.at(99).waitingFor, [229]);
  assert.equal(d.at(99).labels.length, 62);
  assert.ok(fake.calls.some((q) => /node\(id:\$id\)/.test(q)));
});

test("使わない変数を宣言した問い合わせは、模擬でも断る（本物の GitHub と同じ。NEMU-Lab#57）", () => {
  const r = fakeGitHub({ issues: [{ number: 1 }] }).query("query($owner:String!,$id:ID!){node(id:$id){id}}", { owner: "x", id: "I_1" });
  assert.match(r.errors[0].message, /\$owner is declared/);
  assert.equal(r.data, undefined);
});

test("入れ子が足りない（続きの場所がない・件数が合わない・欠けた行がある）なら partial にして止める（NEMU-Lab#57）", () => {
  const breaks = {
    "続きの場所がない": (c) => { c.pageInfo = { hasNextPage: true, endCursor: null }; },
    "件数が合わない": (c) => { c.totalCount += 1; },
    "欠けた行がある": (c) => { c.nodes[0] = null; },
    "欄がない": (c, node) => { node.blockedBy = null; },
  };
  for (const [name, spoil] of Object.entries(breaks)) {
    const fake = fakeGitHub({ issues: [{ number: 1, ...done }, { number: 2, blockedBy: on(1) }, { number: 3 }] }), inner = fake.query;
    fake.query = (q, v) => {
      const r = inner(q, v);
      for (const n of r.data?.repository?.issues?.nodes ?? []) if (n.number === 2) spoil(n.blockedBy, n);
      return r;
    };
    const d = read(fake);
    assert.ok(d.at(2).partial.includes("blockedBy"), name);
    assert.equal(d.at(2).canStart, false, name);
    assert.equal(d.at(3).canStart, true, "関係のない作業は続けられる");
  }
});

test("続きを読んだあとも、件数が合わなければ partial にする（NEMU-Lab#57）", () => {
  const many = Array.from({ length: 120 }, (_, k) => k + 100);
  const fake = fakeGitHub({ issues: [...many.map((number) => ({ number, ...done })), { number: 99, blockedBy: on(...many) }] }), inner = fake.query;
  fake.query = (q, v) => { const r = inner(q, v); if (r.data?.node) r.data.node.blockedBy.nodes.pop(); return r; };
  assert.deepEqual(read(fake).at(99).partial, ["blockedBy"]);
});

test("取り切れなかった閉じた Issue を控えに残しても、次は全部を読み直す（NEMU-Lab#57）", () => {
  const cacheDir = dir(), issues = [{ number: 1, ...done }, { number: 2, ...done, blockedBy: on(1) }, { number: 3, blockedBy: on(2) }];
  const fake = fakeGitHub({ issues }), inner = fake.query;
  fake.query = (q, v) => { const r = inner(q, v); for (const n of r.data?.repository?.issues?.nodes ?? []) if (n.number === 2) n.blockedBy.totalCount = 9; return r; };
  assert.ok(read(fake, { cacheDir }).at(3).reasonCodes.includes("dependency-unknown"));
  assert.equal(read(fakeGitHub({ issues }), { cacheDir }).at(3).canStart, true);
});

test("入れ子の続きが読めなければ、その Issue を partial にして止める", () => {
  const many = Array.from({ length: 120 }, (_, k) => k + 100);
  const fake = fakeGitHub({ issues: [...many.map((number) => ({ number, ...done })), { number: 99, blockedBy: on(...many) }, { number: 98 }], fail: (kind, q) => (/node\(id:\$id\)/.test(q) ? failWith("network", "dial tcp: timeout") : null) });
  const d = read(fake);
  assert.ok(d.at(99).partial.includes("blockedBy"));
  assert.equal(d.at(99).canStart, false);
  assert.equal(d.at(99).dataQuality, "partial");
  assert.equal(d.at(98).canStart, true, "関係のない作業は続けられる");
  assert.ok(d.quality.gaps.some((g) => g.n === 99));
});

test("一覧にない依存先は 1 件ずつ確かめる：存在しない・マージ済みの PR・閉じた Issue の先", () => {
  // 閉じた一覧が読めず、依存先は 1 件ずつ読むしかない
  const fake = fakeGitHub({
    issues: [{ number: 1 }, { number: 2, ...done, blockedBy: on(1) }, { number: 3, blockedBy: on(2) }, { number: 4, blockedBy: on(77) }, { number: 5, blockedBy: on(60) }],
    prs: { 60: "MERGED" },
    fail: (kind, q) => (/states:CLOSED/.test(q) ? failWith("network", "connection reset") : null),
  });
  const d = read(fake);
  assert.equal(d.quality.status, "partial");
  assert.deepEqual(d.at(3).blockingPaths, [[3, 2, 1]]);
  assert.ok(d.at(4).reasonCodes.includes("dependency-missing"));
  assert.equal(d.at(5).canStart, true);
});

test("権限が足りない・ログインが切れたら、控えを消して止める。判定はしない", () => {
  for (const [kind, text] of [["auth", "HTTP 401: Bad credentials"], ["permission", "HTTP 403: Resource not accessible by integration"]]) {
    const cacheDir = dir();
    read(fakeGitHub({ issues: [{ number: 1 }, { number: 2, ...done }] }), { cacheDir });
    assert.ok(existsSync(join(cacheDir, "closed.json")));
    assert.throws(() => read(fakeGitHub({ fail: () => failWith(kind, text) }), { cacheDir }), (e) => e.kind === kind && /着手の判定はしない/.test(e.message) && /github\.com/.test(e.message));
    assert.ok(!existsSync(join(cacheDir, "closed.json")), kind);
  }
  assert.equal(errorKind("HTTP 401: Bad credentials"), "auth");
  assert.equal(errorKind("API rate limit exceeded"), "rate-limit");
  assert.equal(errorKind("RATE_LIMITED"), "rate-limit");
  assert.equal(errorKind("dial tcp: lookup api.github.com: no such host"), "network");
});

test("予約が読めない（権限不足）なら、どれも着手できると言わない。表示は続ける", () => {
  const d = read(fakeGitHub({ issues: [{ number: 1 }], fail: (kind) => (kind === "rest" ? failWith("permission", "HTTP 403") : null) }));
  assert.equal(d.quality.status, "unknown");
  assert.equal(d.at(1).canStart, false);
  assert.equal(d.at(1).dataQuality, "unknown");
});

test("API の利用制限・部分的な応答（errors 付き）は、そこだけ取れなかったことにする", () => {
  let d = read(fakeGitHub({ issues: [{ number: 1 }, { number: 2, blockedBy: on(9) }], fail: (kind, q) => (/issueOrPullRequest/.test(q) ? { errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] } : null) }));
  assert.ok(d.quality.gaps.some((g) => g.kind === "rate-limit"));
  assert.ok(d.at(2).reasonCodes.includes("dependency-unknown"));
  assert.equal(d.at(1).canStart, true);
  // 開いた PR の一覧が読めなくても、Issue の判定は続ける
  d = read(fakeGitHub({ issues: [{ number: 1 }], fail: (kind, q) => (/list: pullRequests/.test(q) ? failWith("network", "EOF") : null) }));
  assert.equal(d.quality.status, "partial");
  assert.equal(d.at(1).canStart, true);
});

test("通信に失敗しても、読み直せば元に戻る", () => {
  let down = true;
  const fake = fakeGitHub({ issues: [{ number: 1 }, { number: 2, blockedBy: on(5) }, { number: 5, ...done }], fail: (kind, q) => (down && /states:OPEN/.test(q) ? failWith("network", "ETIMEDOUT") : null) });
  assert.throws(() => read(fake), (e) => e.kind === "network");
  down = false;
  const d = read(fake);
  assert.equal(d.at(2).canStart, true);
});

test("読む途中で一覧が変わったら、1 回読み直し、それでも合わなければ着手させない", () => {
  let calls = 0;
  const issues = [{ number: 1 }, { number: 2 }];
  const fake = fakeGitHub({ issues });
  const inner = fake.query.bind(fake);
  fake.query = (q, v) => {
    const r = inner(q, v);
    if (/issues\(first:100.*states:OPEN/.test(q)) { calls++; r.data.repository.issues.totalCount = 3; }
    return r;
  };
  const d = read(fake);
  assert.equal(calls, 2);
  assert.equal(d.quality.status, "unknown");
  assert.equal(d.at(1).canStart, false);
});

test("控え：本文・担当者を残さない。壊れたら・古すぎたら消して読み直す", () => {
  const cacheDir = dir(), file = join(cacheDir, "closed.json");
  read(fakeGitHub({ issues: [{ number: 1 }, { number: 2, ...done, body: "ひみつの本文", assignees: ["someone"] }] }), { cacheDir });
  const saved = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(saved.version, 2);
  assert.ok(!JSON.stringify(saved).includes("ひみつの本文") && !JSON.stringify(saved).includes("someone"));
  // 壊れた控え
  writeFileSync(file, "{壊れている");
  let d = read(fakeGitHub({ issues: [{ number: 1 }, { number: 2, ...done }] }), { cacheDir });
  assert.ok(d.quality.gaps.some((g) => g.kind === "corrupt"));
  assert.equal(d.at(2).status, "done");
  // 前の版（本文入り）は読まずに消す
  writeFileSync(file, JSON.stringify({ version: 1, at: NOW, full: NOW, rows: { 2: { number: 2, body: "古い本文" } } }));
  d = read(fakeGitHub({ issues: [{ number: 1 }, { number: 2, ...done }] }), { cacheDir });
  assert.ok(!readFileSync(file, "utf8").includes("古い本文"));
  // 7 日より古い控えは消す
  const old = (NOW - 8 * 864e5) / 1000;
  utimesSync(file, old, old);
  const fake = fakeGitHub({ issues: [{ number: 1 }, { number: 2, ...done }] });
  read(fake, { cacheDir });
  assert.ok(fake.calls.some((q) => /states:CLOSED/.test(q) && !/since/.test(q)), "全部を読み直す");
  rmSync(cacheDir, { recursive: true, force: true });
});

test("手元の控えを書けなくても、GitHub の結果は出し、手元の失敗として別に知らせる（NEMU-Lab#63）", () => {
  for (const code of ["EPERM", "ENOSPC"]) {
    const d = load({ client: fakeGitHub({ issues: [{ number: 1 }, { number: 2, ...done }] }), cacheDir: dir(), now: NOW, migrated: {}, write: () => { throw Object.assign(new Error(code), { code }); } });
    assert.equal(d.quality.status, "complete");
    assert.equal(d.issues.length, 2);
    assert.match(d.notices[0], new RegExp(`手元の控え.*${code}.*GitHub からは読めている`));
    assert.match(brief(d), /注意：手元の控え/);
  }
  // 本物の書き込みの失敗（置き場所がファイル）でも同じ
  const file = join(dir(), "x");
  writeFileSync(file, "");
  assert.equal(load({ client: fakeGitHub({ issues: [{ number: 1 }] }), cacheDir: file, now: NOW, migrated: {} }).notices.length, 1);
});

test("読むだけの指定では、控えを書かず・消さない（NEMU-Lab#63）", () => {
  const cacheDir = dir(), file = join(cacheDir, "closed.json");
  process.env.NEMU_READONLY = "1";
  try {
    assert.equal(read(fakeGitHub({ issues: [{ number: 1 }] }), { cacheDir }).notices.length, 0);
    assert.ok(!existsSync(file));
    writeFileSync(file, "{壊れている");
    read(fakeGitHub({ issues: [{ number: 1 }] }), { cacheDir });
    assert.equal(readFileSync(file, "utf8"), "{壊れている");
  } finally { delete process.env.NEMU_READONLY; }
});

test("控えが古いまま開き直された Issue は、開いている一覧の新しいほうを使う", () => {
  const cacheDir = dir();
  read(fakeGitHub({ issues: [{ number: 1, ...done }, { number: 2, blockedBy: on(1) }] }), { cacheDir });
  const d = read(fakeGitHub({ issues: [{ number: 1, stateReason: "REOPENED", updatedAt: "2026-12-19T00:00:00Z" }, { number: 2, blockedBy: on(1) }] }), { cacheDir });
  assert.equal(d.at(1).open, true);
  assert.equal(d.at(2).canStart, false);
});

test("別のリポジトリの同じ番号を、一覧の Issue と混ぜない", () => {
  const d = read(fakeGitHub({ issues: [{ number: 1, ...done }, { number: 2, blockedBy: [{ number: 1, repo: "someone/other", state: "OPEN" }] }] }));
  assert.deepEqual(d.at(2).deps, []);
  assert.deepEqual(d.at(2).waitingOutside, ["someone/other#1"]);
  assert.equal(d.at(2).canStart, false);
});

test("予約・ブランチの一覧を読み、作業中を出す", () => {
  const d = read(fakeGitHub({ issues: [{ number: 1 }, { number: 2 }], claims: { 1: { issue: 1, ai: "codex", branch: "fix/1", state: "active", at: "2026-12-19T00:00:00Z" } }, heads: ["fix/1"] }));
  assert.equal(d.at(1).status, "wip");
  assert.equal(d.at(1).canStart, false);
  assert.equal(d.claims[1].lastCommit, "2026-12-01T00:00:00Z");
  assert.equal(d.at(2).canStart, true);
});

test("判定に要らない欄（ラベルなど）だけが足りない親・依存先では、子と待つ Issue を止めない（NEMU-Lab#57）", () => {
  for (const [field, stop] of [["labels", false], ["closedByPullRequestsReferences", false], ["blockedBy", true]]) {
    const fake = fakeGitHub({ issues: [{ number: 1, ...done }, { number: 2 }, { number: 3, parent: { number: 2, repo: config.repo } }, { number: 4, blockedBy: on(1) }] }), inner = fake.query;
    fake.query = (q, v) => { const r = inner(q, v); for (const n of r.data?.repository?.issues?.nodes ?? []) if (n.number <= 2) n[field].totalCount += 1; return r; };
    const d = read(fake), at = (n) => d.issues.find((i) => i.n === n);
    assert.deepEqual([at(3).canStart, at(4).canStart], [!stop, !stop], field);
  }
});
