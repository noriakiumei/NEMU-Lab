// Issue マップの速さを、取得・判定・整形・検索に分けて測る（架空のデータ）。
// node tools/dev/tests/map-perf.mjs [件数…]　既定は 100 1000 3000 5000。形は demo.mjs の SHAPES
// 画面の描画と絞り込みは、ブラウザで測る（docs/records の INF-005 の記録に手順）。
import { request } from "node:http";
import { fileURLToPath } from "node:url";
import { config } from "../lib/config.mjs";
import { build } from "../lib/model.mjs";
import { searcher, shape } from "../map/data.mjs";
import { serve } from "../map/server.mjs";
import { SHAPES, raw } from "./demo.mjs";

const p = (list, q) => { const s = [...list].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] * 10) / 10; };
const time = (f, { warm = 2, runs = 10 } = {}) => {
  for (let k = 0; k < warm; k++) f();
  const out = [];
  for (let k = 0; k < runs; k++) { const t = performance.now(); f(); out.push(performance.now() - t); }
  return out;
};
const get = (port, path) => new Promise((done, fail) => {
  const t = performance.now();
  request({ host: "127.0.0.1", port, path, headers: { host: `127.0.0.1:${port}` } }, (res) => {
    let n = 0;
    res.on("data", (c) => (n += c.length)).on("end", () => done({ ms: performance.now() - t, bytes: n }));
  }).on("error", fail).end();
});

export async function measure(count, form) {
  const { issues, claims } = raw(count, form);
  const edges = issues.reduce((s, i) => s + i.blockedBy.length, 0);
  let out;
  const judge = time(() => (out = build({ issues, claims }, config)));
  const data = { ...out, claims, prs: [], records: [], at: new Date().toISOString(), repo: "架空" };
  const json = time(() => JSON.stringify(shape(data, config)));
  const find = searcher(data), words = ["kw12", "作業 9", "存在しない言葉", "不具合"];
  const search = time(() => find(words[Math.floor(Math.random() * words.length)]), { warm: 3, runs: 30 });
  // 取得：サーバーが JSON を作り（初回）、続けて読むと控えを返す（20 秒）
  const { server } = await serve({ port: 0, open: false, read: async () => data });
  const port = server.address().port;
  const first = await get(port, "/data.json");
  const again = [];
  for (let k = 0; k < 10; k++) again.push((await get(port, "/data.json")).ms);
  server.closeAllConnections(); server.close();
  return { count, shape: form, edges, judgeP50: p(judge, 0.5), judgeP95: p(judge, 0.95), shapeP95: p(json, 0.95), searchP95: p(search, 0.95), firstFetch: Math.round(first.ms), fetchP95: p(again, 0.95), kb: Math.round(first.bytes / 1024) };
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) {
  const sizes = process.argv.slice(2).map(Number).filter(Boolean);
  console.log("| 件数 | 形 | 依存の辺 | 判定 p50 | 判定 p95 | 整形＋JSON p95 | 本文検索 p95 | 初回取得 | 取得 p95 | 大きさ（KB） |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const count of sizes.length ? sizes : [100, 1000, 3000, 5000]) for (const form of SHAPES) {
    const m = await measure(count, form);
    console.log(`| ${m.count} | ${m.shape} | ${m.edges} | ${m.judgeP50} | ${m.judgeP95} | ${m.shapeP95} | ${m.searchP95} | ${m.firstFetch} | ${m.fetchP95} | ${m.kb} |`);
  }
}
