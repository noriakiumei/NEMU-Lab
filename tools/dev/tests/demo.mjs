// 架空の Issue を作る（件数の多いときの確かめ用）。node tools/dev/tests/demo.mjs 3000 [番号] [形] で、Issue マップに出す
// 形：mixed（既定。ふつうの混ざり方）、sparse（疎な依存）、dense（1 件に 3 本ほど）、isolated（依存なし）、cycles（小さな循環が多い）、closed（9 割が完了）
import { fileURLToPath } from "node:url";
import { config } from "../lib/config.mjs";
import { build } from "../lib/model.mjs";

export const SHAPES = ["mixed", "sparse", "dense", "isolated", "cycles", "closed"];

export function raw(count, shape = "mixed") {
  let seed = 7;
  const r = (n) => (seed = (seed * 48271) % 2147483647) % n, iso = (days) => new Date(Date.now() - days * 864e5).toISOString();
  const on = (...n) => n.map((number) => ({ number, repo: config.repo }));
  const closedShare = shape === "closed" ? 0.95 : 0.7;
  const deps = (n, epic) => {
    if (epic || n <= 5 || shape === "isolated") return [];
    if (shape === "dense") return on(...new Set(Array.from({ length: 3 + (r(10) ? 0 : 1) }, () => 1 + r(n - 1))));
    if (shape === "sparse") return r(8) ? [] : on(n - 1 - r(4));
    if (shape === "cycles" && n % 10 === 0) return on(n - 2); // n-2 は n を待つ（下）。10 件に 1 つの小さな循環
    if (shape === "cycles" && n % 10 === 8) return on(n + 2 <= count ? n + 2 : n - 1);
    return r(3) ? [] : on(n - 1 - r(4));
  };
  const issues = Array.from({ length: count }, (_, k) => {
    const n = k + 1, epic = n % 40 === 1, closed = n < count * closedShare && r(10) < 9;
    return {
      number: n, title: `架空の${epic ? "まとまり" : "作業"} ${n} <b>&"太字"</b><img src=x onerror=alert(1)>`, body: `- [ ] 確かめる ${n}\n本文だけの言葉 kw${n}`,
      state: closed ? "CLOSED" : "OPEN", stateReason: closed ? (r(20) ? "COMPLETED" : "NOT_PLANNED") : null,
      labels: [config.labels[r(4)].name, config.areas[r(config.areas.length)].label, ...(r(8) ? [] : ["優先:高"]), ...(r(15) ? [] : ["技術的負債"])],
      assignees: n % 9 === 0 ? ["dev-a"] : [], milestone: null, prs: n % 11 === 0 ? [{ number: 100000 + n, title: `PR ${n}`, state: closed ? "MERGED" : "OPEN", isDraft: false }] : [],
      parent: epic ? null : n - ((n - 1) % 40), blockedBy: deps(n, epic),
      createdAt: iso(400), updatedAt: iso(1), closedAt: closed ? iso(r(84)) : null,
    };
  });
  // 最後の 3 件に、循環と、存在しない依存先を入れる
  const [a, b, c] = issues.slice(-3);
  for (const i of [a, b, c]) Object.assign(i, { state: "OPEN", stateReason: null, closedAt: null });
  a.blockedBy = on(c.number);
  c.blockedBy = on(a.number);
  b.blockedBy = on(999999);
  const claims = Object.fromEntries(issues.filter((i) => i.state === "OPEN" && i.number % 50 === 7).map((i, k) => [i.number, { schemaVersion: 2, issue: i.number, generation: 1 + (k % 3), ownerId: `owner-secret-${i.number}`, ai: k % 2 ? "codex" : "claude", branch: `feature/${i.number}`, state: k % 3 ? "active" : "paused", base: "abc", scope: ["tools/"], at: iso(k % 6), next: "続き", reason: k % 3 ? "" : "前提待ち" }]));
  return { issues, claims };
}

export function demo(count, shape = "mixed") {
  const { issues, claims } = raw(count, shape);
  const at = new Date().toISOString();
  const prs = issues.filter((i) => i.state === "OPEN" && i.prs.length).map((i) => ({ number: i.prs[0].number, title: i.prs[0].title, isDraft: false, headRefName: `feature/${i.number}`, checks: ["SUCCESS", "FAILURE", "PENDING"][i.number % 3] }));
  return { ...build({ issues, claims }, config), claims, prs, heads: [], records: [], at, basis: { fetchedAt: at, closedCacheAt: at, newestUpdate: at }, repo: "架空のデータ" };
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) {
  const { serve } = await import("../map/server.mjs");
  const data = demo(Number(process.argv[2] ?? 3000), process.argv[4] ?? "mixed");
  console.log((await serve({ port: Number(process.argv[3] ?? 4175), open: false, read: async () => data })).url);
}
