// 着手の予約。GitHub の refs/claims/issue-<番号> を使う（別の台帳やロックのサービスは作らない）。
// 中身はコミットのメッセージ（JSON）。決まりは docs/development/CLAIMS.md、設計は FOUNDATION 8 章と決定 044。
//
// - 初めての予約は ref を作る。同じ名前は 1 つしか作れないので、同時の start は片方だけが通る。
// - 予約を変えるとき（中断・再開・引き取り・終わり）は、読んだときの SHA を親にしたコミットへ、強制しない更新で進める。
//   読んだあとにほかの誰かが書いていれば fast-forward にならず、GitHub が断る（比較して更新する代わり）。
// - 終わりは ref を消さず、state: "done" を書く。次の start は「終了」の続きとして、世代を 1 つ進めて取る。
// - 所有は、AI の名前ではなく ownerId（作業ごとの乱数）と generation（引き取るたびに 1 増える）と、自分が最後に書いた SHA で決める。
//   ownerId などの控え（トークン）は、その作業の worktree の .git の中に置く（コミットされない）。
// - 書き込みの応答が届かなかったときは、失敗と決めずに読み直し、自分のコミットになっているかで決める。
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sessionTag } from "./drafts.mjs";
import { REASONS, explain } from "./model.mjs";
import { issueOfBranch } from "./records.mjs";
import { Stop, api, git } from "./sh.mjs";

export const SCHEMA_VERSION = 2;
/** 予約に書く欄。認証情報・個人名・会話は入れない（ai は道具の種類の名前） */
export const FIELDS = ["schemaVersion", "issue", "generation", "ownerId", "ai", "branch", "state", "base", "scope", "since", "at", "next", "reason", "ended"];
export const STATES = ["active", "paused", "done"];
const HOLD = "claims/hold";
const ref = (n) => `claims/issue-${n}`;

/** 予約の中身が読めなかった。誰かが着手しているかもしれないので、着手しているものとして扱う */
export class Conflict extends Stop {
  constructor(message, current) { super(message); this.current = current; }
}

/**
 * コミットのメッセージを予約にする。
 * - 世代がない前の形（schemaVersion なし）は legacy: true、generation 0、ownerId null
 * - 読めないもの・中の番号やブランチが ref の番号（n）と合わないものは unreadable: true、state "active"（重ねて始めないように。違うブランチを片づけないように）
 */
export function parseClaim(message, n) {
  let c = null;
  try { c = JSON.parse(message); } catch {}
  if (!c || typeof c !== "object" || !c.issue) return n ? { issue: n, ai: "不明", branch: "不明", state: "active", unreadable: true } : null;
  if (n && (c.issue !== n || issueOfBranch(c.branch) !== n)) return { issue: n, ai: c.ai ?? "不明", branch: c.branch ?? "不明", state: "active", unreadable: true };
  if (!c.schemaVersion) return { ...c, schemaVersion: 1, generation: 0, ownerId: null, state: STATES.includes(c.state) ? c.state : "active", legacy: true };
  if (c.schemaVersion > SCHEMA_VERSION || !STATES.includes(c.state) || !Number.isInteger(c.generation) || !c.ownerId) return { issue: c.issue ?? n, ai: c.ai ?? "不明", branch: c.branch ?? "不明", state: "active", unreadable: true };
  return c;
}
const pack = (c) => Object.fromEntries(FIELDS.filter((k) => c[k] !== undefined).map((k) => [k, c[k]]));

/** 書いてよいかを決めない種類の失敗（応答が届かなかった・GitHub が一時的に落ちた）。読み直して決める */
const decided = (e) => /already exists|fast.forward|Reference does not exist|HTTP 4(0[0-9]|2[0-9])/i.test(e.output ?? e.message ?? "");

/** 本物の GitHub。テストは同じ形の模擬を渡す */
export const githubIo = {
  api: (method, path, body) => api(method, path, body),
  tree: () => git(["rev-parse", "origin/main^{tree}"]),
  now: () => new Date().toISOString(),
  newId: () => randomUUID(),
};

/** 続けられない理由（自分の予約のほかに、着手を止めるもの）。i は判定を済ませた Issue。続けてよければ空 */
export function standing(i) {
  if (!i) return ["Issue が見つからない"];
  const codes = i.reasonCodes.filter((c) => !["claimed", "paused"].includes(c));
  return codes.some((c) => REASONS[c]?.[0] === "block") ? explain({ ...i, reasonCodes: codes }, { only: "block" }) : [];
}

