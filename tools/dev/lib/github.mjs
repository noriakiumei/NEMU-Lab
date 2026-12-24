// GitHub から Issue・PR・着手の予約を読む。鍵は gh が持っているものを使い、このプログラムは受け取らない。
// 取れなかったものは「ない」「依存なし」にせず、quality.gaps に書いて、判定（model.mjs）が着手を止める。
// 取得の決まりは docs/development/ISSUES.md の「取得の完全さ」。
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.mjs";
import { SCHEMA, build, sameRepo } from "./model.mjs";
import { Stop, ghRaw, readOnly, stateDir } from "./sh.mjs";
import { parseClaim } from "./claims.mjs";

const DAY = 864e5, CACHE_VERSION = 2, CACHE_MAX_AGE = 7 * DAY, LOOKUP_CHUNK = 40, LOOKUP_ROUNDS = 6;

/** 取れなかった理由。kind：auth・permission・rate-limit・network・not-found・partial・changed・corrupt・unknown */
export class FetchError extends Stop {
  constructor(kind, message) { super(message); this.kind = kind; }
}
export const KIND_TEXT = { auth: "gh のログインが切れている（gh auth login）", permission: "権限が足りない", "rate-limit": "API の利用制限", network: "通信に失敗した", "not-found": "見つからない", partial: "途中までしか取れなかった", changed: "読む途中で一覧が変わった", corrupt: "手元の控えが壊れていた", unknown: "原因の分からない失敗" };

export function errorKind(text) {
  const t = String(text ?? "");
  if (/HTTP 401|Bad credentials|gh auth login|authentication|not logged/i.test(t)) return "auth";
  if (/rate limit|RATE_LIMITED|abuse detection|secondary/i.test(t)) return "rate-limit";
  if (/HTTP 403|FORBIDDEN|Resource not accessible|insufficient|scope/i.test(t)) return "permission";
  if (/NOT_FOUND|Could not resolve/i.test(t)) return "not-found";
  if (/HTTP 5\d\d|Bad Gateway|Service Unavailable|timed? ?out|ETIMEDOUT|ECONN|ENOTFOUND|EAI_AGAIN|dial tcp|connection|network|EOF|socket/i.test(t)) return "network";
  return "unknown";
}

/** 本物の GitHub。テストは同じ形（query・rest）の模擬を渡す */
export const ghClient = {
  query(query, variables) {
    const r = ghRaw(["api", "graphql", "--input", "-"], { input: JSON.stringify({ query, variables }) });
    if (r.error) throw new FetchError("network", `gh を動かせない：${r.error}`);
    let body = null;
    try { body = JSON.parse(r.stdout); } catch {}
    // gh は errors があると失敗で終わるが、data も返している（部分的な応答）。両方を渡して、呼ぶ側で分ける
    if (body && typeof body === "object" && ("data" in body || "errors" in body)) return body;
    throw new FetchError(errorKind(`${r.stderr}${r.stdout}`), (r.stderr || r.stdout).trim().slice(0, 300));
  },
  rest(path) {
    const r = ghRaw(["api", "--paginate", "--slurp", path]);
    if (r.error) throw new FetchError("network", `gh を動かせない：${r.error}`);
    if (r.status !== 0) throw new FetchError(errorKind(`${r.stderr}${r.stdout}`), (r.stderr || r.stdout).trim().slice(0, 300));
    try { return JSON.parse(r.stdout).flat(); } catch { throw new FetchError("partial", `${path} の応答が壊れている`); }
  },
};

const [owner, name] = config.repo.split("/");
const VARS = "$owner:String!,$name:String!";

