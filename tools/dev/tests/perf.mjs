// 依存の判定の速さとメモリを測る（架空のグラフ）。node --expose-gc tools/dev/tests/perf.mjs 100 1000 5000
// 大きな退行を見るときは node tools/dev/tests/perf.mjs --check（ふつうのテストには入れない。決まりは QUALITY.md）
import { fileURLToPath } from "node:url";
import { config } from "../lib/config.mjs";
import { build } from "../lib/model.mjs";

/** ふつうのテストの上限。速さの合否ではなく、終わらない・件数の 2 乗で増えるような壊れ方だけを止める */
export const HANG_MS = 60_000;

/** --check の基準（5,000 件、ms）。重くない PC で測った 45〜84 ms の上の側（2026-12-18、#39）。この LIMIT 倍を超えたら退行 */
export const BASE_MS = 84, LIMIT = 10;

/** 同じ測定を何回かして、いちばん速いもの（ほかの処理の割り込みが少ない回）で決める。ok が 1 つでも false なら退行 */
export function check({ runs = 5, run = measure } = {}) {
  return ["random", "chain", "fan"].map((shape) => {
    const ms = Math.min(...Array.from({ length: runs }, () => run(5000, shape).ms));
    return { shape, ms, limit: BASE_MS * LIMIT, ok: ms <= BASE_MS * LIMIT };
  });
}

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
  if (process.argv.includes("--check")) {
    const rows = check();
    console.log(`| 形（5,000 件） | いちばん速い回（ms） | 上限（ms） | 結果 |\n| --- | --- | --- | --- |\n${rows.map((r) => `| ${r.shape} | ${r.ms} | ${r.limit} | ${r.ok ? "通った" : "遅い"} |`).join("\n")}`);
    if (rows.some((r) => !r.ok)) { console.log("\n遅い。PC が重いだけのこともあるので、ほかの処理が少ないときにもう一度測る"); process.exitCode = 1; }
    process.exit();
  }
  const sizes = process.argv.slice(2).map(Number).filter(Boolean);
  console.log("| 件数 | 形 | 依存の辺 | 時間（ms） | ヒープの増え（MB） | 待ち |\n| --- | --- | --- | --- | --- | --- |");
  for (const count of sizes.length ? sizes : [100, 1000, 5000]) for (const shape of ["random", "chain", "fan"]) {
    const { out, ...m } = measure(count, shape);
    console.log(`| ${m.count} | ${m.shape} | ${m.edges} | ${m.ms} | ${m.heapMB} | ${m.waiting} |`);
  }
}