export function claimsWith(io = githubIo) {
  function read(n) {
    const list = io.api("GET", `git/matching-refs/${ref(n)}`) ?? [];
    const hit = list.find((r) => r.ref === `refs/${ref(n)}`);
    if (!hit) return null;
    return { ...parseClaim(io.api("GET", `git/commits/${hit.object.sha}`)?.message, n), sha: hit.object.sha };
  }

  /** 新しい自動の予約を止めているか（本人が refs/claims/hold を作ったとき） */
  const held = () => (io.api("GET", `git/matching-refs/${HOLD}`) ?? []).some((r) => r.ref === `refs/${HOLD}`);

  /** 読み直す。通信が切れていれば少し待たずに数回だけ試し、それでも読めなければ null ではなく undefined を返す（分からない） */
  function reread(n) {
    for (let k = 0; k < 3; k++) { try { return read(n); } catch {} }
    return undefined;
  }

  /**
   * from（読んだときの SHA。初めてなら null）から next へ書く。返すのは next に新しい sha を付けたもの。
   * 断られた・結果が分からないときは、読み直してから理由を付けて止める。
   */
  function write(n, from, next) {
    const body = pack(next);
    const sha = io.api("POST", "git/commits", { message: JSON.stringify(body), tree: io.tree(), parents: from ? [from] : [] }).sha;
    let error = null;
    try {
      if (from) io.api("PATCH", `git/refs/${ref(n)}`, { sha, force: false });
      else io.api("POST", "git/refs", { ref: `refs/${ref(n)}`, sha });
    } catch (e) { error = e; }
    if (!error) return { ...body, sha };
    const now = reread(n);
    if (now?.sha === sha) return { ...body, sha }; // 書けていた（応答だけが届かなかった）
    if (now === undefined) throw new Stop(`#${n} の予約を書いた結果が分からない（${error.message.slice(0, 200)}）。自動ではやり直さない。status で確かめてから続ける`);
    if ((now?.sha ?? null) === from && !decided(error)) throw new Stop(`#${n} の予約を書けなかった。予約は読んだときのまま（${error.message.slice(0, 200)}）`);
    throw new Conflict(changed(n, now), now);
  }
  const changed = (n, now) => now
    ? `#${n} の予約は、読んだあとにほかの誰かが書き換えた（今：${now.ai}、${now.branch}、${now.state}${now.generation != null ? `、世代 ${now.generation}` : ""}）。自分の予約ではなくなっているので、書かずに止めた`
    : `#${n} の予約は、読んだあとに消えた（前の版の道具の finish か、手で消したかもしれない）。書かずに止めた`;

  /** 新しく取る。ないときは作り、「終了」のときは続きとして世代を進める。ほかは止める */
  function take({ issue, ai, branch, base = null, scope = [], next = "" }) {
    if (held()) throw new Stop("新しい着手の予約は止められている（refs/claims/hold がある）。本人が外すまで start しない");
    const cur = read(issue);
    if (cur && cur.state !== "done") {
      const why = cur.unreadable ? "中身が読めない予約がある。本人に確かめる" : `すでに ${cur.ai} が${cur.state === "paused" ? "中断している" : "着手している"}（${cur.branch}、${cur.at ?? ""}）。続きをするなら resume、別の作業なら status で選び直す`;
      throw new Conflict(`#${issue} は、${why}`, cur);
    }
    const now = io.now();
    const claim = { schemaVersion: SCHEMA_VERSION, issue, generation: (cur?.generation ?? 0) + 1, ownerId: io.newId(), ai, branch, state: "active", base, scope, since: now, at: now, next };
    return write(issue, cur?.sha ?? null, claim);
  }

  /** 自分の予約を変える（中断・作業中の更新）。所有は呼ぶ前に owns で確かめる */
  const update = (claim, changes) => write(claim.issue, claim.sha, { ...claim, ...changes, at: io.now() });

  /** 引き取る（中断から続ける・止まった作業を引き取る・前の形を今の形にする）。世代を進め、所有者を替える */
  function takeover(claim, { ai, reason = "", state = "active" }) {
    if (claim.unreadable) throw new Conflict(`#${claim.issue} の予約は中身が読めない。本人に確かめる`, claim);
    if (claim.state === "done") throw new Conflict(`#${claim.issue} の予約は終わっている。start で始める`, claim);
    const now = io.now();
    return write(claim.issue, claim.sha, { ...claim, schemaVersion: SCHEMA_VERSION, generation: (claim.generation ?? 0) + 1, ownerId: io.newId(), ai, state, reason, since: now, at: now, ...(state === "done" ? { ended: now } : {}) });
  }

  /** 中断を書き、控えを残す。控えだけを保存できなければ、予約は中断のまま lost に理由を返す（中断は、控えがなくても続けられる） */
  function pause(claim, changes, keep) {
    const after = update(claim, { ...changes, state: "paused" });
    try { keep(after); return { claim: after, lost: "" }; } catch (e) { return { claim: after, lost: e.message.slice(0, 120) }; }
  }

  /** 終える。ref は消さずに「終了」を書く */
  const end = (claim, { reason = "" } = {}) => { const now = io.now(); return write(claim.issue, claim.sha, { ...claim, state: "done", reason, at: now, ended: now }); };

  /**
   * 取ってから work(予約) を動かす。work が失敗したら、自分が書いたままの予約だけを「終了」にする。
   * ほかの誰かが書いていたら触らず、そのことを理由に足す。
   */
  async function begin(claim, work) {
    const mine = take(claim);
    try { return await work(mine); } catch (e) {
      let note;
      try {
        const now = read(claim.issue);
        if (now?.sha === mine.sha && now.ownerId === mine.ownerId) { end(now, { reason: "start の途中で止まった" }); note = "自分の予約は「終了」にした"; }
        else note = now ? "予約はほかの誰かが書き換えていたので、触っていない" : "予約は消えていた";
      } catch (f) { note = `自分の予約を片づけられなかった（${f.message.slice(0, 120)}）。status で確かめ、finish ${claim.issue} で終える`; }
      if (e instanceof Error) e.message = `${e.message}\n${note}`;
      throw e;
    }
  }

  /**
   * 続ける・引き取る（resume）。中断のあいだに前提が変わっていないかを、書く前と書いたあとに確かめる。
   * look()：今の Issue（判定を済ませたもの）を読む。prepare()：作業場所の用意。keep(予約)：控えを残す。drop(予約)：その予約の控えを消す（同じ場所に、ほかの担当の控えがあれば触らない）。
   * 書く前に止まれば、予約は変わらない。書いたあとに変わっていれば、自分が書いたままの予約だけを、読んだときの状態に戻す
   */
  async function renew(claim, { mine = false, ai, reason = "", look, prepare = () => {}, keep = () => {}, drop = () => {} }) {
    const n = claim.issue, before = standing(await look());
    if (before.length) throw new Stop(`#${n} は続けられない：${before.join("。")}。予約は変えていない`);
    await prepare();
    const after = mine ? update(claim, {}) : takeover(claim, { ai, reason });
    let why;
    try {
      keep(after);
      const i = await look();
      why = standing(i);
      if (!why.length && i.claim?.ownerId !== after.ownerId) why = ["予約をほかの誰かが書き換えた"];
    } catch (e) { why = [`確かめ直せなかった（${e.message.slice(0, 200)}）`]; }
    if (!why.length) return after;
    let note;
    try {
      const now = read(n);
      if (now?.sha !== after.sha) { drop(after); note = "予約はほかの誰かが書き換えていたので、触っていない"; }
      else {
        // 世代は戻さない（前の担当の控えは、もう使えないまま）。自分の予約だったときだけ、控えを持ち続ける
        const back = write(n, after.sha, { ...after, ai: claim.ai, state: claim.state, next: claim.next, reason: claim.reason, since: claim.since, at: claim.at });
        let lost = "";
        if (mine) try { keep(back); } catch (e) { lost = `。控えを保存できなかった（${e.message.slice(0, 120)}）。${retake(n)}`; } else drop(after);
        note = `予約は「${claim.state === "paused" ? "中断" : "作業中"}」（${claim.ai}）に戻した${mine ? "" : `。前の担当の控えは、もう使えない：${claim.ai} が続けるには resume ${n}${claim.state === "paused" ? "" : " --take --reason 理由"} で取り直す`}${lost}`;
      }
    } catch (e) { note = `予約を戻せなかった（${e.message.slice(0, 120)}）。status で確かめ、作業中のままなら、${retake(n)}`; }
    throw new Stop(`#${n} は、予約を書くあいだに状態が変わった：${why.join("。")}\n${note}`);
  }

  return { read, held, write, take, update, takeover, pause, end, begin, renew };
}