/** GraphQL を 1 回。存在しない番号（別名ごとの NOT_FOUND）だけは許し、ほかの errors は種類を付けて投げる */
function ask(client, query, variables = {}, { allowMissing = false } = {}) {
  const res = client.query(query, { owner, name, ...variables });
  const errors = res?.errors ?? [];
  const missing = allowMissing ? errors.filter((e) => e.type === "NOT_FOUND" && e.path?.length > 1) : [];
  const other = errors.filter((e) => !missing.includes(e));
  if (other.length || !res?.data) throw new FetchError(other.length ? errorKind(other.map((e) => `${e.type ?? ""} ${e.message ?? ""}`).join(" ")) : "partial", other.map((e) => e.message).join(" / ").slice(0, 300) || "data がない");
  return { data: res.data, missing: missing.map((e) => e.path[e.path.length - 1]) };
}

// 入れ子の接続。上限で切れたら（hasNextPage）、続きを読む。読めなければ partial にする
const NESTED = {
  labels: { key: "labels", first: 50, fields: "name", pick: (n) => n.name },
  assignees: { key: "assignees", first: 20, fields: "login", pick: (n) => n.login },
  blockedBy: { key: "blockedBy", first: 100, fields: "number state stateReason(enableDuplicate: true) repository { nameWithOwner }", pick: (b) => ({ number: b.number, repo: b.repository?.nameWithOwner ?? null, state: b.state, stateReason: b.stateReason ?? null }) },
  closedByPullRequestsReferences: { key: "prs", first: 20, args: "includeClosedPrs: true", fields: "number title state isDraft url repository { nameWithOwner }", keep: (p) => p, // 別のリポジトリの PR は、同じ番号でも混ぜない
    pick: (p) => (sameRepo(p.repository?.nameWithOwner, config.repo) ? { number: p.number, title: p.title, state: p.state, isDraft: p.isDraft, url: p.url } : null) },
};
const conn = (k, after = "") => `${k}(first: ${NESTED[k].first}${NESTED[k].args ? `, ${NESTED[k].args}` : ""}${after}) { totalCount pageInfo { hasNextPage endCursor } nodes { ${NESTED[k].fields} } }`;
export const ISSUE = `id number title state stateReason(enableDuplicate: true) body createdAt updatedAt closedAt
  parent { number repository { nameWithOwner } } milestone { title dueOn }
  ${Object.keys(NESTED).map((k) => conn(k)).join("\n  ")}`;

function slim(i) {
  const row = {
    id: i.id, number: i.number, title: i.title, state: i.state, stateReason: i.stateReason ?? null, body: i.body ?? "",
    createdAt: i.createdAt, updatedAt: i.updatedAt, closedAt: i.closedAt ?? null, milestone: i.milestone ?? null,
    parent: i.parent ? { number: i.parent.number, repo: i.parent.repository?.nameWithOwner ?? null } : null, partial: [], more: {},
  };
  for (const [k, spec] of Object.entries(NESTED)) {
    const c = i[k];
    row[spec.key] = [];
    const p = c ? addPage(row, spec, c) : { count: 0, total: null, after: null };
    // 続きがある・足りないものは、completeNested が続きを読むか、partial にする
    if (p.after || p.count !== p.total) row.more[k] = p;
  }
  return row;
}

/** 入れ子の 1 ページを足す。返すのは { count: 読めた件数, total: GitHub の言う件数, after: 続きの場所 }。続きがあるのに場所がなければ、件数が合わないままになる */
function addPage(row, spec, c, count = 0) {
  const nodes = (c.nodes ?? []).filter(Boolean);
  row[spec.key].push(...nodes.map(spec.pick).filter(spec.keep ?? (() => true)));
  const more = c.pageInfo?.hasNextPage;
  return { count: count + nodes.length, total: more === undefined || (more && !c.pageInfo.endCursor) ? null : c.totalCount ?? null, after: more ? c.pageInfo.endCursor || null : null };
}

