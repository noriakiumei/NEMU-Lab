// 着手の予約。GitHub の refs/claims/issue-<番号> を 1 つだけ作れることを使って、同時の着手を防ぐ。
// 中身はコミットのメッセージ（JSON）。更新は前の予約の続きとしてだけ書けるので、知らないうちの上書きも防げる。
import { api, git, Stop } from "./sh.mjs";
import { parseClaim } from "./github.mjs";

const ref = (n) => `claims/issue-${n}`;
const commit = (claim, parents) => api("POST", "git/commits", { message: JSON.stringify(claim), tree: git(["rev-parse", "origin/main^{tree}"]), parents }).sha;

export function read(n) {
  const list = api("GET", `git/matching-refs/${ref(n)}`) ?? [];
  const hit = list.find((r) => r.ref === `refs/${ref(n)}`);
  if (!hit) return null;
  const claim = parseClaim(api("GET", `git/commits/${hit.object.sha}`).message);
  return { ...(claim ?? { issue: n, ai: "不明", state: "active" }), sha: hit.object.sha };
}

export function take(claim) {
  const now = new Date().toISOString();
  const full = { ...claim, state: "active", since: now, at: now };
  try {
    api("POST", "git/refs", { ref: `refs/${ref(claim.issue)}`, sha: commit(full, []) });
  } catch (e) {
    if (!/already exists/i.test(e.output ?? "")) throw e;
    const other = read(claim.issue);
    throw new Stop(`#${claim.issue} は、すでに ${other?.ai ?? "ほかの AI"} が着手している（${other?.branch ?? "ブランチ不明"}、${other?.at ?? ""}）。続きをするなら resume、別の作業なら status で選び直す`);
  }
  return full;
}

export function update(old, changes) {
  const { sha, ...before } = old;
  const next = { ...before, ...changes, at: new Date().toISOString() };
  try {
    api("PATCH", `git/refs/${ref(old.issue)}`, { sha: commit(next, [sha]), force: false });
  } catch (e) {
    if (!/fast.forward/i.test(e.output ?? "")) throw e;
    throw new Stop(`#${old.issue} の着手の予約が、読んだあとに変わった。status で確かめてから、やり直す`);
  }
  return next;
}

export const release = (n) => api("DELETE", `git/refs/${ref(n)}`, null, { quiet: true });
