// つなぎを録画する：film.html を、画面に出さないブラウザ（Edge）で開き、1 コマずつ進めて撮る。使う人の画面は触らない。
// 使い方（app/ で）：node scripts/links/film.mjs [出力フォルダ] [--page film.html か compare.html?set=press など] [--stills 1,5,12]
// 出力：film.webm（--stills なら、その秒の画像だけ）。ffmpeg があれば film.mp4 も。
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "vite";
import { APP } from "./bundle.mjs";

const args = process.argv.slice(2);
const stills = args.includes("--stills") ? args[args.indexOf("--stills") + 1].split(",").map(Number) : null;
const out = resolve(args[0] && !args[0].startsWith("--") ? args[0] : join(APP, "node_modules", ".nemu-film"));
mkdirSync(out, { recursive: true });
const FPS = 30;
const page_ = args.includes("--page") ? args[args.indexOf("--page") + 1] : "film.html";
const EDGE = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
if (!EDGE) throw new Error("Edge が見つからない");

const vite = await createServer({ root: APP, configFile: false, server: { port: 1467, strictPort: true, watch: null, hmr: false }, logLevel: "warn" });
await vite.listen();
const port = 9467;
if (await fetch(`http://127.0.0.1:${port}/json`).then(() => true, () => false)) throw new Error(`ポート ${port} に、前の録画のブラウザが残っている`);
const edge = spawn(EDGE, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), "nemu-film-"))}`,
  "--window-size=1280,720", "--hide-scrollbars", "--mute-audio", "--no-first-run", "--autoplay-policy=no-user-gesture-required", "about:blank"], { stdio: "ignore" });
let ws;
try {
  let page;
  for (let i = 0; i < 100 && !page; i++) {
    await new Promise((r) => setTimeout(r, 200));
    page = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((p) => p.type === "page"), () => null);
  }
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, e) => { ws.onopen = r; ws.onerror = e; });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.method === "Runtime.exceptionThrown") console.log("ページの失敗:", m.params.exceptionDetails.exception?.description);
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    m.error ? w[1](new Error(m.error.message)) : w[0](m.result);
  };
  const call = (method, params = {}) => new Promise((r, e) => {
    waiting.set(++id, [r, e]);
    ws.send(JSON.stringify({ id, method, params }));
  });
  const run = async (expression) => {
    const r = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "失敗");
    return r.result.value;
  };
  await call("Runtime.enable");
  await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await call("Page.navigate", { url: `http://localhost:1467/scripts/links/${page_}` });
  let ready = false;
  for (let i = 0; i < 600 && !ready; i++) {
    await new Promise((r) => setTimeout(r, 200));
    ready = await run("!!window.film");
  }
  if (!ready) throw new Error("ページが開けない");
  const began = Date.now();
  const shots = [];
  let more = true;
  for (let i = 0; more; i++) {
    more = await run(`film.step(${60 / FPS})`);
    const sec = (i + 1) / FPS;
    if (stills) {
      const s = stills.find((x) => Math.abs(x - sec) < 0.5 / FPS);
      if (s !== undefined) writeFileSync(join(out, `still-${s}.png`), Buffer.from((await call("Page.captureScreenshot", { format: "png" })).data, "base64"));
      if (sec > Math.max(...stills)) break;
      continue;
    }
    shots.push((await call("Page.captureScreenshot", { format: "jpeg", quality: 88 })).data);
    if (i % 150 === 0) console.log(`${sec.toFixed(0)} 秒ぶん（${((Date.now() - began) / 1000).toFixed(0)} 秒かかった）`);
  }
  if (!stills) {
    shots.forEach((s, i) => writeFileSync(join(out, `f${String(i).padStart(5, "0")}.jpg`), Buffer.from(s, "base64")));
    const ff = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(FPS), "-i", join(out, "f%05d.jpg"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "22", join(out, "film.mp4")]);
    if (ff.status === 0) console.log("film.mp4 を書いた");
    else {
      await run(`window.__q = []; window.__done = false; window.__video = film.encode(async () => { while (!window.__q.length && !window.__done) await new Promise(r => setTimeout(r, 5)); return window.__q.shift() ?? null; }, ${FPS}); 0`);
      for (const s of shots) await run(`window.__q.push("data:image/jpeg;base64,${s}"); 0`);
      const url = await run("window.__done = true; window.__video");
      writeFileSync(join(out, "film.webm"), Buffer.from(url.split(",")[1], "base64"));
      console.log("film.webm を書いた");
    }
  }
  console.log(out);
} finally {
  // edge.kill() では本体が残るので、ブラウザに閉じるよう頼む（残ると、次の録画が古いブラウザにつながる）
  if (ws?.readyState === 1) ws.send(JSON.stringify({ id: 1e9, method: "Browser.close" }));
  await new Promise((r) => setTimeout(r, 1000));
  ws?.close();
  edge.kill();
  await vite.close();
}
process.exit(0);