/** 上限で切れた入れ子の続きを読む。続きの場所がない・読めた件数が GitHub の言う件数と合わないなら partial にする */
function completeNested(client, rows, gaps) {
  for (const row of rows) {
    for (const [k, first] of Object.entries(row.more ?? {})) {
      const spec = NESTED[k];
      try {
        let p = first;
        for (let guard = 0; p.after; guard++) {
          if (!row.id || guard > 1000) throw new FetchError("partial", "続きが読めない");
          const { data } = ask(client, `query($id:ID!,$after:String){node(id:$id){... on Issue{${conn(k, ", after: $after")}}}}`, { id: row.id, after: p.after }); // 使わない変数を宣言すると、GitHub が断る
          const c = data.node?.[k];
          if (!c) throw new FetchError("partial", `${k} の続きがない`);
          p = addPage(row, spec, c, p.count);
        }
        if (p.count !== p.total) throw new FetchError("partial", `${k} の件数が合わない`);
      } catch (e) {
        if (e.kind === "auth") throw e;
        row.partial.push(spec.key);
        gaps.push({ what: `#${row.number} の ${spec.key}`, kind: e.kind ?? "unknown", n: row.number, field: spec.key });
      }
    }
    delete row.more;
  }
}

/** Issue の一覧を、ページの終わりまで読む。作った順に並べ、読む途中で順番が動かないようにする */
function listIssues(client, filter) {
  const rows = [];
  let total = 0;
  for (let after = null, guard = 0; ; guard++) {
    const { data } = ask(client, `query(${VARS},$after:String){repository(owner:$owner,name:$name){issues(first:100,after:$after,orderBy:{field:CREATED_AT,direction:ASC},${filter}){totalCount pageInfo{hasNextPage endCursor} nodes{${ISSUE}}}}}`, { after });
    const page = data.repository?.issues;
    if (!page) throw new FetchError("partial", "Issue の一覧がない");
    rows.push(...(page.nodes ?? []).filter(Boolean).map(slim));
    total = page.totalCount ?? rows.length;
    if (!page.pageInfo?.hasNextPage) break;
    if (!page.pageInfo.endCursor || guard > 10000) throw new FetchError("partial", "ページの続きが取れない");
    after = page.pageInfo.endCursor;
  }
  return { rows, total };
}

/** 開いている Issue を読む。件数が合わない（読む途中で開閉が変わった）ら 1 回だけ読み直す */
function readOpen(client, gaps) {
  for (let tries = 0; ; tries++) {
    const { rows, total } = listIssues(client, "states:OPEN");
    const unique = new Set(rows.map((r) => r.number)).size;
    if (unique === rows.length && rows.length === total) return rows;
    if (tries) {
      gaps.push({ what: `開いている Issue の一覧（${rows.length} 件を読み、GitHub は ${total} 件と言う）`, kind: "changed", blocksAll: true });
      return rows;
    }
  }
}

/** 閉じた Issue の控え。判定に要る欄だけを残し、本文・担当者は残さない */
const CACHED = ["number", "title", "state", "stateReason", "labels", "parent", "blockedBy", "prs", "milestone", "createdAt", "updatedAt", "closedAt", "partial"];
const cacheRow = (r) => Object.fromEntries(CACHED.map((k) => [k, r[k]]));
const validRow = (r) => r && Number.isInteger(r.number) && typeof r.state === "string" && Array.isArray(r.blockedBy) && Array.isArray(r.labels);

/** 控えを消す。手元に書けないだけなら、読む仕事は止めない */
export const dropCache = (file) => { if (!readOnly()) try { rmSync(file, { force: true }); } catch {} };

export function readCache(file, now = Date.now()) {
  if (!existsSync(file)) return { saved: null };
  try {
    if (now - statSync(file).mtimeMs > CACHE_MAX_AGE) { dropCache(file); return { saved: null, note: "old" }; }
    const saved = JSON.parse(readFileSync(file, "utf8"));
    // 前の版（本文入り）は読まずに消す
    if (saved?.version !== CACHE_VERSION) { dropCache(file); return { saved: null, note: "version" }; }
    if (!sameRepo(saved.repo, config.repo) || !Number.isFinite(saved.at) || !Number.isFinite(saved.full) || typeof saved.rows !== "object" || !Object.values(saved.rows).every(validRow)) throw new Error("形が違う");
    return { saved };
  } catch {
    dropCache(file);
    return { saved: null, note: "corrupt" };
  }
}

