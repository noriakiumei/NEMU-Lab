// 作業ごとの記録の下書き（事実だけ）。Git の管理の外、worktree ごとの .git の中（nemu-records/<作業キー>.json）に置く。
// - 別の worktree・別の作業とぶつからない（worktree ごと・作業キーごとに 1 つ）
// - 書くときは一時ファイルに書いてから置き換える。前の版を .prev に残し、壊れていたらそちらを読む
// - 入れるのは事実だけ：作業キー・Issue・ブランチ・基準・変わったファイル・動かした試験と結果・状態・保存した時刻。
//   会話・ログ・個人の名前・PC ごとのパスは入れない。自由に書ける文（次にすること）は、秘密と絶対パスを伏せてから入れる
// - 判断・原因・未検証・再開地点は入れない（AI が記録に書く）。動かしていない試験を「通った」にしない
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import * as nodeFs from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { Stop, git, readOnly } from "./sh.mjs";
import { LOCAL_PATH, SECRET, issueOfBranch, needsRecord, workKey } from "./records.mjs";

export const DRAFT_VERSION = 1;
const MAX_FILES = 200, MAX_TESTS = 20, MAX_SESSIONS = 10;

/** 秘密の形・PC ごとの絶対パス・メールアドレスを伏せる */
export function scrub(text, max = 600) {
  const g = (re) => new RegExp(re.source, `g${re.flags.replace("g", "")}`);
  return String(text ?? "").replace(g(SECRET), "［伏せた］").replace(g(LOCAL_PATH), "［パスを伏せた］").replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "［伏せた］").slice(0, max);
}
export const aiName = (ai) => String(ai ?? "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 20) || "不明";
export const sessionTag = (id) => (id ? createHash("sha256").update(String(id)).digest("hex").slice(0, 12) : "cli");

/** 途中で失敗しても、前の中身か新しい中身のどちらかが残る書き方。keep なら前の版を .prev に残す（下書きだけ。記録は Git が覚えている）。io は試験で差し替える */
export function atomicWrite(file, text, io = nodeFs, { keep = false } = {}) {
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  try {
    io.writeFileSync(tmp, text);
    if (keep && io.existsSync(file)) io.copyFileSync(file, `${file}.prev`);
    io.renameSync(tmp, file);
  } catch (e) {
    try { io.rmSync(tmp, { force: true }); } catch {}
    throw e;
  }
}
/** 新しいファイルを作る。もうあれば作らない（ほかの人のファイルを上書きしない）。中身を書き終えてから名前を付ける */
export function createExclusive(file, text, io = nodeFs) {
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  io.writeFileSync(tmp, text);
  try {
    io.linkSync(tmp, file); // もうあれば EEXIST で失敗する
  } catch (e) {
    if (e.code === "EEXIST") { io.rmSync(tmp, { force: true }); return false; }
    // ハードリンクを作れないところでは、確かめてから名前を変える
    if (io.existsSync(file)) { io.rmSync(tmp, { force: true }); return false; }
    io.renameSync(tmp, file);
    return true;
  }
  io.rmSync(tmp, { force: true });
  return true;
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== "ESRCH"; } };
const LOCK_OLD = 10 * 60e3, HOST = `${process.platform}:${hostname()}`, DENIED = ["EPERM", "EACCES", "EBUSY"];
const held = new Set(); // この処理が今持っているロック
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** 残されたロックか：取った処理がもう動いていない、または古すぎる（同じ番号の別の処理かもしれない）。書きかけで読めないもの・別の PC（WSL・コンテナ）のものは、時間だけで決める */
function abandoned(file, io) {
  try {
    const age = Date.now() - io.statSync(file).mtimeMs;
    let by = null;
    try { by = JSON.parse(io.readFileSync(file, "utf8")); } catch {}
    if (age > LOCK_OLD) return true;
    if (!Number.isInteger(by?.pid)) return age > 1e4;
    if (by.host !== HOST) return false;
    return by.pid === process.pid ? !held.has(by.token) : !alive(by.pid); // 自分の番号でも、持っていないなら、放すのに失敗した残り
  } catch { return false; } // もう消えた
}
/** 残されたロックを消す。消す人を 1 人にし、その中でもう一度確かめる（新しいロックまで消さないように） */
function reap(file, io) {
  const guard = `${file}.reap`;
  try { io.writeFileSync(guard, "", { flag: "wx" }); } catch (e) {
    try { if (Date.now() - io.statSync(guard).mtimeMs > 1e4) io.rmSync(guard, { force: true }); } catch {} // 片づけの途中で落ちた残り
    if (e.code === "EEXIST") return;
    throw e;
  }
  try { if (abandoned(file, io)) io.rmSync(file, { force: true }); } finally { try { io.rmSync(guard, { force: true }); } catch {} }
}
/**
 * 同じ作業場所・同じ作業キーの中で、1 つずつ動かすためのロック。取れたら、放す関数を返す。
 * 途中で落ちた処理のロックは、次に取る人が片づける。wait ミリ秒待っても取れなければ止める。
 * 書けない場所（権限がない）では待たず、1 秒ほどで止める
 */
