// Issue マップの画面の速さを、手元の Chrome か Edge（見えない画面）で測る。外には通信しない。
// node tools/dev/tests/map-perf-browser.mjs http://127.0.0.1:4176/ [ほかの URL…]
// 先に node tools/dev/tests/demo.mjs 5000 4176 dense などで架空のマップを開いておく。ブラウザの場所は NEMU_BROWSER で替えられる。
// 測るもの（map-perf-browser.js）：初画面、data.json の取得、7 つの見かたの切り替え、領域の絞り込み
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CANDIDATES = [process.env.NEMU_BROWSER, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/opt/pw-browsers/chromium", "/usr/bin/chromium", "/usr/bin/google-chrome"].filter(Boolean);
const script = readFileSync(new URL("./map-perf-browser.js", import.meta.url), "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open() {
  const exe = CANDIDATES.find((p) => existsSync(p));
  if (!exe) throw new Error("Chrome か Edge が見つからない（NEMU_BROWSER に場所を書く）");
  const dir = mkdtempSync(join(tmpdir(), "nemu-map-perf-"));
  const proc = spawn(exe, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "--disable-extensions", "--window-size=1280,800", "about:blank"], { stdio: "ignore" });
  let port;
  for (let k = 0; k < 100 && !port; k++) { await sleep(100); try { port = readFileSync(join(dir, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch {} }
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0;
  const wait = new Map();
  ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); wait.get(m.id)?.(m); wait.delete(m.id); });
  const send = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
  return { send, evaluate, close: () => { ws.close(); proc.kill(); setTimeout(() => rmSync(dir, { recursive: true, force: true }), 500); } };
}

const b = await open();
try {
  for (const url of process.argv.slice(2)) {
    await b.send("Page.navigate", { url });
    const t = Date.now();
    while (Date.now() - t < 20000 && !(await b.evaluate("document.querySelectorAll('#view > *').length"))) await sleep(50);
    await sleep(500);
    console.log(url, JSON.stringify(await Promise.race([b.evaluate(script), sleep(240000).then(() => "4 分で終わらなかった")])));
  }
} finally { b.close(); }
