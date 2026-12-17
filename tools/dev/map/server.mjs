// Issue マップを、この PC だけに出す。GitHub の鍵は gh の中にあり、ここにもブラウザにも渡らない。
// - 127.0.0.1 だけで待つ。ほかの PC からは見えない
// - Host が違う頼みは断る（外のサイトが名前をすり替えて読むのを防ぐ）
// - ページは外の場所と通信できない（CSP）
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { config } from "../lib/config.mjs";

const file = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)));
const FILES = { "/": ["index.html", "text/html"], "/map.js": ["map.js", "text/javascript"], "/map.css": ["map.css", "text/css"], "/model.mjs": ["../lib/model.mjs", "text/javascript"] };
const HEADERS = {
  "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

export function handler({ read, port }) {
  let kept = null;
  return async (req, res) => {
    const send = (code, type, body) => { res.writeHead(code, { ...HEADERS, "Content-Type": `${type}; charset=utf-8` }); res.end(body); };
    if (![`127.0.0.1:${port()}`, `localhost:${port()}`].includes(req.headers.host)) return send(403, "text/plain", "この PC の中からだけ開ける");
    if (req.method !== "GET") return send(405, "text/plain", "読むだけ");
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/data.json") {
      try {
        // 続けて押しても GitHub を呼びすぎないように、20 秒は同じものを返す
        if (!kept || Date.now() - kept.time > 2e4) kept = { time: Date.now(), body: JSON.stringify({ ...(await read({ fresh: url.searchParams.has("fresh") })), config: { areas: config.areas, repo: config.repo } }) };
        return send(200, "application/json", kept.body);
      } catch (e) { return send(502, "application/json", JSON.stringify({ error: e.message })); }
    }
    const hit = Object.hasOwn(FILES, url.pathname) && FILES[url.pathname];
    return hit ? send(200, hit[1], file(hit[0])) : send(404, "text/plain", "ない");
  };
}

export async function serve({ port, open = true, read }) {
  if (!read) {
    const [{ load }, { latest }, { root }] = await Promise.all([import("../lib/github.mjs"), import("../lib/records.mjs"), import("../lib/sh.mjs")]);
    read = async (o) => ({ ...load(o), records: latest(root(), 500) });
  }
  const server = createServer(handler({ read, port: () => server.address().port }));
  await new Promise((done, fail) => {
    // 使われている番号なら、空いている番号にする
    server.on("error", (e) => (e.code === "EADDRINUSE" && port ? ((port = 0), server.listen(0, "127.0.0.1")) : fail(e)));
    server.once("listening", done);
    server.listen(port, "127.0.0.1");
  });
  const url = `http://127.0.0.1:${server.address().port}/`;
  if (open) {
    const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
    spawn(cmd, args, { stdio: "ignore", detached: true, windowsHide: true }).on("error", () => {}).unref();
  }
  return { server, url };
}
