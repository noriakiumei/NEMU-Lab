// 行動記録ファイル（src/behavior-record/play.json）の、つなぎ方の候補をまとめて動かして測り、いちばんよい数を選ぶ。
// 使い方（app/ で）：
//   node scripts/links/sweep.mjs              測って、結果を node_modules/.nemu-links/result.json に書く
//   node scripts/links/sweep.mjs --write      さらに、選んだ数と点を src/behavior-record/play.json に書く
//   --threads 6（省くと、CPU のスレッドの数）、--quick（少ない組み合わせで試す）
// 選び方：まず、足や体が飛んで見えるもの（REJECT）を落とす。残ったものの中で、cost がいちばん小さいものを選ぶ。
// 人は、行ごとの top（よかった順の 3 つ）を見比べて、human に点を書き、weight を直す。--write は、人の点がある候補を書きかえない。
import { readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { Worker, isMainThread, parentPort } from "node:worker_threads";
import { APP, BUNDLE, bundle } from "./bundle.mjs";
import { simulate } from "./sim.mjs";

if (!isMainThread) {
  const app = await import(BUNDLE);
  parentPort.on("message", (batch) => {
    parentPort.postMessage(batch.map(({ key, job }) => {
      try {
        return { key, out: simulate(app, job) };
      } catch (e) {
        return { key, error: String(e) };
      }
    }));
  });
  parentPort.postMessage([]);
}

const product = (o) => Object.entries(o).reduce((acc, [k, vs]) => acc.flatMap((a) => vs.map((v) => ({ ...a, [k]: v }))), [{}]);

/** 向き直る時間の倍率。手が届くまでに回り終わるものだけ（長くすると、回りながら押すことになる） */
const turnTimes = (row) => (row.turn[0] >= 1.8 ? [1, 1.2, 1.4, 1.6] : [1]);

/** 行ごとの、試すつなぎ方（数の組み合わせ） */
function candidates(row) {
  const [lo, hi] = row.distance;
  if (row.situation === "command") {
    if (hi !== null && hi <= 0.05) return product({ id: ["turn-reach"], turn: turnTimes(row) });
    const walk = product({ id: ["turn-walk"], lead: [0, 0.05, 0.1, 0.2, 0.3, 0.45], reach: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7] });
    const side = hi !== null && hi <= 0.5 ? product({ id: ["side-step"], lead: [0, 0.1], reach: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6] }) : [];
    return [...walk, ...side];
  }
  if (row.situation === "purpose") {
    // 目 → 頭 → 体の順：頭は目より少しあと、体は頭よりはっきりあと
    const head = [0.06, 0.08, 0.1, 0.12, 0.14];
    const body = [0.25, 0.3, 0.35, 0.4, 0.5];
    return row.links.flatMap(({ id, watch, near }) => {
      if (id === "look") return product({ id: [id], head, watch: [watch] });
      if (id === "look-turn") return product({ id: [id], head, body, watch: [watch] });
      return product({ id: [id], head, body, walk: [0.9, 1.1, 1.3, 1.6], near: [near], watch: [watch] });
    });
  }
  return [];
}

const mid = (a, b, n) => Array.from({ length: n }, (_, i) => a + ((b - a) * (i + 0.5)) / n);

/** 候補 1 つを測る場面（向きの差・距離・左右・乱数をずらす） */
function scenes(row, quick) {
  const [a, b] = row.turn;
  const [lo, hi] = row.distance;
  const distances = hi !== null && hi <= 0.05 ? [0] : mid(Math.max(lo, 0.06), hi ?? lo + 2.5, quick ? 1 : 3);
  return mid(a, Math.min(b, Math.PI), quick ? 1 : 4).flatMap((turn) =>
    distances.flatMap((distance) => [1, -1].map((dir) => ({ turn, distance, dir, seed: 1 }))));
}

const max = (xs) => xs.reduce((m, x) => Math.max(m, x ?? 0), 0);
const avg = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
const round = (x, n = 2) => (x === null || x === undefined ? null : +x.toFixed(n));

function summarize(situation, outs) {
  const got = (k) => outs.map((o) => o[k]).filter((x) => x !== null);
  return {
    time: round(avg(got(situation === "command" ? "touch" : "attend"))),
    reached: outs.filter((o) => (situation === "command" ? o.touch !== null && o.done !== null && o.done >= 0 : situation === "purpose" ? o.attend !== null : true)).length / outs.length,
    slide: round(avg(got("slide")), 1),
    jump: round(max(got("hips")), 1),
    sink: round(max(got("sink")), 1),
    yaw: round(max(got("yaw")), 3),
    turned: round(avg(got("turned"))),
    headSpeed: round(max(got("headSpeed")), 1),
    headAccel: round(avg(got("headAccel")), 0),
  };
}

/** 体が飛んで見える：腰が 1 コマで 3cm 以上速さを変える、腰が 14cm 以上沈む、体の向きが 1 コマで 0.15 ラジアンより大きく変わる */
const REJECT = (m) => m.jump > 3 || m.sink > 14 || m.yaw > 0.15;

/** 小さいほどよい（単位は秒くらい）。指示ありは、かかる時間がいちばん大事。目的ありは、0.7 秒くらい（後ろにあるものは 1.3 秒くらい）で顔が向くのが自然 */
function costOf(situation, m, turn) {
  const ugly =
    m.slide / 30 + Math.max(0, m.jump - 1) * 0.12 + Math.max(0, m.sink - 5) * 0.03 +
    Math.max(0, m.headAccel - 130) / 500 + Math.max(0, m.yaw - 0.1) * 2 + (1 - m.reached) * 3;
  return situation === "command" ? (m.time ?? 8) + ugly : situation === "purpose" ? Math.abs((m.time ?? 5) - (turn >= 1.8 ? 1.3 : 0.7)) * 0.5 + ugly : ugly;
}

