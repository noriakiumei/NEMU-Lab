// この PC だけに出す、読むだけのサーバー。Issue マップと図鑑が使う。
// - 127.0.0.1 だけで待つ。ほかの PC からは見えない
// - Host が違う頼みは断る（外のサイトが名前をすり替えて読むのを防ぐ）
// - ページが外の場所と通信できないように、CSP を必ず付ける
// - ほかのサイトのページからの読み込み（Origin・Sec-Fetch-Site）は断る。中身を読まれなくても、取得を動かさせない
import { spawn } from "node:child_process";
import { createServer } from "node:http";

/** respond(url) は { code, type, body } を返す。ないときは null */
export async function serveLocal({ port, open = true, path = "/", csp, respond }) {
  const server = createServer(async (req, res) => {
    const send = (code, type, body) => {
      res.writeHead(code, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cross-Origin-Resource-Policy": "same-origin", "Cross-Origin-Opener-Policy": "same-origin", "Content-Security-Policy": csp, "Content-Type": type.startsWith("text/") || type === "application/json" ? `${type}; charset=utf-8` : type });
      res.end(body);
    };
    const here = server.address().port;
    if (![`127.0.0.1:${here}`, `localhost:${here}`].includes(req.headers.host)) return send(403, "text/plain", "この PC の中からだけ開ける");
    const site = req.headers["sec-fetch-site"], origin = req.headers.origin;
    if ((site && !["same-origin", "none"].includes(site)) || (origin && ![`http://127.0.0.1:${here}`, `http://localhost:${here}`].includes(origin))) return send(403, "text/plain", "ほかのサイトからは読めない");
    if (req.method !== "GET") return send(405, "text/plain", "読むだけ");
    try {
      const hit = await respond(new URL(req.url, "http://localhost"));
      return hit ? send(hit.code ?? 200, hit.type, hit.body) : send(404, "text/plain", "ない");
    } catch (e) { return send(502, "application/json", JSON.stringify({ error: e.message })); }
  });
  await new Promise((done, fail) => {
    // 使われている番号なら、空いている番号にする
    server.on("error", (e) => (e.code === "EADDRINUSE" && port ? ((port = 0), server.listen(0, "127.0.0.1")) : fail(e)));
    server.once("listening", done);
    server.listen(port, "127.0.0.1");
  });
  const url = `http://127.0.0.1:${server.address().port}${path}`;
  if (open) {
    const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
    spawn(cmd, args, { stdio: "ignore", detached: true, windowsHide: true }).on("error", () => {}).unref();
  }
  return { server, url };
}

/** 続けて読んでも GitHub を呼びすぎないように、20 秒は同じものを返す */
export function keep(make, ms = 2e4) {
  let kept = null;
  return async (...args) => {
    if (!kept || Date.now() - kept.time > ms) kept = { body: await make(...args), time: Date.now() };
    return kept.body;
  };
}
