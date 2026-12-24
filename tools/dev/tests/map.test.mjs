import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { test } from "node:test";
import { config } from "../lib/config.mjs";
import { build } from "../lib/model.mjs";
import { brief } from "../lib/report.mjs";
import { shape } from "../map/data.mjs";
import { serve } from "../map/server.mjs";
import { demo } from "./demo.mjs";
import { HANG_MS } from "./perf.mjs";

const get = (port, path, { host = `127.0.0.1:${port}`, method = "GET" } = {}) => new Promise((done, fail) => {
  request({ host: "127.0.0.1", port, path, method, headers: { host } }, (res) => {
    let body = "";
    res.on("data", (c) => (body += c)).on("end", () => done({ code: res.statusCode, headers: res.headers, body }));
  }).on("error", fail).end();
});

test("Issue マップは、この PC の中からだけ読めて、外と通信できない", async (t) => {
  const { server } = await serve({ port: 0, open: false, read: async () => demo(50) });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { port, address } = server.address();
  assert.equal(address, "127.0.0.1");
  const page = await get(port, "/");
  assert.equal(page.code, 200);
  assert.match(page.headers["content-security-policy"], /default-src 'none'.*connect-src 'self'/);
  assert.equal(JSON.parse((await get(port, "/data.json")).body).issues.length, 50);
  assert.equal((await get(port, "/data.json", { host: "evil.example" })).code, 403);
  assert.equal((await get(port, "/data.json", { method: "POST" })).code, 405);
  for (const p of ["/../lib/sh.mjs", "/%2e%2e/lib/sh.mjs", "/constructor"]) assert.equal((await get(port, p)).code, 404, p);
});
test("番号が使われていたら、空いている番号で開く", async (t) => {
  const one = await serve({ port: 0, open: false, read: async () => demo(5) });
  const two = await serve({ port: one.server.address().port, open: false, read: async () => demo(5) });
  t.after(() => { one.server.close(); two.server.close(); });
  assert.notEqual(one.url, two.url);
});
test("画面のファイルに、外の場所・鍵・保存がない", () => {
  for (const f of ["index.html", "map.css", "map.js"]) {
    const text = readFileSync(new URL(`../map/${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /api\.github|googleapis|cdn\.|localStorage|sessionStorage|token|authorization/i, f);
  }
});
test("3,000 件でも、計算が終わる。循環と存在しない依存先も見つかる", () => {
  const t = performance.now(), d = demo(3000);
  assert.ok(performance.now() - t < HANG_MS);
  assert.equal(d.issues.length, 3000);
  assert.ok(d.problems.some((p) => p.code === "cycle") && d.problems.some((p) => p.code === "missing"));
});

/* ---------- INF-005：判定の一致・渡すもの・保護 ---------- */

const open = async (t, read) => {
  const { server } = await serve({ port: 0, open: false, read });
  t.after(() => { server.closeAllConnections(); server.close(); });
  return server.address().port;
};
const SAME = ["status", "readiness", "work", "dataQuality", "canStart", "canAutoStart", "canMerge", "reasonCodes", "waitingFor", "waitingOutside", "impact"];

test("マップに渡す判定は、status（CLI）と同じ model.mjs の出力そのまま", async (t) => {
  const d = demo(400, "dense"), port = await open(t, async () => d);
  const got = JSON.parse((await get(port, "/data.json")).body);
  assert.equal(got.issues.length, d.issues.length);
  const byN = new Map(got.issues.map((i) => [i.n, i]));
  for (const i of d.issues) {
    const m = byN.get(i.n);
    for (const k of SAME) assert.deepEqual(m[k], i[k], `#${i.n} の ${k}`);
    assert.deepEqual(m.blockingIssues.map((b) => b.path), i.blockingPaths, `#${i.n} の経路`);
  }
  // status の「着手できる」と「待ち」に出る番号が、マップの状態と同じ
  const text = brief(d, 1e6), listed = (head) => new Set([...(text.split(`## ${head}`)[1]?.split("\n## ")[0] ?? "").matchAll(/^- #(\d+)/gm)].map((m) => +m[1]));
  assert.deepEqual(listed("着手できる"), new Set(got.issues.filter((i) => i.open && i.status === "ready").map((i) => i.n)));
  assert.deepEqual(listed("待ち"), new Set(got.issues.filter((i) => i.open && i.status === "wait").map((i) => i.n)));
});

test("本文・予約の所有者など、表示に要らないものは渡さない。本文の検索は番号だけを返す", async (t) => {
  const port = await open(t, async () => demo(120));
  const body = (await get(port, "/data.json")).body, got = JSON.parse(body);
  assert.doesNotMatch(body, /"body"|ownerId|owner-secret|"scope"|"base"|本文だけの言葉/);
  const c = got.issues.find((i) => i.claim);
  assert.ok(c.claim.ai && c.claim.branch && c.claim.generation, "予約の担当・ブランチ・世代は出す");
  const s = JSON.parse((await get(port, `/search?q=${encodeURIComponent("本文だけの言葉 kw57")}`)).body);
  assert.deepEqual(s, { ns: [57] });
  assert.deepEqual(JSON.parse((await get(port, `/search?q=${"x".repeat(5000)}`)).body), { ns: [] });
  assert.equal((await get(port, "/search?repo=other/repo&q=kw1")).code, 200, "任意のリポジトリは受け付けない（引数を見ない）");
});

test("ほかのサイトのページからは読めない。CSP は外の場所・<style> を許さない", async (t) => {
  const port = await open(t, async () => demo(5));
  const ask = (headers) => new Promise((done, fail) => request({ host: "127.0.0.1", port, path: "/data.json", headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => { res.resume(); done(res.statusCode); }).on("error", fail).end());
  assert.equal(await ask({ origin: "https://evil.example" }), 403);
  assert.equal(await ask({ "sec-fetch-site": "cross-site" }), 403);
  assert.equal(await ask({ "sec-fetch-site": "same-site" }), 403);
  assert.equal(await ask({ origin: `http://127.0.0.1:${port}`, "sec-fetch-site": "same-origin" }), 200);
  assert.equal(await ask({ "sec-fetch-site": "none" }), 200);
  const h = (await get(port, "/")).headers;
  assert.equal(h["cache-control"], "no-store");
  assert.match(h["content-security-policy"], /style-src 'self';/);
  assert.doesNotMatch(h["content-security-policy"], /https?:|\*/);
});

test("取得に失敗したら、理由を返す。一部しか取れなければ、その欄が画面に届く", async (t) => {
  const bad = await open(t, async () => { throw new Error("GitHub から Issue を読めなかった（通信に失敗した）"); });
  const r = await get(bad, "/data.json");
  assert.equal(r.code, 502);
  assert.match(JSON.parse(r.body).error, /読めなかった/);
  const d = { ...build({ issues: [{ number: 1, title: "a", body: "- [ ] x", state: "OPEN", labels: ["作業"], blockedBy: [] }], quality: { status: "unknown", gaps: [{ what: "着手の予約", kind: "network", blocksAll: true }] } }, config), prs: [], records: [], at: new Date().toISOString(), repo: "x" };
  const got = JSON.parse((await get(await open(t, async () => d), "/data.json")).body);
  assert.equal(got.quality.status, "unknown");
  assert.equal(got.issues[0].canStart, false);
  assert.ok(got.issues[0].reasons.some((r) => r.code === "fetch-incomplete" && r.fix));
});

test("開き直しと依存の解消、循環、存在しない依存先が、経路と解除条件つきで届く", () => {
  const row = (number, state, blockedBy = [], extra = {}) => ({ number, title: `t${number}`, body: "- [ ] x", labels: ["作業", "領域:開発基盤"], state, stateReason: state === "CLOSED" ? "COMPLETED" : state === "OPEN" && number === 1 ? "REOPENED" : null, blockedBy: blockedBy.map((n) => ({ number: n, repo: config.repo })), ...extra });
  const view = (issues) => new Map(shape({ ...build({ issues }, config), prs: [], records: [] }, config).issues.map((i) => [i.n, i]));
  // #3 は閉じた #2 を待ち、#2 は開き直された #1 を待つ
  let v = view([row(1, "OPEN"), row(2, "CLOSED", [1]), row(3, "OPEN", [2]), row(4, "OPEN", [5]), row(5, "OPEN", [4]), row(6, "OPEN", [99])]);
  assert.equal(v.get(3).status, "wait");
  assert.deepEqual(v.get(3).blockingIssues[0].path, [3, 2, 1]);
  assert.ok(v.get(3).reasons.find((r) => r.code === "dependency-behind-closed").fix);
  assert.deepEqual(v.get(4).cyclePath, [4, 5, 4]);
  assert.ok(v.get(6).reasons.some((r) => r.code === "dependency-missing"));
  // #1 を閉じれば、#3 は着手できる
  v = view([row(1, "CLOSED"), row(2, "CLOSED", [1]), row(3, "OPEN", [2])]);
  assert.equal(v.get(3).status, "ready");
  assert.equal(v.get(3).canStart, true);
});

test("作業中に前提が欠けたものと、PR の CI の結果が届く", () => {
  const d = demo(400), v = shape(d, config);
  const drifted = v.issues.filter((i) => i.drifted);
  assert.ok(drifted.length && drifted.every((i) => i.work !== "none" && i.readiness === "waiting"));
  assert.ok(v.issues.some((i) => i.prs.some((p) => p.checks)));
});

test("画面は、題・予約の言葉などを必ず esc() を通して入れる。判定を作り直さない", () => {
  const text = readFileSync(new URL("../map/map.js", import.meta.url), "utf8");
  // ${ … .title } や ${ … .next } を esc() なしで入れていない（out() は中で esc() する。i.text は検索用で HTML にしない）
  for (const line of text.split("\n").filter((l) => !/\bout\(|i\.text = /.test(l))) for (const m of line.matchAll(/\$\{([^{}]*\.(?:title|next|reason|branch|what|text|ai|path))\}/g)) assert.match(m[1], /^esc\(/, m[0]);
  assert.doesNotMatch(text, /\bbuild\(|canStart\s*=|\.status\s*=[^=]|readiness\s*=[^=]/, "画面で判定を決め直さない");
});
