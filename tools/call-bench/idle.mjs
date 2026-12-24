// 何もしていないときに、NEMU. の何が CPU を使っているかを分ける（Windows 用。NEMU-Lab #156）。
// 使い方： node tools/call-bench/idle.mjs "<確認用の nemu.exe>" <確認用の置き場所> [結果の json]
// - AI は呼ばない（同意しない。頭脳の CLI は 3 つとも身代わりにする）。
// - 確認用の nemu.exe は、別の identifier で作ったもの（docs/setup.md「隔離して試す」）。ふだんの NEMU. は止めない・触らない。
// - 家にいるとき・デスクトップに出たときのそれぞれで、体・家の描く処理を止めてみて、差を見る。
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { Page, launch, sleep } from "./lib.mjs";

const [exe, devRoot, outFile = "idle-bench-result.json"] = process.argv.slice(2);
if (!exe || !devRoot) throw new Error('使い方： node idle.mjs "<確認用の nemu.exe>" <確認用の置き場所> [結果の json]');
const PORT = Number(process.env.BENCH_PORT ?? 9345);
const SEC = Number(process.env.BENCH_SAMPLE_SEC ?? 20);
const PROFILE = process.env.BENCH_PROFILE !== "0";

/** root とその子孫のプロセス：{ pid, kind, cpu（秒の累計）, privateMb } */
function processes(root) {
  const text = execFileSync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine,KernelModeTime,UserModeTime,PrivatePageCount | ForEach-Object { '{0}|{1}|{2}|{3}|{4}|{5}' -f $_.ProcessId,$_.ParentProcessId,$_.Name,(([double]$_.KernelModeTime+[double]$_.UserModeTime)/1e7),[int]($_.PrivatePageCount/1MB),$_.CommandLine }"],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const all = text
    .split(/\r?\n/)
    .map((l) => l.split("|"))
    .filter((c) => c.length >= 6)
    .map(([pid, parent, name, cpu, priv, ...cmd]) => ({ pid: +pid, parent: +parent, name, cpu: +cpu, privateMb: +priv, cmd: cmd.join("|") }));
  const pids = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of all) if (pids.has(p.parent) && !pids.has(p.pid)) (pids.add(p.pid), (grew = true));
  }
  return all
    .filter((p) => pids.has(p.pid))
    .map((p) => {
      const type = /--type=([\w-]+)/.exec(p.cmd)?.[1];
      const sub = /--utility-sub-type=([\w.]+)/.exec(p.cmd)?.[1];
      const kind = p.name.toLowerCase() !== "msedgewebview2.exe" ? p.name : type === "utility" ? `webview:${sub?.split(".").at(-1) ?? "utility"}` : `webview:${type ?? "browser"}`;
      return { pid: p.pid, kind, cpu: p.cpu, privateMb: p.privateMb };
    });
}

// requestAnimationFrame を止められるようにし、呼ばれた回数を数える。数えるための描画は足さない（足すと、それ自体が CPU を使う）
const HOOK = `(() => { if (window.__bench) return; const o = window.requestAnimationFrame.bind(window);
  const b = window.__bench = { stop: false, every: 1, frames: 0, timers: 0, held: [] };
  // every が 2 以上なら、画面の書きかえ every 回に 1 回だけ呼ぶ（60Hz で 3 なら 1 秒に 20 回）
  window.requestAnimationFrame = (cb) => { if (b.stop) { b.held.push(cb); return 0; } let left = b.every; const tick = (t) => { if (--left > 0) { o(tick); return; } b.frames++; cb(t); }; return o(tick); };
  b.resume = () => { b.stop = false; for (const cb of b.held.splice(0)) window.requestAnimationFrame(cb); };
  // 3D を何回描いたか（体の WebGL の draw call）
  b.draws = 0; b.clears = 0;
  for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) { if (!C) continue; const P = C.prototype;
    for (const n of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) { const f = P[n]; if (f) P[n] = function (...a) { b.draws++; return f.apply(this, a); }; }
    const c = P.clear; P.clear = function (...a) { b.clears++; return c.apply(this, a); }; }
  // 2D の canvas に何回描いたか（家）
  { const P = window.CanvasRenderingContext2D.prototype; b.images = 0; const f = P.drawImage; P.drawImage = function (...a) { b.images++; return f.apply(this, a); }; }
  const st = window.setTimeout.bind(window); window.setTimeout = (f, ms, ...a) => st(typeof f === "function" ? (...x) => { b.timers++; return f(...x); } : f, ms, ...a);
})()`;

