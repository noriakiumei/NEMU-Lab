// 記録の下書き・正式な記録の作成・再開の要約の試験（INF-004、#36）。一時的なリポジトリ（origin も手元の裸のリポジトリ）だけを使う。
// ネットワーク・GitHub・本物のフックは使わない（フックと同じ関数を直接呼ぶ。CLI は node で動かす）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { atomicWrite, createExclusive, draftDir, facts, readDraft, scrub, treeId, updateDraft, writeDraft } from "../lib/drafts.mjs";
import { check, collect, sections, warnings } from "../lib/records.mjs";
import { autoBlock, brief, fit, saveFacts, syncRecord } from "../lib/resume.mjs";
import { git } from "../lib/sh.mjs";

Object.assign(process.env, { GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example.invalid", GIT_CONFIG_NOSYSTEM: "1" });
const DEV = join(dirname(fileURLToPath(import.meta.url)), "..", "dev.mjs");
const at = new Date("2026-12-17T11:00:00Z");

/** origin（裸）・main の clone・作業ブランチの worktree。offline なら origin なし */
function repo({ branches = ["fix/1"], offline = false } = {}) {
  const top = mkdtempSync(join(tmpdir(), "nemu-rec-")), origin = join(top, "origin.git"), main = join(top, "main");
  const put = (cwd, file, text) => { mkdirSync(dirname(join(cwd, file)), { recursive: true }); writeFileSync(join(cwd, file), text); };
  const commit = (cwd, file, text, msg = file) => { put(cwd, file, text); git(["add", "-A"], { cwd }); git(["commit", "--quiet", "-m", msg], { cwd }); };
  if (offline) {
    git(["init", "--quiet", "-b", "main", main]);
    commit(main, "a.txt", "a\n");
    git(["switch", "--quiet", "-c", branches[0]], { cwd: main });
    return { top, main, wt: [main], put, commit };
  }
  git(["init", "--quiet", "--bare", "-b", "main", origin]);
  git(["clone", "--quiet", origin, main]);
  commit(main, "a.txt", "a\n");
  git(["push", "--quiet", "origin", "main"], { cwd: main });
  const wt = branches.map((b, i) => { const p = join(top, `wt${i}`); git(["worktree", "add", "--quiet", "-b", b, p, "origin/main"], { cwd: main }); return p; });
  return { top, main, wt, put, commit };
}
const read = (cwd, f) => readFileSync(join(cwd, f), "utf8");

test("同じ時刻に 2 つの作業が記録を作っても、ぶつからない。下書きも worktree ごと", async () => {
  const r = repo({ branches: ["fix/1", "fix/2", "chore/same", "fix/same"] });
  const made = [];
  for (const w of r.wt) { r.put(w, "app/src/a.ts", "x\n"); made.push(await syncRecord({ cwd: w, slug: "same", ai: "claude", now: at, deep: false })); }
  assert.ok(made.every((m) => m.created));
  assert.equal(new Set(made.map((m) => m.path)).size, 4, made.map((m) => m.path).join(" "));
  assert.equal(new Set(r.wt.map((w) => draftDir(w))).size, 4);
  assert.equal(readDraft(draftDir(r.wt[0]), "issue-1").draft.record, made[0].path);
  assert.equal(readDraft(draftDir(r.wt[0]), "issue-2").draft, null, "ほかの作業の下書きは見えない");
});

test("同じ名前のファイルがもうあれば上書きせず、別の名前にする", async () => {
  const r = repo(), w = r.wt[0];
  r.put(w, "app/src/a.ts", "x\n");
  const first = (await syncRecord({ cwd: w, slug: "x", now: at, deep: false })).path;
  // ほかの誰かが、この作業の記録ではない同じ名前のファイルを置いた
  const other = first.replace("-1-x.md", "-1-y.md");
  r.put(w, other, "# ほかの人\n");
  assert.equal(createExclusive(join(w, other), "上書き"), false);
  assert.equal(read(w, other), "# ほかの人\n");
});

test("同じ Issue の再開：今ある記録を見つけ、AI が書いたところを残して事実だけ新しくする", async () => {
  const r = repo(), w = r.wt[0];
  r.put(w, "app/src/a.ts", "x\n");
  const one = await syncRecord({ cwd: w, slug: "voice", ai: "claude", now: at, deep: false });
  writeFileSync(join(w, one.path), read(w, one.path).replace("## 目的\n\n", "## 目的\n\n声を出す\n"));
  r.commit(w, "app/src/b.ts", "y\n", "途中");
  const two = await syncRecord({ cwd: w, slug: "other-name", ai: "codex", now: new Date(at.getTime() + 36e5), deep: false });
  assert.equal(two.created, false);
  assert.equal(two.path, one.path);
  const text = read(w, one.path);
  assert.equal(sections(text)["目的"], "声を出す");
  assert.match(text, /app\/src（2）/);
  assert.equal(readdirSync(join(w, "docs/records/2026")).length, 1, "2 つ目を作らない");
});

test("途中で止まったあとの復旧：最後に保存した事実だけを出し、そのあとの変化は「確かめていない」と言う", () => {
  const r = repo(), w = r.wt[0];
  r.put(w, "app/src/a.ts", "x\n");
  saveFacts({ cwd: w, session: "A", ai: "claude", now: at });
  // セッション A は区切りなしで落ちた。そのあとにファイルが変わった
  r.put(w, "app/src/b.ts", "y\n");
  const text = brief({ cwd: w, session: "B", ai: "codex", now: new Date(at.getTime() + 2 * 36e5) });
  assert.match(text, /前のセッション（claude）は、区切り（pause・finish）なしで終わった/);
  assert.match(text, /最後の保存のあとに変わった（確かめていない）：app\/src\/b\.ts/);
  assert.doesNotMatch(text, /通った/, "動かしていない試験を通ったと言わない");
  // 同じセッションの続きなら、落ちたとは言わない
  assert.doesNotMatch(brief({ cwd: w, session: "B", now: new Date(at.getTime() + 3 * 36e5) }), /区切り（pause・finish）なしで終わった/);
});

test("ファイルを書く途中で失敗しても、前の中身が残る。一時ファイルも残らない", () => {
  const dir = mkdtempSync(join(tmpdir(), "nemu-aw-")), file = join(dir, "d.json");
  writeFileSync(file, "前");
  const broken = { ...fs, renameSync: () => { throw new Error("電源が落ちた"); } };
  assert.throws(() => atomicWrite(file, "後", broken), /電源/);
  assert.equal(readFileSync(file, "utf8"), "前");
  assert.deepEqual(readdirSync(dir).filter((f) => f.includes(".tmp-")), []);
  atomicWrite(file, "後", fs, { keep: true });
  assert.equal(readFileSync(file, "utf8"), "後");
  assert.equal(readFileSync(`${file}.prev`, "utf8"), "前");
  atomicWrite(file, "三");
  assert.equal(readFileSync(`${file}.prev`, "utf8"), "前", "記録には .prev を作らない");
});

test("壊れた下書き：1 つ前の保存を読み、壊れたファイルは消さずに控えを残す", () => {
  const r = repo(), w = r.wt[0], dir = draftDir(w);
  const f = facts({ cwd: w });
  writeDraft(dir, updateDraft(null, f, { now: at }));
  writeDraft(dir, updateDraft(readDraft(dir, "issue-1").draft, f, { now: at, next: "二回目" }));
  writeFileSync(join(dir, "issue-1.json"), "{ 途中で切れた");
  const got = readDraft(dir, "issue-1");
  assert.match(got.problem, /1 つ前の保存を読んだ/);
  assert.equal(got.draft.key, "issue-1");
  writeDraft(dir, updateDraft(got.draft, f, { now: at }));
  assert.ok(readdirSync(dir).some((x) => x.startsWith("issue-1.json.broken-")));
});

test("秘密・PC ごとのパス・メールアドレスは、下書きにも記録にも入れない", async () => {
  const r = repo(), w = r.wt[0];
  const key = "sk-" + "b".repeat(30), path = "C:\\Users\\" + "someone\\secret", mail = "someone@example.com";
  assert.doesNotMatch(scrub(`${key} ${path} ${mail}`), /sk-b|someone/);
  r.put(w, "app/src/a.ts", "x\n");
  saveFacts({ cwd: w, next: `鍵は ${key}、場所は ${path}、${mail} に聞く`, now: at });
  const rec = await syncRecord({ cwd: w, slug: "x", now: at, deep: false });
  for (const text of [readFileSync(join(draftDir(w), "issue-1.json"), "utf8"), read(w, rec.path)]) {
    assert.ok(!text.includes(key) && !text.includes("someone"), text);
  }
});

test("Git に入れていない新しいファイルも、変わったものとして数え、試験の対象（tree）が変わる", () => {
  const r = repo(), w = r.wt[0];
  const before = treeId(w);
  r.put(w, "app/src/new.ts", "n\n");
  const f = facts({ cwd: w });
  assert.ok(f.changed.includes("app/src/new.ts") && f.dirty.includes("app/src/new.ts"));
  assert.notEqual(treeId(w), before);
  assert.equal(git(["status", "--porcelain"], { cwd: w }), "?? app/", "本物の index は変えない");
});

test("オフライン（origin がない）でも、記録と下書きを作れる。基準は「不明」と書く", async () => {
  const r = repo({ offline: true }), w = r.wt[0];
  r.put(w, "app/src/a.ts", "x\n");
  const rec = await syncRecord({ cwd: w, slug: "x", now: at, deep: false });
  assert.ok(rec.created);
  assert.match(read(w, rec.path), /基準：`不明`/);
  assert.match(brief({ cwd: w, now: at }), /この作業（issue-1/);
});

test("フックがなくても、CLI で同じことができる（record・record --save・brief）", () => {
  const r = repo(), w = r.wt[0];
  r.put(w, "app/src/a.ts", "x\n");
  const run = (...a) => spawnSync(process.execPath, [DEV, ...a], { cwd: w, encoding: "utf8", env: { ...process.env, NEMU_AI: "codex" } });
  const made = run("record", "cli");
  assert.equal(made.status, 0, made.stderr);
  assert.match(made.stdout, /docs\/records\/\d{4}\/.+-1-cli\.md/);
  const saved = run("record", "--save", "--next", "b.ts を書く");
  assert.equal(saved.status, 0, saved.stderr);
  assert.match(saved.stdout, /下書きを保存した（issue-1/);
  const again = run("record");
  assert.match(again.stdout, /記録はもうある/);
  const b = run("brief");
  assert.equal(b.status, 0, b.stderr);
  assert.match(b.stdout, /中断のときの「次にすること」：b\.ts を書く/);
});

test("別の AI への引き継ぎ：同じ作業キーで、記録と前の AI と最後の試験が分かる", async () => {
  const r = repo(), w = r.wt[0];
  r.put(w, "app/src/a.ts", "x\n");
  const rec = await syncRecord({ cwd: w, slug: "x", ai: "claude", session: "A", now: at, deep: false });
  saveFacts({ cwd: w, session: "A", ai: "claude", test: { job: "light", name: "軽いチェック", tree: treeId(w), result: "passed" }, now: at });
  const text = brief({ cwd: w, session: "C", ai: "codex", now: new Date(at.getTime() + 36e5) });
  assert.match(text, new RegExp(rec.path.replace(/[.]/g, "\\.")));
  assert.match(text, /試験「軽いチェック」：通った/);
  assert.match(text, /前のセッション（claude）/);
  assert.deepEqual(readDraft(draftDir(w), "issue-1").draft.sessions.map((s) => s.ai), ["claude", "codex"]);
});

test("1 か月後の再開：経った日数と、main が先に進んだことを言う。ほかの作業の記録は再開地点として出さない", async () => {
  const r = repo(), w = r.wt[0];
  r.put(w, "app/src/a.ts", "x\n");
  const rec = await syncRecord({ cwd: w, slug: "x", now: at, deep: false });
  writeFileSync(join(w, rec.path), read(w, rec.path).replace("## 次の再開地点\n", "## 次の再開地点\n\nb.ts の続き\n"));
  // その間に、ほかの作業が main に記録を入れた
  r.commit(r.main, "docs/records/2027/2027-01-10-1000-9-other.md", "# ほかの作業\n\n- 作業キー：issue-9\n\n## 次の再開地点\n\nほかの作業の続き\n");
  git(["push", "--quiet", "origin", "main"], { cwd: r.main });
  git(["fetch", "--quiet", "origin"], { cwd: w });
  const text = brief({ cwd: w, now: new Date(at.getTime() + 31 * 864e5) });
  assert.match(text, /31 日前/);
  assert.match(text, /手元の origin\/main は 1 コミット先/);
  assert.match(text, /次の再開地点：b\.ts の続き/);
  assert.doesNotMatch(text, /ほかの作業の続き/);
});

test("試験のあとにコードが変わったら、記録の自動の欄が「今の差分の証拠ではない」と書く。動かしていないものは通ったことにしない", async () => {
  const r = repo(), w = r.wt[0];
  r.put(w, "app/src/a.ts", "x\n");
  saveFacts({ cwd: w, test: { job: "light", name: "軽いチェック", tree: treeId(w), result: "passed" }, now: at });
  saveFacts({ cwd: w, test: { job: "frontend", name: "フロントエンド", tree: treeId(w), result: "partial" }, now: at });
  let block = await autoBlock(facts({ cwd: w }), readDraft(draftDir(w), "issue-1").draft, { tree: treeId(w), deep: false });
  assert.match(block, /軽いチェック：通った/);
  assert.doesNotMatch(block, /そのあとに変わった/);
  assert.match(block, /フロントエンド：一部だけ動かした/);
  r.put(w, "app/src/a.ts", "changed\n");
  block = await autoBlock(facts({ cwd: w }), readDraft(draftDir(w), "issue-1").draft, { tree: treeId(w), deep: false });
  assert.match(block, /軽いチェック：通った.*そのあとに変わった：app\/src\/a\.ts（今の差分の証拠ではない）/);
  // 一度も動かしていない
  const r2 = repo(), w2 = r2.wt[0];
  r2.put(w2, "app/src/a.ts", "x\n");
  block = await autoBlock(facts({ cwd: w2 }), null, { tree: treeId(w2), deep: false });
  assert.match(block, /選ばれたが動かしていない：軽いチェック、フロントエンド/);
  assert.doesNotMatch(block, /：通った/);
});

test("Git から読む：コミットの免除はそのコミットだけ、記録の試験の SHA のあとの変更を知らせる", async () => {
  const r = repo(), w = r.wt[0];
  r.commit(w, "app/src/a.ts", "x\n", "誤字\n\n開発記録：不要（誤字だけ）");
  r.commit(w, "app/src/b.ts", "y\n", "機能");
  let found = collect({ cwd: w, base: "origin/main" });
  assert.equal(found.issue, 1);
  const errors = check(found);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /b\.ts/);
  // 記録を書き、そのときの SHA で試験を通した。そのあとにコードを変えた
  const sha = git(["rev-parse", "HEAD"], { cwd: w });
  const rec = await syncRecord({ cwd: w, slug: "x", now: at, deep: false });
  const filled = read(w, rec.path).replace(/## (\S+)\n\n/g, "## $1\n\nなし\n\n").replace("<!-- nemu-tests: [] -->", `<!-- nemu-tests: [{"job":"light","name":"軽いチェック","sha":"${sha}","result":"passed","dirty":false}] -->`);
  writeFileSync(join(w, rec.path), filled);
  git(["add", "-A"], { cwd: w });
  git(["commit", "--quiet", "-m", "記録"], { cwd: w });
  found = collect({ cwd: w, base: "origin/main" });
  assert.deepEqual(check(found), []);
  assert.deepEqual(warnings(found), []);
  r.commit(w, "app/src/c.ts", "z\n", "試験のあとの変更");
  found = collect({ cwd: w, base: "origin/main" });
  assert.match(warnings(found)[0], /そのあとに変わった（app\/src\/c\.ts）/);
});

test("始めるときの要約は 4 KB に収める", () => {
  const long = Array.from({ length: 400 }, (_, i) => `- 行 ${i} ${"あ".repeat(20)}`).join("\n");
  const out = fit(long);
  assert.ok(Buffer.byteLength(out) <= 4096);
  assert.match(out, /長いので切った/);
  const r = repo(), w = r.wt[0];
  assert.ok(Buffer.byteLength(brief({ cwd: w, issues: long, now: at })) <= 4096);
});