const io = claimsWith();
export const { read, held, take, update, takeover, pause, end, begin, renew } = io;

/** 控えを失ったときの戻し方 */
export const retake = (n) => `空き容量などを直してから resume ${n} --take --reason "控えの取り直し" で取り直す`;

/** start の控えを残す。保存できなければ、予約を終えさせる（begin）ために止める */
export function keepOrStop(keep, claim) {
  try { keep(claim); } catch (e) { throw new Stop(`予約の控えを保存できなかった（${e.message.slice(0, 120)}）。空き容量などを直してから start ${claim.issue} をやり直す`); }
}

/** 今のセッションの印（ID そのものは残さない）。AI の道具が ID を渡していなければ null */
export const currentSession = (env = process.env) => { const id = env.CLAUDE_CODE_SESSION_ID || env.CODEX_THREAD_ID; return id ? sessionTag(id) : null; };

/**
 * 自分の予約か。理由を返す。持ち主の単位は worktree（同じ clone なら、どこから打っても、続きの別のセッションでもよい）。
 * ただし、同じ worktree の中で引き取られた前のセッション（token.replaced）は、控えが新しくなっていても通さない。token はその作業の worktree の控え（loadToken）
 * 名前（ai）は見ない。ownerId・世代・自分が最後に書いた SHA がすべて合うときだけ自分のもの
 */