function writeCache(file, data) {
  mkdirSync(join(file, ".."), { recursive: true });
  // ほかの worktree と同時に書いても壊れないように、別名で書いてから置き換える
  const tmp = `${file}.${process.pid}`;
  try { writeFileSync(tmp, JSON.stringify(data)); renameSync(tmp, file); } catch (e) { try { rmSync(tmp, { force: true }); } catch {} throw e; }
}

/** 開いている Issue は毎回ぜんぶ読む。閉じた Issue は増え続けるので、控えとの差だけを読む（1 日に 1 回は読み直す） */
function readIssues(client, { fresh, file, now, gaps, notices, write }) {
  const { saved: kept, note } = fresh ? { saved: null } : readCache(file, now);
  if (note === "corrupt") gaps.push({ what: "閉じた Issue の手元の控え（読み直した）", kind: "corrupt" });
  const saved = kept && now - kept.full <= DAY ? kept : null;
  const open = readOpen(client, gaps);
  let closed = saved ? { ...saved.rows } : {}, closedOk = true;
  try {
    const since = saved && new Date(saved.at - 6e5).toISOString();
    for (const i of listIssues(client, `states:CLOSED${since ? `,filterBy:{since:"${since}"}` : ""}`).rows) closed[i.number] = i;
  } catch (e) {
    if (e.kind === "auth" || e.kind === "permission") throw e;
    closedOk = false;
    gaps.push({ what: "閉じた Issue の一覧（依存先は 1 件ずつ確かめる）", kind: e.kind ?? "unknown" });
  }
  completeNested(client, [...open, ...Object.values(closed).filter((r) => r.more)], gaps);
  // 依存を取り切れなかった閉じた Issue を控えに残したら、次は全部を読み直す（1 日のあいだ、足りないまま使わない）。判定に要らない欄だけなら、読み直さない
  const short = Object.values(closed).some((r) => r.partial?.includes("blockedBy"));
  for (const i of open) delete closed[i.number];
  // 控えを書けないのは手元の失敗で、GitHub から読めなかったのではない。読んだ結果はそのまま使う
  if (closedOk && !readOnly()) try { write(file, { version: CACHE_VERSION, repo: config.repo, at: now, full: short ? 0 : saved?.full ?? now, rows: Object.fromEntries(Object.values(closed).map((r) => [r.number, cacheRow(r)])) }); } catch (e) { notices.push(`手元の控え（.git/nemu-dev/）に書けなかった（${e.code ?? "理由は不明"}）。GitHub からは読めている。次も同じだけ読み直すので、遅くなるだけ`); }
  // 閉じた一覧が読めなかったら、控えの行は信じない（依存先として出てきたら 1 件ずつ読み直す）
  const trusted = new Set([...open.map((r) => r.number), ...(closedOk ? Object.keys(closed).map(Number) : [])]);
  return { rows: [...open, ...(closedOk ? Object.values(closed) : [])], trusted, cacheAt: saved?.at ?? now };
}