export function lock(dir, name, { wait = 60e3, io = nodeFs } = {}) {
  const file = join(dir, `${name}.lock`), token = randomBytes(8).toString("hex"), until = Date.now() + wait;
  const refuse = (e) => Object.assign(new Stop(`手元（.git の中）に書けない（${e.code}）`), { code: e.code });
  try { io.mkdirSync(dir, { recursive: true }); } catch (e) { throw refuse(e); }
  for (let denied = 0; ; ) {
    let error;
    try {
      io.writeFileSync(file, JSON.stringify({ pid: process.pid, host: HOST, token }), { flag: "wx" });
      held.add(token);
      return () => {
        // Windows では、ほかのプログラムがつかんでいて消せないことがある。消せなくても、次に取るときに残りとして片づく
        for (let k = 0; k < 5; k++) try { if (JSON.parse(io.readFileSync(file, "utf8")).token === token) io.rmSync(file, { force: true }); break; } catch (e) { if (e.code === "ENOENT") break; pause(20); }
        held.delete(token);
      };
    } catch (e) { error = e; }
    // 消している途中の名前にも EPERM・EBUSY が返るので、少しだけ待つ。ロックがないのに続くなら、書けない場所
    if (error.code !== "EEXIST" && !DENIED.includes(error.code)) throw refuse(error);
    let stuck = error.code !== "EEXIST" && !io.existsSync(file) ? error : null;
    if (!stuck && abandoned(file, io)) try { reap(file, io); } catch (e) { stuck = e; }
    if (!stuck) denied = 0;
    else if (Date.now() - (denied ||= Date.now()) > 1000) throw refuse(stuck);
    if (Date.now() > until) throw Object.assign(new Stop(`同じ作業の記録を、ほかの処理が書いている（${Math.round(wait / 1000)} 秒待った）。終わってから、もう一度打つ`), { code: "ELOCKED" });
    pause(25 + Math.random() * 50);
  }
}

export const draftDir = (cwd) => join(git(["rev-parse", "--absolute-git-dir"], { cwd }), "nemu-records");
const fileOf = (dir, key) => join(dir, `${key.replace(/[^a-z0-9-]/g, "")}.json`);

/** { draft, problem }。壊れていれば .prev を読み、壊れたものは消さずに残す */
export function readDraft(dir, key, io = nodeFs) {
  const file = fileOf(dir, key);
  const parse = (f) => { try { const d = JSON.parse(io.readFileSync(f, "utf8")); return d?.schemaVersion === DRAFT_VERSION && d.key === key ? d : null; } catch { return null; } };
  if (!io.existsSync(file)) return { draft: null, problem: null };
  const d = parse(file);
  if (d) return { draft: d, problem: null };
  const prev = io.existsSync(`${file}.prev`) ? parse(`${file}.prev`) : null;
  return { draft: prev, problem: prev ? "下書きが壊れていたので、1 つ前の保存を読んだ（壊れたファイルは残してある）" : "下書きが壊れていて読めない（ファイルは残してある）" };
}
export function writeDraft(dir, draft, io = nodeFs) {
  io.mkdirSync(dir, { recursive: true });
  const file = fileOf(dir, draft.key);
  // 壊れたファイルを上書きする前に、控えを残す（消さない）
  if (io.existsSync(file)) { try { JSON.parse(io.readFileSync(file, "utf8")); } catch { io.copyFileSync(file, `${file}.broken-${Date.now()}`); } }
  atomicWrite(file, `${JSON.stringify(draft, null, 1)}\n`, io, { keep: true });
}

/** 下書きを読み、change(前の下書き) の返したものに書き換える。同時に動いても、どちらの更新も消えない。読むだけのときは書かない */
export function patchDraft(dir, key, change, { wait } = {}) {
  if (readOnly()) { const { draft: prev, problem } = readDraft(dir, key); return { draft: change(prev), prev, problem }; }
  const release = lock(dir, `${key}.draft`, { wait });
  try {
    const { draft: prev, problem } = readDraft(dir, key), draft = change(prev);
    writeDraft(dir, draft);
    return { draft, prev, problem };
  } finally { release(); }
}

