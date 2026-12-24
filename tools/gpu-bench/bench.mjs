// NEMU. の GPU 使用率を、家の中・デスクトップに出たあと・いくつかの条件で測る（Windows 用）。
// 使い方： node bench.mjs "C:\...\nemu.exe" [結果の json の出力先]
// NEMU. を WebView2 のリモートデバッグつきで起動し、CDP で状態を切り替えながら、Windows の GPU カウンターを読む。
// アプリのコードは変えない。先に、動いている NEMU. を終了しておくこと（このスクリプトは既存のプロセスを止めない）。
import { spawn, execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const exe = process.argv[2];
const outFile = process.argv[3] ?? "gpu-bench-result.json";
const PORT = 9333;
const SAMPLE_SEC = Number(process.env.BENCH_SAMPLE_SEC ?? 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!exe) throw new Error("nemu.exe の場所を渡して");

const ps = (script) => execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

function processes() {
  const rows = JSON.parse(ps("Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress"));
  return rows.map((r) => ({ pid: r.ProcessId, parent: r.ParentProcessId, name: r.Name }));
}
if (processes().some((p) => p.name.toLowerCase() === "nemu.exe")) {
  console.error("NEMU. がもう動いている。タスクトレイから終了してから、もう一度実行して");
  process.exit(2);
}

/** root とその子孫の pid */
function tree(root) {
  const all = processes();
  const pids = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of all) if (pids.has(p.parent) && !pids.has(p.pid)) { pids.add(p.pid); grew = true; }
  }
  return { pids, dwm: new Set(all.filter((p) => p.name.toLowerCase() === "dwm.exe").map((p) => p.pid)) };
}

/** sec 秒のあいだ 1 秒ごとに GPU（3D エンジン）の使用率を読み、pid ごとに平均する */
function gpu(sec) {
  const text = ps(
    `$s = Get-Counter '\\GPU Engine(*engtype_3D)\\Utilization Percentage' -SampleInterval 1 -MaxSamples ${sec} -ErrorAction SilentlyContinue; ` +
      `$i = 0; foreach ($set in $s) { foreach ($c in $set.CounterSamples) { "$i," + $c.InstanceName + "," + $c.CookedValue.ToString([cultureinfo]::InvariantCulture) }; $i++ }`,
  );
  const byPid = new Map();
  let samples = 0;
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\d+),pid_(\d+)_.*,([\d.eE+-]+)$/.exec(line.trim());
    if (!m) continue;
    samples = Math.max(samples, Number(m[1]) + 1);
    byPid.set(Number(m[2]), (byPid.get(Number(m[2])) ?? 0) + Number(m[3]));
  }
  for (const [pid, v] of byPid) byPid.set(pid, v / Math.max(1, samples));
  return byPid;
}

// ---- CDP ----
class Page {
  constructor(ws) { this.ws = ws; this.id = 0; this.waiting = new Map(); ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); const w = this.waiting.get(m.id); if (w) { this.waiting.delete(m.id); w(m); } }); }
  static async open(url) { const ws = new WebSocket(url); await new Promise((ok, ng) => { ws.addEventListener("open", ok); ws.addEventListener("error", ng); }); return new Page(ws); }
  send(method, params = {}) { const id = ++this.id; return new Promise((ok) => { this.waiting.set(id, ok); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
    return r.result?.result?.value;
  }
}
async function targets() {
  try { return await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); } catch { return []; }
}

// requestAnimationFrame を間引けるようにする（div=1 そのまま、2 なら 1 つおき、0 なら止める）。呼ばれた回数も数える
const HOOK = `(() => { if (window.__bench) return; const o = window.requestAnimationFrame.bind(window);
  const b = window.__bench = { div: 1, frames: 0, raw: 0 };
  (function count() { b.raw++; o(count); })();
  window.requestAnimationFrame = (cb) => { let left = b.div; const tick = (t) => { if (b.div === 0) { left = 1; o(tick); return; } if (--left > 0) { o(tick); return; } b.frames++; cb(t); }; return o(tick); };
})()`;