export function owns(claim, token, session = currentSession()) {
  if (!claim) return { ok: false, why: "予約がない" };
  if (claim.unreadable) return { ok: false, why: "予約の中身が読めない" };
  if (claim.legacy) return { ok: false, why: "前の形の予約（世代と所有者がない）。resume --take --reason で今の形にしてから" };
  if (claim.state === "done") return { ok: false, why: "予約はもう終わっている" };
  if (!token) return { ok: false, why: "この PC のこの作業場所には、予約の控えがない（別の PC か、ほかの AI が取った予約）" };
  if (token.ownerId !== claim.ownerId || token.generation !== claim.generation) return { ok: false, why: `予約は引き取られている（今：${claim.ai}、世代 ${claim.generation}。控え：世代 ${token.generation}）` };
  if (token.sha !== claim.sha) return { ok: false, why: "自分が最後に書いたあとに、ほかの誰かが予約を書いた（前の版の道具かもしれない）" };
  if (session && token.replaced?.includes(session)) return { ok: false, why: `この予約は、同じ作業場所の別のセッションに引き取られている（今：${claim.ai}、世代 ${claim.generation}）` };
  return { ok: true, why: "" };
}

/** 作業中の自分の予約の続きか（世代を進めない）。別のセッションが --take と書いたときは、同じ worktree でも引き取り（世代を進め、前のセッションを止める） */
export function continues(claim, token, { take = false, session = currentSession() } = {}) {
  return claim.state === "active" && owns(claim, token, session).ok && !(take && !(session && token.sessions?.includes(session)));
}

// ---- 控え（トークン）。worktree ごとの .git の中に置き、コミットされない ----
const tokenFile = (gitDir, n) => join(gitDir, "nemu-claims", `issue-${n}.json`);
export function saveToken(gitDir, claim, session = currentSession()) {
  const file = tokenFile(gitDir, claim.issue), old = readToken(gitDir, claim.issue), taken = old && old.ownerId !== claim.ownerId;
  // sessions：この世代の控えを書いたセッション。引き取られたら、全員を replaced に移す。取り直した本人は外す
  const now = session ? [session] : [], sessions = [...new Set([...(taken ? [] : old?.sessions ?? []), ...now])].slice(-20);
  const replaced = [...new Set([...(old?.replaced ?? []), ...(taken ? old.sessions ?? [] : [])])].filter((s) => s !== session).slice(-50);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(`${file}.${process.pid}`, JSON.stringify({ issue: claim.issue, generation: claim.generation, ownerId: claim.ownerId, sha: claim.sha, branch: claim.branch, sessions, replaced }));
  renameSync(`${file}.${process.pid}`, file);
}
function readToken(gitDir, n) {
  if (!gitDir) return null;
  const file = tokenFile(gitDir, n);
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}
/** 控え。消したあとに残る「引き取られたセッション」だけのものは、控えではない */
export const loadToken = (gitDir, n) => { const t = readToken(gitDir, n); return t?.ownerId ? t : null; };
/** その予約を書いた控えのままのときだけ消す（同じ PC・同じ作業場所で、ほかの担当が引き取って置いた控えを消さない） */
export const dropOwnToken = (gitDir, claim) => { const t = loadToken(gitDir, claim.issue); if (t?.ownerId === claim.ownerId && t.sha === claim.sha) dropToken(gitDir, claim.issue); };
/** 控えを消す。書いたセッションは、次に別のセッションが取ったあとで遅れて動かないように、引き取られた側として覚えておく */
export function dropToken(gitDir, n) {
  const t = readToken(gitDir, n);
  if (!t) return gitDir && rmSync(tokenFile(gitDir, n), { force: true });
  const replaced = [...new Set([...(t.replaced ?? []), ...(t.sessions ?? [])])].slice(-50);
  // 上書きできなければ、控えを残すより消す
  try { if (!replaced.length) throw new Error("覚えておくものがない"); writeFileSync(tokenFile(gitDir, n), JSON.stringify({ issue: n, replaced })); } catch { rmSync(tokenFile(gitDir, n), { force: true }); }
}