/** 今の作業の事実を Git から取る。ネットワークは使わない。origin/main がなければ基準は不明 */
export function facts({ cwd = process.cwd(), base = "origin/main", issue: given } = {}) {
  const top = git(["rev-parse", "--show-toplevel"], { cwd });
  const at = { cwd: top, quiet: true };
  const branch = git(["branch", "--show-current"], at) || "HEAD";
  // ブランチの名前の番号を先に使う。番号のないブランチでだけ、--issue で結びつけられる
  const issue = issueOfBranch(branch) ?? (Number(given) > 0 ? Number(given) : null);
  const head = git(["rev-parse", "HEAD"], at);
  const from = git(["merge-base", base, "HEAD"], at);
  const list = (args) => (git(args, at) ?? "").split("\n").filter(Boolean);
  const dirty = [...new Set([...list(["diff", "--name-only", "--no-renames", "HEAD"]), ...list(["ls-files", "--others", "--exclude-standard"])])];
  const changed = [...new Set([...(from ? list(["diff", "--name-only", "--no-renames", from]) : []), ...dirty])];
  const behind = from ? Number(git(["rev-list", "--count", `${from}..${base}`], at) ?? 0) : null;
  return { top, branch, issue, key: branch === "main" || branch === "HEAD" ? null : workKey({ issue, branch }), head, base: from, behind, dirty, changed };
}

/** 作業場所の今の中身の識別子（Git の tree）。コミットしていない変更・新しいファイルも入る。本物の index は変えない */
export function treeId(cwd) {
  const top = git(["rev-parse", "--show-toplevel"], { cwd });
  const index = git(["rev-parse", "--path-format=absolute", "--git-path", "index"], { cwd: top });
  const tmp = join(tmpdir(), `nemu-index-${process.pid}-${randomBytes(4).toString("hex")}`);
  const env = { ...process.env, GIT_INDEX_FILE: tmp };
  const run = (args) => spawnSync("git", args, { cwd: top, env, encoding: "utf8", windowsHide: true });
  try {
    if (nodeFs.existsSync(index)) nodeFs.copyFileSync(index, tmp);
    if (run(["add", "-A", "--", ":/"]).status !== 0) return null;
    const r = run(["write-tree"]);
    return r.status === 0 ? r.stdout.trim() : null;
  } finally { nodeFs.rmSync(tmp, { force: true }); }
}
/** 試験のときの中身から今までに変わった、記録の要るファイル（every なら、開発記録のほかのすべて）。tree が読めなければ null（分からない） */
export function changedSince(test, { cwd, tree, every = false }) {
  if (!test.tree) return null;
  if (test.tree === tree) return [];
  const out = git(["diff", "--name-only", "--no-renames", test.tree, tree], { cwd, quiet: true });
  return out === null ? null : out.split("\n").filter((f) => f && (every ? !f.startsWith("docs/records/") : needsRecord(f)));
}

/** 下書きを今の事実で更新する。何も消さない（試験と区切りは足すだけ。古いものから押し出す） */
export function updateDraft(prev, f, { ai, session, now = new Date(), state, next, record, test, review } = {}) {
  const at = now.toISOString(), tag = sessionTag(session);
  const d = prev ? structuredClone(prev) : { schemaVersion: DRAFT_VERSION, key: f.key, issue: f.issue, startedAt: at, state: "active", next: "", record: null, sessions: [], tests: [] };
  Object.assign(d, { branch: f.branch, issue: f.issue ?? d.issue, base: f.base, behind: f.behind, head: f.head, dirty: f.dirty.slice(0, MAX_FILES), changed: f.changed.slice(0, MAX_FILES), savedAt: at });
  if (state) d.state = state;
  else if (d.state === "done") d.state = "active"; // 終えた作業の続きをまた始めた
  if (next !== undefined) d.next = scrub(next);
  if (record) d.record = record;
  if (review) d.review = { tree: review.tree ?? null, sha: f.head, at };
  if (ai || session) {
    let s = d.sessions.find((x) => x.tag === tag);
    if (!s) { s = { tag, ai: aiName(ai), startedAt: at }; d.sessions.push(s); }
    if (ai) s.ai = aiName(ai);
    s.lastSeenAt = at;
    d.sessions = d.sessions.slice(-MAX_SESSIONS);
  }
  if (test) d.tests = [...d.tests, { job: String(test.job), name: scrub(test.name, 80), sha: f.head, tree: test.tree ?? null, dirty: f.dirty.length > 0, result: test.result, commands: (test.commands ?? []).map((c) => ({ command: scrub(c.command, 200), status: c.status })), at }].slice(-MAX_TESTS);
  return d;
}

/** 前のセッションが、区切り（pause・finish）なしで終わったか。新しく始めたセッションが、前の保存を引き継ぐとき */
export function interrupted(draft, session) {
  if (!draft || draft.state !== "active") return null;
  // CLI（セッションの ID がない）の呼び出しは、同じ AI の続きかもしれないので数えない
  const last = [...draft.sessions].filter((s) => s.tag !== "cli").sort((a, b) => String(a.lastSeenAt).localeCompare(String(b.lastSeenAt))).at(-1);
  if (!last || !session || last.tag === sessionTag(session)) return null;
  return { ai: last.ai, at: last.lastSeenAt ?? draft.savedAt };
}

/** 試験ごとの最後の結果 */
export function lastTests(draft) {
  const by = new Map();
  for (const t of draft?.tests ?? []) by.set(t.job, t);
  return [...by.values()];
}
