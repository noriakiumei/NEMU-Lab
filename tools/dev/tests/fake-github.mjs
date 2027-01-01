// 模擬の GitHub（GraphQL と REST）。github.mjs の load に client として渡す。本物の Issue・予約には触れない。
import { config } from "../lib/config.mjs";
import { FetchError } from "../lib/github.mjs";

const REPO = config.repo;
const LIMIT = { labels: 50, assignees: 20, blockedBy: 100, closedByPullRequestsReferences: 20 };

/**
 * issues：{ number, state, stateReason, title, body, labels, blockedBy:[{number, repo?, state?, stateReason?}], parent: 番号 | {number, repo} }
 * prs：{ [番号]: "MERGED" | "OPEN" | "CLOSED" }、claims：{ [番号]: 予約の JSON }
 * fail(kind, query)：投げたいときは FetchError か { errors } を返す
 */
export function fakeGitHub({ issues = [], prs = {}, claims = {}, heads = [], openPrs = [], pageSize = 100, fail = () => null } = {}) {
  const calls = [];
  const byN = new Map(issues.map((i) => [i.number, i]));
  const state = (n) => byN.get(n) ?? null;
  const connection = (list, first, after) => {
    const start = after ? Number(after) : 0, nodes = list.slice(start, start + first);
    return { totalCount: list.length, pageInfo: { hasNextPage: start + first < list.length, endCursor: start + first < list.length ? String(start + first) : null }, nodes };
  };
  const nested = (i) => ({
    labels: (i.labels ?? []).map((name) => ({ name })),
    assignees: (i.assignees ?? []).map((login) => ({ login })),
    blockedBy: (i.blockedBy ?? []).map((b) => {
      const t = !b.repo || b.repo === REPO ? state(b.number) : null;
      return { number: b.number, state: b.state ?? t?.state ?? "OPEN", stateReason: b.stateReason ?? t?.stateReason ?? null, repository: { nameWithOwner: b.repo ?? REPO } };
    }),
    closedByPullRequestsReferences: [],
  });
  const node = (i) => {
    const lists = nested(i);
    const p = i.parent && typeof i.parent === "object" ? i.parent : i.parent ? { number: i.parent, repo: REPO } : null;
    return {
      id: `I_${i.number}`, number: i.number, title: i.title ?? `t${i.number}`, state: i.state ?? "OPEN", stateReason: i.stateReason ?? null, body: i.body ?? "- [ ] 動く",
      createdAt: i.createdAt ?? `2026-01-01T00:00:${String(i.number % 60).padStart(2, "0")}Z`, updatedAt: i.updatedAt ?? "2026-12-01T00:00:00Z", closedAt: i.state === "CLOSED" ? "2026-12-01T00:00:00Z" : null,
      parent: p ? { number: p.number, repository: { nameWithOwner: p.repo ?? REPO } } : null, milestone: null,
      ...Object.fromEntries(Object.entries(lists).map(([k, l]) => [k, connection(l, LIMIT[k], null)])),
    };
  };
  const answer = (query, v) => {
    // 本物と同じく、宣言して使わない変数があれば断る
    const head = /^query\(([^)]*)\)/.exec(query)?.[1] ?? "", rest = query.slice(query.indexOf("{"));
    const unused = [...head.matchAll(/\$(\w+):/g)].map((m) => m[1]).filter((k) => !new RegExp(`\\$${k}\\b`).test(rest));
    if (unused.length) return { errors: unused.map((k) => ({ message: `Variable $${k} is declared by anonymous query but not used`, extensions: { code: "variableNotUsed" } })), refused: true };
    if (/issues\(first:100/.test(query)) {
      const want = /states:OPEN/.test(query) ? "OPEN" : "CLOSED";
      const list = issues.filter((i) => (i.state ?? "OPEN") === want).sort((a, b) => a.number - b.number);
      const start = v.after ? Number(v.after) : 0, page = list.slice(start, start + pageSize);
      return { repository: { issues: { totalCount: list.length, pageInfo: { hasNextPage: start + pageSize < list.length, endCursor: start + pageSize < list.length ? String(start + pageSize) : null }, nodes: page.map(node) } } };
    }
    if (/node\(id:\$id\)/.test(query)) {
      const i = state(Number(v.id.slice(2))), k = /\{(\w+)\(first/.exec(query.slice(query.indexOf("on Issue")))[1];
      return { node: { [k]: connection(nested(i)[k], LIMIT[k], v.after) } };
    }
    if (/issueOrPullRequest/.test(query)) {
      const repository = {}, errors = [];
      for (const [, n] of query.matchAll(/i(\d+): issueOrPullRequest/g)) {
        const i = state(+n);
        if (i) repository[`i${n}`] = { __typename: "Issue", ...node(i) };
        else if (prs[n]) repository[`i${n}`] = { __typename: "PullRequest", state: prs[n] };
        else { repository[`i${n}`] = null; errors.push({ type: "NOT_FOUND", path: ["repository", `i${n}`], message: `Could not resolve ${n}` }); }
      }
      return { repository, errors };
    }
    if (/list: refs/.test(query)) return { repository: { list: connection(heads.map((name) => ({ name, target: { committedDate: "2026-12-01T00:00:00Z" } })), 100, v.after) } };
    if (/list: pullRequests/.test(query)) return { repository: { list: connection(openPrs, 100, v.after) } };
    if (/:object\(oid:/.test(query)) {
      const repository = {};
      for (const [, k, sha] of query.matchAll(/c(\d+):object\(oid:"([^"]+)"\)/g)) repository[`c${k}`] = { message: JSON.stringify(claims[Number(sha.slice(4))]) };
      return { repository };
    }
    throw new Error(`模擬にない問い合わせ：${query.slice(0, 80)}`);
  };
  return {
    calls,
    query(query, variables) {
      calls.push(query);
      const f = fail("graphql", query);
      if (f instanceof Error) throw f;
      if (f?.errors) return { data: f.data ?? null, errors: f.errors };
      const data = answer(query, variables ?? {});
      const errors = data.errors;
      if (data.refused) return { errors }; // data は返らない
      delete data.errors;
      return errors?.length ? { data, errors } : { data };
    },
    rest(path) {
      calls.push(path);
      const f = fail("rest", path);
      if (f instanceof Error) throw f;
      if (/matching-refs\/claims/.test(path)) return Object.keys(claims).map((n) => ({ ref: `refs/claims/issue-${n}`, object: { sha: `sha-${n}` } }));
      throw new Error(`模擬にない REST：${path}`);
    },
  };
}

export const failWith = (kind, text = kind) => new FetchError(kind, text);
