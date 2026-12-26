// 手と手・前腕と前腕・手と体の重なりを、全部の動きと踊りで測り、ひどい順に並べる。画面に出さないブラウザで、実際のモデルを動かす。
// 使い方（app/ で）：node scripts/contact/measure.mjs [--model nemu|nemu-next|nelka] [--only groove-lull,idle-] [--dance 踊りのファイル.json] [--json 出力先] [--jobs 3] [--raw] [--check]
//   --raw は、手を離すしくみ（src/characters/contact.ts）を切って、動きが決めた形のまま測る。
//   --only は、id の頭が合うものだけ。--check は、目につく重なりが LIMIT をこえる動きがあれば失敗で終わる（新しい動きを足したとき）。
//   ブラウザは Edge か Chrome。ほかの場所にあるなら、環境変数 CHROME に書く
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const args = process.argv.slice(2);
const option = (name, other) => (args.includes(name) ? args[args.indexOf(name) + 1] : other);
const model = option("--model", "nemu");
const only = option("--only", "").split(",").filter(Boolean);
const jobs = Number(option("--jobs", "3"));
const extra = args.flatMap((a, i) => (a === "--dance" ? [JSON.parse(readFileSync(args[i + 1], "utf8"))] : []));
/** 重なりが目につくコマが、この割合をこえたら失敗にする（--check） */
const LIMIT = 0.05;

const BROWSER = [process.env.CHROME, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p && existsSync(p));
if (!BROWSER) throw new Error("Edge も Chrome も見つからない（環境変数 CHROME に場所を書く）");

const vite = await createServer({
  root: fileURLToPath(new URL("../../", import.meta.url)), configFile: false,
  server: { port: 1475, watch: null, hmr: false }, logLevel: "error",
});
await vite.listen();
const url = `http://localhost:${vite.config.server.port}/scripts/contact/measure.html`;
const browser = spawn(BROWSER, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${mkdtempSync(join(tmpdir(), "nemu-contact-"))}`,
  "--enable-unsafe-swiftshader", "--mute-audio", "--no-first-run", ...(process.platform === "linux" ? ["--no-sandbox"] : []), "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const port = await new Promise((done, fail) => {
  let text = "";
  browser.stderr.on("data", (d) => {
    const m = /DevTools listening on ws:\/\/[^:]+:(\d+)/.exec((text += d));
    if (m) done(m[1]);
  });
  browser.on("exit", () => fail(new Error("ブラウザが開かない\n" + text)));
});

async function open() {
  const page = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: "PUT" }).then((r) => r.json());
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, e) => { ws.onopen = r; ws.onerror = e; });
  const waiting = new Map();
  let id = 0;
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  };
  const run = async (expression) => {
    const m = await new Promise((r) => {
      waiting.set(++id, r);
      ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    });
    const failed = m.error?.message ?? m.result?.exceptionDetails?.exception?.description;
    if (failed) throw new Error(failed);
    return m.result.result.value;
  };
  for (let i = 0; !(await run("!!window.ready")); i++) {
    if (i > 300) throw new Error("ページが開かない");
    await new Promise((r) => setTimeout(r, 200));
  }
  await run(`window.extra = ${JSON.stringify(extra)}; 0`);
  return run;
}

const KEYS = ["hands", "body", "coat", "arms"];
const results = [];
let bad = [];
try {
  const pages = await Promise.all(Array.from({ length: jobs }, open));
  const list = (await pages[0]("list(extra)")).filter((p) => !only.length || only.some((o) => p.id.startsWith(o))).sort((a, b) => b.seconds - a.seconds);
  await Promise.all(pages.map(async (run) => {
    for (let play; (play = list.shift()); ) results.push(await run(`measure(${JSON.stringify(model)}, ${JSON.stringify(play.id)}, extra, ${args.includes("--raw")})`));
  }));
  const share = (r, key) => r.bad[key] / r.frames;
  const worst = (r) => KEYS.reduce((sum, key) => sum + share(r, key), 0);
  results.sort((a, b) => worst(b) - worst(a) || KEYS.reduce((sum, key) => sum + b[key] - a[key], 0));
  const cell = (r, key) => `${String(Math.round(100 * share(r, key))).padStart(3)}% ${r[key].toFixed(0).padStart(3)}mm@${r[`${key}At`].toFixed(1).padStart(5)}s`;
  console.log("（重なりが目につくコマの割合、いちばん深い所、その時刻）\n  手と手            手と体            手と服の外側      前腕と前腕        急さ  動き");
  for (const r of results) console.log(`${KEYS.map((key) => cell(r, key)).join("  ")}  ${r.jerk.toFixed(0).padStart(4)}  ${r.id}（${r.label}）`);
  if (option("--json")) writeFileSync(option("--json"), JSON.stringify(results, null, 1));
  bad = results.filter((r) => KEYS.some((key) => share(r, key) > LIMIT));
  console.log(`${results.length} 個のうち、目につく重なりが ${LIMIT * 100}% をこえるもの：${bad.length} 個`);
} finally {
  browser.kill();
  await vite.close();
}
process.exit(args.includes("--check") && bad.length ? 1 : 0);
