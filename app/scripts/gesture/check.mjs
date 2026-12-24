// しぐさの試作を、画面に出さないブラウザで動かして測る。app/ で：node scripts/gesture/check.mjs [--acts yawn,look] [--mode stand|sit|cut] [--model nelka] [--port 1471] [--shots 出力先]
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "vite";
import { APP } from "../links/bundle.mjs";

const args = process.argv.slice(2);
const shots = args.includes("--shots") ? args[args.indexOf("--shots") + 1] : null;
const acts = (args.includes("--acts") ? args[args.indexOf("--acts") + 1] : "scratch,yawn,cough,look").split(",");
const option = (name, or) => (args.includes(name) ? args[args.indexOf(name) + 1] : or);
const mode = option("--mode", "stand");
const PORT = Number(option("--port", 1471));
const SHOTS = { scratch: [0.45, 1.1], yawn: [1.0, 2.6], cough: [0.4, 1.2], look: [0.7, 1.5, 2.9] };
const EDGE = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
const vite = await createServer({ root: APP, configFile: false, server: { port: PORT, strictPort: true, watch: null, hmr: false }, logLevel: "warn" });
await vite.listen();
const profile = mkdtempSync(join(tmpdir(), "nemu-gesture-"));
const edge = spawn(EDGE, ["--headless=new", `--remote-debugging-port=${PORT + 8000}`, `--user-data-dir=${profile}`, "--window-size=1280,720", "--mute-audio", "--no-first-run", "about:blank"], { stdio: "ignore" });
let ws;
try {
  let page;
  for (let i = 0; i < 150 && !page; i++) {
    await new Promise((r) => setTimeout(r, 200));
    page = await fetch(`http://127.0.0.1:${PORT + 8000}/json`).then((r) => r.json()).then((l) => l.find((p) => p.type === "page"), () => null);
  }
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, e) => { ws.onopen = r; ws.onerror = e; });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.method === "Runtime.exceptionThrown") console.log("ページの失敗:", m.params.exceptionDetails.exception?.description);
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  };
  const call = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const run = async (expression) => {
    const { result } = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
    return result.result.value;
  };
  await call("Runtime.enable");
  await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await call("Page.navigate", { url: `http://localhost:${PORT}/scripts/gesture/compare.html?model=${option("--model", "nemu")}` });
  let ready = false;
  for (let i = 0; i < 900 && !ready; i++) {
    await new Promise((r) => setTimeout(r, 200));
    ready = await run("!!window.measure");
  }
  if (!ready) throw new Error("ページが開けない");
  console.log("頭の形を測る時間（ミリ秒）", await run("cost()"));
  if (shots) {
    if (mode === "sit") await run("sit()");
    mkdirSync(shots, { recursive: true });
    for (const [n, sec, side, act] of acts.flatMap((a) => [...SHOTS[a].map((t) => [`${a}-${t}`, t, 1, a]), [`${a}-left`, SHOTS[a][1], -1, a]])) {
      await run(`pose(${sec}, ${side}, "${act}")`);
      writeFileSync(join(shots, `${n}.png`), Buffer.from((await call("Page.captureScreenshot", { format: "png" })).result.data, "base64"));
      await run("pose(7, 1)");
    }
  }
  // --try '[{"path":{...}}, ...]'：台本の値を変えて、試作だけを測り比べる
  if (args.includes("--try")) {
    for (const change of JSON.parse(args[args.indexOf("--try") + 1])) {
      const r = (await run(`Object.assign(scripts["${acts[0]}"], ${JSON.stringify(change)}); measure(8, 1, "${acts[0]}")`))[0];
      console.log(JSON.stringify(change), JSON.stringify(r.worst), r.seen[0].moves);
    }
  } else if (!shots) for (const act of acts) for (const r of await run(`measure(12, undefined, "${act}", "${mode}")`)) {
    console.log(act, r.which, JSON.stringify(r.worst), JSON.stringify(r.head));
    for (const s of r.seen) console.log("  ", JSON.stringify(s));
  }
} finally {
  if (ws?.readyState === 1) ws.send(JSON.stringify({ id: 1e9, method: "Browser.close" }));
  await new Promise((r) => setTimeout(r, 1500));
  edge.kill();
  await vite.close();
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* ブラウザがまだつかんでいる */ }
}
process.exit(0);