const { child, stop, pages } = await launch(exe, devRoot, PORT, { fakeClaude: true });
try {
  await sleep(15000); // 読み込みを待つ
  const open = {};
  for (const t of await pages()) {
    const name = /settings\.html/.test(t.url) ? "家" : /preview\.html/.test(t.url) ? "プレビュー" : /index\.html|\/$/.test(new URL(t.url).pathname) ? "体" : new URL(t.url).pathname;
    const page = await Page.open(t.webSocketDebuggerUrl);
    await page.send("Performance.enable");
    await page.eval(HOOK);
    open[name] = page;
  }
  const house = open["家"];
  const body = open["体"];
  if (!house || !body) throw new Error("家か体の画面が見つからない: " + Object.keys(open).join("、"));

  const metrics = async (page) => {
    const m = Object.fromEntries((await page.send("Performance.getMetrics")).result.metrics.map((x) => [x.name, x.value]));
    const b = await page.eval("({ frames: __bench.frames, timers: __bench.timers, draws: __bench.draws, clears: __bench.clears, images: __bench.images, vis: document.visibilityState })");
    return { task: m.TaskDuration, script: m.ScriptDuration, layout: m.LayoutDuration + m.RecalcStyleDuration, ...b };
  };
  const results = [];
  async function measure(name, { stopBody = false, stopHouse = false, bodyEvery = 1 } = {}) {
    await body.eval(`__bench.every = ${bodyEvery}`);
    await body.eval(stopBody ? "__bench.stop = true" : "__bench.resume()");
    await house.eval(stopHouse ? "__bench.stop = true" : "__bench.resume()");
    await sleep(4000);
    const p0 = processes(child.pid);
    const m0 = {};
    for (const [n, page] of Object.entries(open)) m0[n] = await metrics(page);
    const t0 = Date.now();
    await sleep(SEC * 1000);
    const m1 = {};
    for (const [n, page] of Object.entries(open)) m1[n] = await metrics(page);
    const sec = (Date.now() - t0) / 1000;
    const p1 = processes(child.pid);
    const cpu = {};
    const mem = {};
    for (const p of p1) {
      const before = p0.find((x) => x.pid === p.pid);
      cpu[p.kind] = (cpu[p.kind] ?? 0) + (before ? p.cpu - before.cpu : 0);
      mem[p.kind] = (mem[p.kind] ?? 0) + p.privateMb;
    }
    // プロセスを読むのにかかる時間もあるので、CPU は「読んだ時刻の差」ではなく、決めた秒数＋読む時間のあいだの値。目安として sec で割る
    const row = {
      name,
      sec: +sec.toFixed(1),
      cpu: Object.fromEntries(Object.entries(cpu).map(([k, v]) => [k, +((v / sec) * 100).toFixed(1)])),
      privateMb: mem,
      pages: Object.fromEntries(Object.keys(open).map((n) => [n, { fps: +((m1[n].frames - m0[n].frames) / sec).toFixed(1), timersPerSec: +((m1[n].timers - m0[n].timers) / sec).toFixed(1), drawCallsPerSec: +((m1[n].draws - m0[n].draws) / sec).toFixed(0), clearsPerSec: +((m1[n].clears - m0[n].clears) / sec).toFixed(1), drawImagePerSec: +((m1[n].images - m0[n].images) / sec).toFixed(0), mainThreadPct: +(((m1[n].task - m0[n].task) / sec) * 100).toFixed(1), scriptPct: +(((m1[n].script - m0[n].script) / sec) * 100).toFixed(1), layoutPct: +(((m1[n].layout - m0[n].layout) / sec) * 100).toFixed(1), vis: m1[n].vis }])),
    };
    row.cpu.total = +Object.values(row.cpu).reduce((a, b) => a + b, 0).toFixed(1);
    results.push(row);
    console.log(JSON.stringify(row));
    return row;
  }

  /** CPU プロファイルを sec 秒とり、自分の時間の多い関数を上から返す */
  async function profile(page, sec) {
    await page.send("Profiler.enable");
    await page.send("Profiler.setSamplingInterval", { interval: 1000 });
    await page.send("Profiler.start");
    await sleep(sec * 1000);
    const { profile: p } = (await page.send("Profiler.stop")).result;
    const self = new Map();
    const dt = p.timeDeltas ?? [];
    const byId = new Map(p.nodes.map((n) => [n.id, n]));
    p.samples.forEach((id, i) => {
      const f = byId.get(id).callFrame;
      const key = `${f.functionName || "(名前なし)"} ${f.url.split("/").at(-1)}:${f.lineNumber}:${f.columnNumber}`;
      self.set(key, (self.get(key) ?? 0) + (dt[i] ?? 0));
    });
    const total = (p.endTime - p.startTime) / 1000;
    return [...self].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => ({ fn: k, pct: +((v / 1000 / total) * 100).toFixed(1) }));
  }

  // はじめての起動では、どこにいるかが決まっていないので、家に入れてから測る
  await house.invoke("set_nemu_place", { place: "room", screenX: null, screenY: null });
  await sleep(12000);
  await measure("家：そのまま");
  await measure("家：体を止める", { stopBody: true });
  await measure("家：家を止める", { stopHouse: true });
  await measure("家：体も家も止める", { stopBody: true, stopHouse: true });
  // 家の絵も、設定の「動きのなめらかさ」に合わせて描き直す回数を減らす（NEMU-Lab #160）
  for (const [level, label] of [["normal", "ふつう"], ["light", "軽い"], ["smooth", "なめらか"]]) {
    await house.eval(`localStorage.setItem("nemu.smoothness", ${JSON.stringify(level)})`);
    await measure(`家：なめらかさ「${label}」`);
  }
  const profiles = {};
  if (PROFILE) {
    await body.eval("__bench.resume()");
    await house.eval("__bench.resume()");
    await sleep(3000);
    profiles["家にいるとき"] = { 家: await profile(house, 10), 体: await profile(body, 10) };
  }

  await body.eval("__bench.resume()");
  await house.eval("__bench.resume()");
  await house.invoke("set_nemu_place", { place: "desktop", screenX: null, screenY: null });
  await sleep(10000); // 下から出てきて、立ち止まるまで
  const info = await body.eval(`(() => { const c = document.querySelector('#stage'); return { dpr: devicePixelRatio, screen: [screen.width, screen.height], hz: null, canvas: c ? [c.width, c.height] : null, shadow: localStorage.getItem('nemu.shadow'), antialias: localStorage.getItem('nemu.antialias'), size: localStorage.getItem('nemu.size') }; })()`);
  await measure("デスクトップ：そのまま");
  await measure("デスクトップ：体を止める", { stopBody: true });
  await measure("デスクトップ：家を止める", { stopHouse: true });
  await measure("デスクトップ：体も家も止める", { stopBody: true, stopHouse: true });
  // ここからは、家を止めたまま、体だけの条件を比べる
  await measure("デスクトップ・家を止める：体を 1 秒に 20 回", { stopHouse: true, bodyEvery: 3 });
  await measure("デスクトップ・家を止める：体を 1 秒に 15 回", { stopHouse: true, bodyEvery: 4 });
  await measure("デスクトップ・家を止める：体を 1 秒に 10 回", { stopHouse: true, bodyEvery: 6 });
  await house.eval("__bench.resume()");
  await house.invoke("set_shadow", { on: false });
  await measure("デスクトップ・家を止める：影なし", { stopHouse: true });
  await measure("デスクトップ・家を止める：影なし・1 秒に 15 回", { stopHouse: true, bodyEvery: 4 });
  await house.eval("__bench.resume()");
  await house.invoke("set_shadow", { on: info.shadow !== "off" });
  await body.eval("__bench.every = 1");
  // 設定の「動きのなめらかさ」（app/src/smoothness.ts）。家のウィンドウで選ぶと、体のウィンドウに storage のイベントで届く
  for (const [level, label] of [["normal", "ふつう"], ["light", "軽い"], ["smooth", "なめらか"]]) {
    await house.eval(`localStorage.setItem("nemu.smoothness", ${JSON.stringify(level)})`);
    await measure(`デスクトップ・家を止める：なめらかさ「${label}」`, { stopHouse: true });
  }
  if (PROFILE) {
    await body.eval("__bench.resume()");
    await house.eval("__bench.resume()");
    await sleep(3000);
    profiles["デスクトップにいるとき"] = { 家: await profile(house, 10), 体: await profile(body, 10) };
  }

  writeFileSync(outFile, JSON.stringify({ exe, when: new Date().toISOString(), sampleSec: SEC, info, results, profiles }, null, 2));
} finally {
  stop();
}
