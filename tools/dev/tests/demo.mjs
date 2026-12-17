// 架空の Issue を作る（件数の多いときの確かめ用）。node tools/dev/tests/demo.mjs 3000 で、Issue マップに出す
import { fileURLToPath } from "node:url";
import { config } from "../lib/config.mjs";
import { build } from "../lib/model.mjs";

export function demo(count) {
  let seed = 7;
  const r = (n) => (seed = (seed * 48271) % 2147483647) % n, iso = (days) => new Date(Date.now() - days * 864e5).toISOString();
  const on = (...n) => n.map((number) => ({ number, repo: config.repo }));
  const issues = Array.from({ length: count }, (_, k) => {
    const n = k + 1, epic = n % 40 === 1, closed = n < count * 0.7 && r(10) < 9;
    return {
      number: n, title: `架空の${epic ? "まとまり" : "作業"} ${n} <b>&"太字"</b>`, body: `- [ ] 確かめる ${n}`,
      state: closed ? "CLOSED" : "OPEN", stateReason: closed ? (r(20) ? "COMPLETED" : "NOT_PLANNED") : null,
      labels: [config.labels[r(4)].name, config.areas[r(config.areas.length)].label, ...(r(8) ? [] : ["優先:高"])],
      assignees: [], milestone: null, prs: [], parent: epic ? null : n - ((n - 1) % 40), blockedBy: !epic && n > 5 && !r(3) ? on(n - 1 - r(4)) : [],
      createdAt: iso(400), updatedAt: iso(1), closedAt: closed ? iso(r(84)) : null,
    };
  });
  // 最後の 3 件に、循環と、存在しない依存先を入れる
  const [a, b, c] = issues.slice(-3);
  for (const i of [a, b, c]) Object.assign(i, { state: "OPEN", stateReason: null, closedAt: null });
  a.blockedBy = on(c.number);
  c.blockedBy = on(a.number);
  b.body += "\nDepends on #999999";
  const claims = Object.fromEntries(issues.filter((i) => i.state === "OPEN" && i.number % 50 === 7).map((i, k) => [i.number, { issue: i.number, ai: k % 2 ? "codex" : "claude", branch: `feature/${i.number}`, state: k % 3 ? "active" : "paused", at: iso(k % 6), next: "続き" }]));
  return { ...build({ issues, claims }, config), claims, prs: [], heads: [], records: [], at: new Date().toISOString(), repo: "架空のデータ" };
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) {
  const { serve } = await import("../map/server.mjs");
  const data = demo(Number(process.argv[2] ?? 3000));
  console.log((await serve({ port: Number(process.argv[3] ?? 4175), open: false, read: async () => data })).url);
}
