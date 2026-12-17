// 依存の判定の速さとメモリを測る（架空のグラフ）。node --expose-gc tools/dev/tests/perf.mjs 100 1000 5000
import { fileURLToPath } from "node:url";
import { config } from "../lib/config.mjs";
import { build } from "../lib/model.mjs";

const on = (...n) => n.map((number) => ({ number, repo: config.repo }));

/** shape：random（ふつう）、chain（閉じた中間が長くつながり、いちばん奥が開き直された）、fan（多くが同じ閉じた鎖を待つ） */
export function graph(count, shape = "random") {
  let seed = 11;
  const r = (n) => (seed = (seed * 48271) % 2147483647) % n;
  return Array.from({ length: count }, (_, k) => {
    const n = k + 1;
    if (shape === "chain") return { number: n, title: `t${n}`, body: "- [ ] x", labels: ["作業", "領域:開発基盤"], state: n === 1 || n === count ? "OPEN" : "CLOSED", stateReason: n === 1 ? "REOPENED" : n === count ? null : "COMPLETED", blockedBy: n > 1 ? on(n - 1) : [] };
    if (shape === "fan") {
      const chain = Math.floor(count / 2);
      return n <= chain
        ? { number: n, title: `t${n}`, body: "- [ ] x", labels: ["作業"], state: n === 1 ? "OPEN" : "CLOSED", stateReason: n === 1 ? null : "COMPLETED", blockedBy: n > 1 ? on(n - 1) : [] }
        : { number: n, title: `t${n}`, body: "- [ ] x", labels: ["作業"], state: "OPEN", blockedBy: on(chain, 1 + r(chain)) };
    }
    const closed = r(10) < 6;
    const deps = n > 3 ? [...new Set(Array.from({ length: r(4) }, () => 1 + r(n - 1)))] : [];
    return { number: n, title: `t${n}`, body: r(10) ? "- [ ] x" : "", labels: ["機能", "領域:画面"], state: closed ? "CLOSED" : "OPEN", stateReason: closed ? (r(20) ? "COMPLETED" : "NOT_PLANNED") : null, parent: n > 20 && !r(5) ? 1 + r(20) : null, blockedBy: on(...deps) };
  });
}

export function measure(count, shape) {
  const issues = graph(count, shape);
  globalThis.gc?.();
  const before = process.memoryUsage().heapUsed, t = performance.now();
  const out = build({ issues }, config);
  const ms = performance.now() - t, mb = (process.memoryUsage().heapUsed - before) / 2 ** 20;
  const edges = issues.reduce((s, i) => s + i.blockedBy.length, 0);
  return { count, shape, edges, ms: Math.round(ms), heapMB: Math.round(mb * 10) / 10, waiting: out.issues.filter((i) => i.status === "wait").length, out };
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) {
  const sizes = process.argv.slice(2).map(Number).filter(Boolean);
  console.log("| 件数 | 形 | 依存の辺 | 時間（ms） | ヒープの増え（MB） | 待ち |\n| --- | --- | --- | --- | --- | --- |");
  for (const count of sizes.length ? sizes : [100, 1000, 5000]) for (const shape of ["random", "chain", "fan"]) {
    const { out, ...m } = measure(count, shape);
    console.log(`| ${m.count} | ${m.shape} | ${m.edges} | ${m.ms} | ${m.heapMB} | ${m.waiting} |`);
  }
}