/** 依存先・親として出てきたのに一覧にない番号を、1 件ずつ（まとめて）確かめる。閉じた中間の、さらに先もたどる */
export function resolveRefs(client, rows, trusted, gaps) {
  const byN = new Map(rows.filter((r) => trusted.has(r.number)).map((r) => [r.number, r])), others = {};
  const refs = (r) => [...(r.blockedBy ?? []).filter((b) => sameRepo(b.repo ?? config.repo, config.repo)).map((b) => b.number), ...(r.parent && sameRepo(r.parent.repo ?? config.repo, config.repo) ? [r.parent.number] : [])];
  for (let round = 0; ; round++) {
    const want = [...new Set([...byN.values()].flatMap(refs))].filter((n) => !byN.has(n) && !others[n]);
    if (!want.length) break;
    if (round >= LOOKUP_ROUNDS) {
      for (const n of want) others[n] = { type: "Unknown", why: "too-deep" };
      gaps.push({ what: `依存先 ${want.length} 件（たどる段が多すぎる）`, kind: "partial" });
      break;
    }
    for (let k = 0; k < want.length; k += LOOKUP_CHUNK) {
      const chunk = want.slice(k, k + LOOKUP_CHUNK);
      try {
        const q = chunk.map((n) => `i${n}: issueOrPullRequest(number: ${n}) { __typename ... on Issue { ${ISSUE} } ... on PullRequest { state } }`).join("\n");
        const { data, missing } = ask(client, `query(${VARS}){repository(owner:$owner,name:$name){${q}}}`, {}, { allowMissing: true });
        const found = [];
        for (const n of chunk) {
          const x = data.repository?.[`i${n}`];
          if (missing.includes(`i${n}`)) others[n] = { type: "Missing" };
          else if (!x) others[n] = { type: "Unknown", why: "partial" };
          else if (x.__typename === "PullRequest") others[n] = { type: "PullRequest", state: x.state };
          else { const row = slim(x); found.push(row); byN.set(n, row); }
        }
        completeNested(client, found, gaps);
      } catch (e) {
        if (e.kind === "auth") throw e;
        for (const n of chunk) others[n] = { type: "Unknown", why: e.kind ?? "unknown" };
        gaps.push({ what: `依存先 ${chunk.map((n) => `#${n}`).join("・")} の状態`, kind: e.kind ?? "unknown" });
      }
    }
  }
  return { rows: [...byN.values()], others };
}

/** 1 つの接続を、ページの終わりまで読む（ブランチ・開いた PR） */
function listAll(client, field, fields) {
  const out = [];
  for (let after = null, guard = 0; ; guard++) {
    const { data } = ask(client, `query(${VARS},$after:String){repository(owner:$owner,name:$name){list: ${field.replace("$AFTER", "after:$after")}{pageInfo{hasNextPage endCursor} nodes{${fields}}}}}`, { after });
    const page = data.repository?.list;
    if (!page) throw new FetchError("partial", "一覧がない");
    out.push(...(page.nodes ?? []).filter(Boolean));
    if (!page.pageInfo?.hasNextPage) return out;
    if (!page.pageInfo.endCursor || guard > 1000) throw new FetchError("partial", "ページの続きが取れない");
    after = page.pageInfo.endCursor;
  }
}

/** 着手の予約。GraphQL の refs には refs/claims/ が出ないので、場所は REST で、中身は GraphQL でまとめて読む。
 *  「終了」（state: done）も返す。判定に渡すのは、終わっていないもの（live）だけ */
function readClaims(client, heads) {
  const all = client.rest(`repos/${config.repo}/git/matching-refs/claims/`), found = all.filter((r) => /\/issue-\d+$/.test(r.ref));
  const hold = all.some((r) => r.ref === "refs/claims/hold");
  if (!found.length) return { claims: {}, hold };
  const query = found.map(({ object }, k) => `c${k}:object(oid:"${object.sha}"){... on Commit{message}}`).join(" ");
  const rows = ask(client, `query(${VARS}){repository(owner:$owner,name:$name){${query}}}`).data.repository;
  const claims = {};
  found.forEach(({ ref, object }, k) => {
    // 中身が読めなくても、予約があることは見せる。見えないと重ねて始めてしまう
    const issue = Number(/issue-(\d+)$/.exec(ref)?.[1]);
    if (!issue) return;
    const c = parseClaim(rows[`c${k}`]?.message, issue);
    claims[issue] = { ...c, issue, sha: object.sha, lastCommit: heads.get(c.branch) ?? null };
  });
  return { claims, hold };
}

/** 本文の Depends on のうち、GitHub の依存と照合を終えたもの（dependency-migration.json） */
export function readMigrated() {
  try {
    const m = JSON.parse(readFileSync(fileURLToPath(new URL("../dependency-migration.json", import.meta.url)), "utf8"));
    return sameRepo(m.repo, config.repo) ? m.reconciled ?? {} : {};
  } catch { return {}; }
}

/**
 * GitHub から読み、判定まで済ませる。
 * client：{ query, rest }（既定は gh）。cacheDir：閉じた Issue の控えの置き場所（既定は .git/nemu-dev）
 * notices：手元の失敗（控えを書けない）など、判定に関わらない知らせ。
 * 開いている Issue が読めなければ投げる（何も言えない）。ほかは quality.gaps に書いて続ける。
 */
export function load({ fresh = false, client = ghClient, cacheDir, now = Date.now(), migrated, write = writeCache } = {}) {
  const gaps = [], notices = [], file = join(cacheDir ?? stateDir(), "closed.json");
  let read;
  try {
    read = readIssues(client, { fresh, file, now, gaps, notices, write });
  } catch (e) {
    // ログインや権限が切れたら、控えも読まずに消す
    if (e.kind === "auth" || e.kind === "permission") dropCache(file);
    throw new FetchError(e.kind ?? "unknown", `GitHub から Issue を読めなかった（${KIND_TEXT[e.kind] ?? e.message}）。着手の判定はしない。GitHub の画面で確かめる：https://github.com/${config.repo}/issues${e.message ? `\n${e.message}` : ""}`);
  }
  const { rows, others } = resolveRefs(client, read.rows, read.trusted, gaps);
  let heads = new Map(), prs = [];
  try {
    heads = new Map(listAll(client, `refs(refPrefix:"refs/heads/",first:100,$AFTER,orderBy:{field:TAG_COMMIT_DATE,direction:DESC})`, "name target{... on Commit{committedDate}}").map((h) => [h.name, h.target?.committedDate]));
  } catch (e) { if (e.kind === "auth") throw e; gaps.push({ what: "ブランチの一覧（古い着手の判定に使う）", kind: e.kind ?? "unknown" }); }
  try {
    // checks は先頭のコミットの CI の結果（SUCCESS・FAILURE・PENDING など、なければ null）。マップの「PR と検証」に出す
    prs = listAll(client, "pullRequests(states:OPEN,first:100,$AFTER)", "number title isDraft url headRefName updatedAt commits(last:1){nodes{commit{statusCheckRollup{state}}}}").map(({ commits, ...p }) => ({ ...p, checks: commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null }));
  } catch (e) { if (e.kind === "auth") throw e; gaps.push({ what: "開いている PR の一覧", kind: e.kind ?? "unknown" }); }
  let claims = {}, claimHold = false;
  try { ({ claims, hold: claimHold } = readClaims(client, heads)); } catch (e) {
    if (e.kind === "auth") throw e;
    // 予約が読めないと、ほかの AI が着手していないと言えない
    gaps.push({ what: "着手の予約", kind: e.kind ?? "unknown", blocksAll: true });
  }
  // 終わった予約は、ないものとして判定する（次の start は「終了」の続きとして取る）
  const live = Object.fromEntries(Object.entries(claims).filter(([, c]) => c.state !== "done"));
  const quality = { status: gaps.some((g) => g.blocksAll) ? "unknown" : gaps.length ? "partial" : "complete", gaps };
  const at = new Date(now).toISOString();
  const basis = { schema: SCHEMA, fetchedAt: at, closedCacheAt: new Date(read.cacheAt).toISOString(), newestUpdate: rows.reduce((m, r) => (r.updatedAt > m ? r.updatedAt : m), "") || null };
  return { ...build({ issues: rows, claims: live, others, quality, migrated: migrated ?? readMigrated() }, config, now), prs, heads: [...heads.keys()], claims: live, ended: Object.values(claims).filter((c) => c.state === "done"), claimHold, at, basis, notices, repo: config.repo };
}
