// 画面（WebView2）が使うメモリを、プロセスの種類ごと・ページごとに測る（NEMU-Lab #166）。
// 使い方：node tools/call-bench/mem.mjs <nemu.exe> <NEMU_DEV_ROOT にするフォルダ> <結果の .json>
// Claude Code・Codex・Antigravity は、何もしない身代わりに置きかえる。値はプライベートメモリ（MB）。
import { writeFileSync } from "node:fs";
import { Page, launch, processes, sleep } from "./lib.mjs";

const [exe, devRoot, out] = process.argv.slice(2);
if (!exe || !devRoot || !out) throw new Error("使い方：node mem.mjs <nemu.exe> <devRoot> <out.json>");
const PORT = 9347;
// WebGL に送った絵とバッファを数える。大きさは、1 ピクセル 4 バイト（ミップマップつきは 4/3 倍）で見積もる
const GL_HOOK = `(() => { const g = window.__gl = { tex: new Map(), rb: new Map(), bound: new Map(), brb: null, n: 0 };
  for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) { if (!C) continue; const P = C.prototype;
    const bt = P.bindTexture; P.bindTexture = function (t, x) { g.bound.set(t, x); return bt.call(this, t, x); };
    const ti = P.texImage2D; P.texImage2D = function (...a) { const x = g.bound.get(a[0]); let w, h; if (a.length >= 9) { w = a[3]; h = a[4]; } else { const src = a[5]; w = src?.width ?? src?.videoWidth ?? 0; h = src?.height ?? src?.videoHeight ?? 0; }
      if (x && a[1] === 0) { const e = g.tex.get(x) ?? { id: ++g.n, mip: false }; e.w = w; e.h = h; g.tex.set(x, e); } return ti.apply(this, a); };
    const ts = P.texStorage2D; if (ts) P.texStorage2D = function (...a) { const x = g.bound.get(a[0]); if (x) g.tex.set(x, { id: ++g.n, w: a[3], h: a[4], mip: a[1] > 1 }); return ts.apply(this, a); };
    const gm = P.generateMipmap; P.generateMipmap = function (t) { const e = g.tex.get(g.bound.get(t)); if (e) e.mip = true; return gm.call(this, t); };
    const dt = P.deleteTexture; P.deleteTexture = function (x) { g.tex.delete(x); return dt.call(this, x); };
    const br = P.bindRenderbuffer; P.bindRenderbuffer = function (t, x) { g.brb = x; return br.call(this, t, x); };
    const rs = P.renderbufferStorage; P.renderbufferStorage = function (...a) { if (g.brb) g.rb.set(g.brb, { w: a[2], h: a[3], samples: 1 }); return rs.apply(this, a); };
    const rm = P.renderbufferStorageMultisample; if (rm) P.renderbufferStorageMultisample = function (...a) { if (g.brb) g.rb.set(g.brb, { w: a[3], h: a[4], samples: a[1] || 1 }); return rm.apply(this, a); };
  }
  g.report = () => { const mb = (e) => Math.round(e.w * e.h * 4 * (e.mip ? 4 / 3 : 1) * (e.samples ?? 1) / 1048576 * 10) / 10;
    const tex = [...g.tex.values()].map((e) => ({ w: e.w, h: e.h, mip: e.mip, mb: mb(e) })).sort((a, b) => b.mb - a.mb);
    const rb = [...g.rb.values()].map((e) => ({ ...e, mb: mb(e) })).sort((a, b) => b.mb - a.mb);
    return { textures: tex.length, textureMb: Math.round(tex.reduce((a, e) => a + e.mb, 0)), renderbufferMb: Math.round(rb.reduce((a, e) => a + e.mb, 0)), top: tex.slice(0, 24), rb }; };
})()`;
const { child, stop, pages } = await launch(exe, devRoot, PORT, { fakeClaude: true });
const results = [];
let errors = [];
try {
  await sleep(45000);
  const list = await pages();
  const open = {};
  for (const t of list) open[/settings\.html/.test(t.url) ? "家" : /preview\.html/.test(t.url) ? "preview" : "体"] = await Page.open(t.webSocketDebuggerUrl);
  // 体のページのエラーと警告を集める（絵を送れない、などが出ていないかを見る）
  open["体"].ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.method === "Runtime.exceptionThrown") errors.push(String(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text).slice(0, 300));
    if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type)) errors.push(m.params.args.map((a) => a.value ?? a.description).join(" ").slice(0, 300));
  });
  await open["体"].send("Runtime.enable");
  const snap = () => processes(child.pid).map((p) => ({ pid: p.pid, kind: p.kind, mb: Math.round(p.privateMb) }));
  // どの renderer がどのページかは、ページの中で 150 MB を一時的に持たせて、増えたプロセスで見分ける
  const owner = {};
  for (const [name, page] of Object.entries(open)) {
    const before = snap();
    await page.eval(`(window.__hog = new Uint8Array(150 * 1024 * 1024).fill(1), 1)`);
    await sleep(1500);
    const after = snap();
    const grown = after.map((p) => ({ pid: p.pid, d: p.mb - (before.find((q) => q.pid === p.pid)?.mb ?? p.mb) })).sort((x, y) => y.d - x.d)[0];
    owner[grown.pid] = name;
    await page.eval(`(window.__hog = null, 1)`);
  }
  await sleep(8000);
  const inside = async (page) => {
    await page.send("HeapProfiler.collectGarbage");
    const heap = (await page.send("Runtime.getHeapUsage")).result;
    const dom = await page.eval(`(() => {
      const mb = (w, h) => Math.round(w * h * 4 / 1048576 * 10) / 10;
      const canvases = [...document.querySelectorAll("canvas")].map((c) => ({ id: c.id || c.className, w: c.width, h: c.height, mb: mb(c.width, c.height) }));
      const images = [...document.images].map((i) => mb(i.naturalWidth, i.naturalHeight));
      const res = performance.getEntriesByType("resource").map((r) => ({ name: r.name.split("/").pop().slice(0, 40), kb: Math.round((r.decodedBodySize || 0) / 1024) })).sort((a, b) => b.kb - a.kb).slice(0, 12);
      return { canvases, imageCount: images.length, imageMb: Math.round(images.reduce((a, b) => a + b, 0)), nodes: document.getElementsByTagName("*").length, vis: document.visibilityState, res };
    })()`);
    return { heapUsedMb: Math.round(heap.usedSize / 1048576), heapTotalMb: Math.round(heap.totalSize / 1048576), ...dom };
  };
  const take = async (name) => {
    await sleep(15000);
    const procs = snap().map((p) => ({ ...p, page: owner[p.pid] }));
    const pagesIn = {};
    for (const [n, page] of Object.entries(open)) pagesIn[n] = await inside(page);
    const total = procs.reduce((a, p) => a + p.mb, 0);
    results.push({ name, total, procs, pages: pagesIn });
    console.error(name, total, procs.map((p) => `${p.page ?? p.kind}=${p.mb}`).join(" "));
  };
  const house = open["家"];
  await house.invoke("set_nemu_place", { place: "room", screenX: null, screenY: null });
  await take("家にいる");
  await house.invoke("set_nemu_place", { place: "desktop", screenX: null, screenY: null });
  await take("デスクトップにいる");
  await sleep(120000);
  await take("デスクトップにいる（2 分後）");
  // 体のページを読み直して、GPU に送った絵（テクスチャ）と描画用のバッファの大きさを数える
  const body = open["体"];
  await body.send("Page.enable");
  await body.send("Page.addScriptToEvaluateOnNewDocument", { source: GL_HOOK });
  await body.send("Page.reload");
  await sleep(60000);
  const gl = await body.eval(`JSON.stringify(window.__gl ? window.__gl.report() : null)`);
  results.push({ name: "体のページが GPU に送ったもの", gl: JSON.parse(gl) });
  console.error("GL", gl.slice(0, 3000));
  await take("体のページを読み直したあと");
} finally {
  writeFileSync(out, JSON.stringify({ results, errors: typeof errors === "undefined" ? [] : [...new Set(errors)] }, null, 1));
  stop();
}
process.exit(0);
