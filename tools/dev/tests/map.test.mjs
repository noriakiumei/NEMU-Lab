import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { test } from "node:test";
import { serve } from "../map/server.mjs";
import { demo } from "./demo.mjs";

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
test("3,000 件でも、計算は 2 秒以内。循環と存在しない依存先も見つかる", () => {
  const t = performance.now(), d = demo(3000);
  assert.ok(performance.now() - t < 2000);
  assert.equal(d.issues.length, 3000);
  assert.ok(d.problems.some((p) => p.code === "cycle") && d.problems.some((p) => p.code === "missing"));
});
