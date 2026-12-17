// GitHub から Issue・PR・着手の予約を読む。鍵は gh が持っているものを使い、このプログラムは受け取らない。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.mjs";
import { build } from "./model.mjs";
import { graphql, stateDir } from "./sh.mjs";

const [owner, name] = config.repo.split("/");
const ISSUE = `number title state stateReason body createdAt updatedAt closedAt
  parent { number } milestone { title dueOn }
  labels(first: 30) { nodes { name } } assignees(first: 10) { nodes { login } }
  blockedBy(first: 100) { nodes { number repository { nameWithOwner } } }
  closedByPullRequestsReferences(first: 10, includeClosedPrs: true) { nodes { number title state isDraft url repository { nameWithOwner } } }`;

const slim = (i) => ({
  ...i, parent: i.parent?.number ?? null,
  labels: i.labels.nodes.map((l) => l.name), assignees: i.assignees.nodes.map((a) => a.login),
  blockedBy: i.blockedBy.nodes.map((b) => ({ number: b.number, repo: b.repository.nameWithOwner })),
  prs: i.closedByPullRequestsReferences.nodes.filter((p) => p.repository.nameWithOwner === config.repo).map(({ number, title, state, isDraft, url }) => ({ number, title, state, isDraft, url })),
  closedByPullRequestsReferences: undefined,
});

function pages(args, pick = (d) => d.repository.issues) {
  const rows = [];
  for (let after = null; ;) {
    const page = pick(graphql(`query($owner:String!,$name:String!,$after:String){repository(owner:$owner,name:$name){issues(first:100,after:$after,${args}){pageInfo{hasNextPage endCursor} nodes{${ISSUE}}}}}`, { owner, name, after }));
    rows.push(...page.nodes.map(slim));
    if (!page.pageInfo.hasNextPage) return rows;
    after = page.pageInfo.endCursor;
  }
}

/** 開いている Issue は毎回ぜんぶ読む。閉じた Issue は増え続けるので、控えとの差だけを読む（1 日に 1 回は読み直す） */
function readIssues(fresh) {
  const file = join(stateDir(), "closed.json");
  let saved = null;
  try { saved = JSON.parse(readFileSync(file, "utf8")); } catch {}
  if (fresh || !saved || saved.version !== 1 || Date.now() - saved.full > 864e5) saved = null;
  const at = Date.now();
  const open = pages("states:OPEN");
  const since = saved && new Date(saved.at - 6e5).toISOString();
  const closed = saved ? { ...saved.rows } : {};
  for (const i of pages(`states:CLOSED${since ? `,filterBy:{since:"${since}"}` : ""}`)) closed[i.number] = i;
  for (const i of open) delete closed[i.number];
  mkdirSync(stateDir(), { recursive: true });
  // ほかの worktree と同時に書いても壊れないように、別名で書いてから置き換える
  writeFileSync(`${file}.${process.pid}`, JSON.stringify({ version: 1, at, full: saved?.full ?? at, rows: closed }));
  renameSync(`${file}.${process.pid}`, file);
  return [...open, ...Object.values(closed)];
}

export function parseClaim(message) {
  try { const c = JSON.parse(message); return c.issue ? c : null; } catch { return null; }
}

export function load({ fresh = false } = {}) {
  const issues = readIssues(fresh);
  const d = graphql(`query($owner:String!,$name:String!){repository(owner:$owner,name:$name){
    claims: refs(refPrefix:"refs/claims/",first:100){nodes{name target{oid ... on Commit{message}}}}
    heads: refs(refPrefix:"refs/heads/",first:100,orderBy:{field:TAG_COMMIT_DATE,direction:DESC}){nodes{name target{... on Commit{committedDate}}}}
    pullRequests(states:OPEN,first:100){nodes{number title isDraft url headRefName updatedAt}}
  }}`, { owner, name }).repository;
  const heads = new Map(d.heads.nodes.map((h) => [h.name, h.target?.committedDate]));
  const claims = {};
  for (const node of d.claims.nodes) {
    const c = parseClaim(node.target?.message);
    if (c) claims[c.issue] = { ...c, sha: node.target.oid, lastCommit: heads.get(c.branch) ?? null };
  }
  const known = new Set(issues.map((i) => i.number));
  const first = build({ issues, claims }, config);
  const missing = [...new Set(first.issues.filter((i) => i.open).flatMap((i) => i.deps))].filter((n) => !known.has(n));
  const others = {};
  for (const n of missing) {
    // ない番号は GraphQL がエラーを返す。番号ごとに調べ、ないものは others に入れない
    try {
      const x = graphql(`query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){issueOrPullRequest(number:$n){__typename ... on PullRequest{state}}}}`, { owner, name, n }).repository.issueOrPullRequest;
      if (x?.__typename === "PullRequest") others[n] = { type: "PullRequest", state: x.state };
    } catch (e) { if (!/NOT_FOUND|Could not resolve/.test(`${e.output ?? ""}${e.message}`)) throw e; }
  }
  return { ...(missing.length ? build({ issues, claims, others }, config) : first), prs: d.pullRequests.nodes, heads: [...heads.keys()], claims, at: new Date().toISOString(), repo: config.repo };
}