async function main() {
  const args = process.argv.slice(2);
  const quick = args.includes("--quick");
  const threads = Number(args[args.indexOf("--threads") + 1]) || availableParallelism();
  const began = Date.now();
  await bundle();
  const file = join(APP, "src", "behavior-record/play.json");
  const record = JSON.parse(readFileSync(file, "utf8"));
  // 測る組み合わせを並べる
  const groups = [];
  record.rows.forEach((row, r) => {
    for (const link of candidates(row)) groups.push({ row: r, situation: row.situation, link, scenes: scenes(row, quick) });
  });
  for (const rate of [0.6, 0.8, 1, 1.2, 1.6, 2.2]) {
    groups.push({ row: "slow-turn", situation: "free", link: { id: "slow-turn", rate }, scenes: [0.35, 0.6, 0.9, 1.3, 1.6].flatMap((by) => [0, 1.5, 3].flatMap((turn) => [1, -1].map((dir) => ({ by, turn, distance: 0, dir, seed: 1 })))) });
  }
  const jobs = groups.flatMap((g, i) => g.scenes.map(({ by, ...scene }) => ({ key: i, job: { situation: g.situation, link: by ? { ...g.link, by } : g.link, ...scene } })));
  console.log(`${groups.length} 通り・${jobs.length} 回を、${threads} 本で測る`);
  const outs = groups.map(() => []);
  let next = 0;
  let count = 0;
  let errors = 0;
  await Promise.all(Array.from({ length: threads }, () => new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url));
    w.on("error", reject);
    w.on("message", (results) => {
      for (const { key, out, error } of results) {
        if (error) {
          if (errors++ < 3) console.log("失敗:", error, JSON.stringify(groups[key].link));
        } else outs[key].push(out);
        if (++count % 5000 === 0) console.log(`  ${count} / ${jobs.length}（${((Date.now() - began) / 1000).toFixed(0)} 秒）`);
      }
      if (next >= jobs.length) {
        void w.terminate();
        resolve();
        return;
      }
      w.postMessage(jobs.slice(next, (next += 20)));
    });
  })));
  const scored = groups.map((g, i) => {
    const m = summarize(g.situation, outs[i]);
    return { row: g.row, link: g.link, m, rejected: REJECT(m), cost: round(costOf(g.situation, m, record.rows[g.row]?.turn[0] ?? 0), 3) };
  });
  const result = { took: (Date.now() - began) / 1000, sims: jobs.length, errors, rows: [] };
  const order = (a, b) => a.rejected - b.rejected || a.cost - b.cost;
  record.rows.forEach((row, r) => {
    const mine = scored.filter((s) => s.row === r).sort(order);
    if (!mine.length) return;
    result.rows.push({ situation: row.situation, turn: row.turn, distance: row.distance, tried: mine.length, rejected: mine.filter((s) => s.rejected).length, top: mine.slice(0, 3), worst: mine.at(-1) });
    const best = new Map();
    for (const s of mine) if (!best.has(s.link.id)) best.set(s.link.id, s);
    const links = [...best.values()].map(({ link, m, cost, rejected }) => {
      const old = row.links.find((l) => l.id === link.id);
      if (old && old.human != null) return old;
      // どのつなぎ方を選ぶか（すぐそばへは横歩き、など）は人の方針なので、いまの選ばれやすさを残す
      const weight = rejected && best.size > 1 ? 0 : old?.weight ?? 0;
      return { ...old, ...link, weight, measured: { time: m.time, slide: m.slide, jump: m.jump, sink: m.sink, head: m.headAccel }, ai: round(Math.exp(-cost)), human: null };
    });
    row.links = links;
  });
  const turns = scored.filter((s) => s.row === "slow-turn").sort(order);
  result.turns = turns.map((s) => [s.link.rate, s.m.slide, s.m.turned, s.m.jump, s.cost]);
  record.measured = { sims: jobs.length, quick };
  writeFileSync(join(APP, "node_modules", ".nemu-links", "result.json"), JSON.stringify(result, null, 1));
  for (const r of result.rows) {
    console.log(`${r.situation} 向き ${r.turn.join("〜")} 距離 ${r.distance.join("〜")}：${r.tried} 通り（落ちた ${r.rejected}）`);
    for (const t of [...r.top, r.worst]) console.log(`   ${t === r.worst ? "最下位 " : ""}${JSON.stringify(t.link)} ${JSON.stringify(t.m)} cost ${t.cost}${t.rejected ? " ×" : ""}`);
  }
  console.log("ゆっくり向きを変える速さ [速さ, 滑り, 回った角度, 飛び, cost]:", JSON.stringify(result.turns));
  console.log(`${result.took.toFixed(0)} 秒、${jobs.length} 回、失敗 ${errors}`);
  if (args.includes("--write")) {
    writeFileSync(file, JSON.stringify(record, null, 1).replace(/\[\s+([^[\]{}]*?)\s+\]/g, (_, s) => `[${s.replace(/\s+/g, " ")}]`) + "\n");
    console.log("src/behavior-record/play.json を書きかえた");
  }
}

if (isMainThread) await main();