const child = spawn(exe, [], { env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` }, stdio: "ignore", detached: false });
const stop = () => { try { execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" }); } catch {} };
process.on("exit", stop);

try {
  let list = [];
  for (let i = 0; i < 60; i++) {
    list = (await targets()).filter((t) => t.type === "page");
    if (list.some((t) => /settings\.html/.test(t.url)) && list.some((t) => !/settings\.html|preview\.html/.test(t.url))) break;
    await sleep(1000);
  }
  const bodyT = list.find((t) => !/settings\.html|preview\.html/.test(t.url));
  const houseT = list.find((t) => /settings\.html/.test(t.url));
  if (!bodyT || !houseT) throw new Error("NEMU. のウィンドウが見つからない: " + JSON.stringify(list.map((t) => t.url)));
  const body = await Page.open(bodyT.webSocketDebuggerUrl);
  const house = await Page.open(houseT.webSocketDebuggerUrl);
  await sleep(8000); // 読み込みを待つ
  await body.eval(HOOK);
  await house.eval(HOOK);
  const invoke = (cmd, args) => house.eval(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)}).then(() => true)`);

  const info = {
    exe,
    when: new Date().toISOString(),
    body: await body.eval(`(() => { const c = document.querySelector('#stage'); const g = document.createElement('canvas').getContext('webgl'); const e = g && g.getExtension('WEBGL_debug_renderer_info'); return { dpr: devicePixelRatio, screen: [screen.width, screen.height], window: [innerWidth, innerHeight], canvas: [c.width, c.height], gpu: e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : null, shadow: localStorage.getItem('nemu.shadow'), antialias: localStorage.getItem('nemu.antialias'), size: localStorage.getItem('nemu.size') }; })()`),
    house: await house.eval(`(() => { const c = document.querySelector('.house-canvas'); return { dpr: devicePixelRatio, window: [innerWidth, innerHeight], canvas: c ? [c.width, c.height] : null }; })()`),
  };
  console.log(JSON.stringify(info));

  const rate = async (page, sec, before) => { const now = await page.eval("({ frames: __bench.frames, raw: __bench.raw, vis: document.visibilityState })"); return { fps: +((now.frames - before.frames) / sec).toFixed(1), rawFps: +((now.raw - before.raw) / sec).toFixed(1), vis: now.vis }; };
  const snap = (page) => page.eval("({ frames: __bench.frames, raw: __bench.raw })");
  const results = [];
  let baseFps = 60;
  async function measure(name, { bodyDiv = 1, houseDiv = 1, settle = 4000 } = {}) {
    await body.eval(`__bench.div = ${bodyDiv}`);
    await house.eval(`__bench.div = ${houseDiv}`);
    await sleep(settle);
    const { pids, dwm } = tree(child.pid);
    const [b0, h0] = [await snap(body), await snap(house)];
    const t0 = Date.now();
    const usage = gpu(SAMPLE_SEC);
    const sec = (Date.now() - t0) / 1000;
    let nemu = 0, dwmUse = 0, total = 0;
    for (const [pid, v] of usage) { total += v; if (pids.has(pid)) nemu += v; if (dwm.has(pid)) dwmUse += v; }
    const row = { name, nemuGpu: +nemu.toFixed(1), dwmGpu: +dwmUse.toFixed(1), totalGpu: +total.toFixed(1), body: await rate(body, sec, b0), house: await rate(house, sec, h0) };
    results.push(row);
    console.log(JSON.stringify(row));
    return row;
  }

  // ---- 家にいる ----
  const r0 = await measure("room: そのまま");
  baseFps = Math.max(r0.house.rawFps, r0.body.rawFps, 30);
  const d30 = Math.max(2, Math.round(baseFps / 30));
  const d5 = Math.max(2, Math.round(baseFps / 5));
  await measure("room: 体を止める", { bodyDiv: 0 });
  await measure("room: 体を止める・家 5fps", { bodyDiv: 0, houseDiv: d5 });
  await measure("room: 体を止める・家も止める", { bodyDiv: 0, houseDiv: 0 });

  // ---- デスクトップに出す ----
  await body.eval("__bench.div = 1"); await house.eval("__bench.div = 1");
  await invoke("set_nemu_place", { place: "desktop", screenX: null, screenY: null });
  await sleep(9000); // 下から出てきて、立ち止まるまで
  await measure("desktop: そのまま");
  await measure("desktop: 家 5fps", { houseDiv: d5 });
  await measure("desktop: 家 5fps・体 30fps", { houseDiv: d5, bodyDiv: d30 });
  await invoke("set_shadow", { on: false });
  await measure("desktop: 家 5fps・影なし", { houseDiv: d5 });
  await measure("desktop: 家 5fps・体 30fps・影なし", { houseDiv: d5, bodyDiv: d30 });
  await measure("desktop: 家を止める・体 60fps・影なし", { houseDiv: 0 });
  await invoke("set_shadow", { on: info.body.shadow !== "off" });
  await measure("desktop: 家を止める・体 60fps", { houseDiv: 0 });
  await measure("desktop: 家も体も止める（ウィンドウは出たまま）", { houseDiv: 0, bodyDiv: 0 });

  // ---- 家に戻す ----
  await body.eval("__bench.div = 1"); await house.eval("__bench.div = 1");
  await invoke("set_nemu_place", { place: "room", screenX: null, screenY: null });
  await sleep(3000);
  await measure("room: 戻したあと");

  writeFileSync(outFile, JSON.stringify({ info, baseFps, results }, null, 1));
  console.log("\n| 条件 | NEMU. の GPU | dwm の GPU | PC 全体の GPU | 体 fps（目に見える扱いか） | 家 fps |\n| --- | --- | --- | --- | --- | --- |");
  for (const r of results) console.log(`| ${r.name} | ${r.nemuGpu}% | ${r.dwmGpu}% | ${r.totalGpu}% | ${r.body.fps}（${r.body.vis}） | ${r.house.fps}（${r.house.vis}） |`);
} finally {
  stop();
}
