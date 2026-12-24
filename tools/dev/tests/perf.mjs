// 依存の判定の速さとメモリを測る（架空のグラフ）。node --expose-gc tools/dev/tests/perf.mjs 100 1000 5000
// 大きな退行を見るときは node tools/dev/tests/perf.mjs --check（ふつうのテストには入れない。決まりは QUALITY.md）
import { fileURLToPath } from "node:url";
import { config } from "../lib/config.mjs";
import { build } from "../lib/model.mjs";

/** ふつうのテストの上限。終わったあとに見る（終わらないものは止められない。CI はジョブの時間の上限で切れる）。速さの退行は --check で見る */
export const HANG_MS = 60_000;

/**
 * --check の基準：判定（5,000 件）が、同じときに測った決まった計算（reference）の何倍かかるか。形ごとに違う。
 * 時間そのものではなく比で見るので、PC が重い・遅いときは両方が遅くなり、結果が変わりにくい（2026-12-24、CPU 100% の PC で 3 回：random 5〜7、chain 5〜10、fan 12〜16）。LIMIT 倍を超えたら退行
 */
export const BASE = { random: 6, chain: 6, fan: 13 }, LIMIT = 3;

/** 判定と関係のない、決まった計算（オブジェクト・Map・Set・文字列・並べ替え）。変えたら BASE を測り直す */
export function reference() {
  const t = performance.now();
  for (let round = 0; round < 4; round++) {
    const rows = Array.from({ length: 5000 }, (_, k) => ({ n: k, title: `t${k}`, to: [(k * 7) % 5000, (k * 13) % 5000] })), by = new Map(rows.map((r) => [r.n, { ...r, seen: new Set() }]));
    for (const r of by.values()) for (const n of r.to) by.get(n).seen.add(r.n);
    [...by.values()].map((r) => `${r.title}:${[...r.seen].join(",")}`).sort();
  }
  return performance.now() - t;
}

/** 決まった計算と判定を交互に何回か測り、それぞれのいちばん速い回（ほかの処理の割り込みが少ない回）の比で決める。ok が 1 つでも false なら退行 */
export function check({ runs = 7, run = measure, ref = reference } = {}) {
  return Object.keys(BASE).map((shape) => {
    const pairs = Array.from({ length: runs }, () => [ref(), run(5000, shape).ms]), best = (k) => Math.min(...pairs.map((p) => p[k]));
    const ms = best(1), ratio = ms / best(0), limit = BASE[shape] * LIMIT;
    return { shape, ms, ratio, limit, ok: ratio <= limit };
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

/** judge：測る判定（既定は build）。退行を見つけられるかは、わざと遅くしたものを渡して試す */
export function measure(count, shape, judge = build) {
  const issues = graph(count, shape);
  globalThis.gc?.();
  const before = process.memoryUsage().heapUsed, t = performance.now();
  const out = judge({ issues }, config);
  const ms = performance.now() - t, mb = (process.memoryUsage().heapUsed - before) / 2 ** 20;
  const edges = issues.reduce((s, i) => s + i.blockedBy.length, 0);
  return { count, shape, edges, ms: Math.round(ms), heapMB: Math.round(mb * 10) / 10, waiting: out.issues.filter((i) => i.status === "wait").length, out };
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) {
  if (process.argv.includes("--check")) {
    const rows = check();
    console.log(`| 形（5,000 件） | いちばん速い回（ms） | 決まった計算との比 | 比の上限 | 結果 |\n| --- | --- | --- | --- | --- |\n${rows.map((r) => `| ${r.shape} | ${Math.round(r.ms)} | ${r.ratio.toFixed(2)} | ${r.limit.toFixed(2)} | ${r.ok ? "通った" : "遅い"} |`).join("\n")}`);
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
