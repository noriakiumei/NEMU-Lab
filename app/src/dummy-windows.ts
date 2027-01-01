import type { Ledge } from "./actor/sit";
import type { DeskWindow } from "./desk";

// ブラウザだけで開いたとき（npm run dev）の、ダミーのウィンドウ。NEMU. が上のふちに腰かけられるか確かめるのに使う。
// Tauri のアプリでは、本物のウィンドウの上のふちをバックエンドが知らせる（src-tauri/src/ledges.rs）。
// いちばん後ろのものは床まで下りている。
// タイトルバーをドラッグすると動かせる（腰かけた NEMU. がついてくるか見る）。× で閉じる（NEMU. が落ちるか見る）。

interface Dummy {
  id: number;
  el: HTMLDivElement;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 出すダミーのウィンドウ（画面の幅・高さに対する割合：左・上・幅・高さ）。左のものほど前にある */
const LAYOUT: [number, number, number, number][] = [
  [0.08, 0.5, 0.3, 0.3],
  [0.45, 0.28, 0.32, 0.42],
  // 床まで下りている、いちばん後ろのウィンドウ（後ろに隠れる動きを確かめる）
  [0.6, 0.38, 0.34, 0.62],
];

let dummies: Dummy[] = [];

/** ダミーのウィンドウの上のふち（ほかのダミーに隠れていない部分も） */
export function dummyLedges(): Ledge[] {
  return dummies.map((d, i) => {
    const left = d.x;
    const right = d.x + d.w;
    // 前にある（並びで先の）ダミーに隠れている部分を除く
    let open: [number, number][] = [[left, right]];
    for (const front of dummies.slice(0, i)) {
      if (front.y > d.y || front.y + front.h < d.y) continue;
      open = open.flatMap(([a, b]) => {
        const out: [number, number][] = [];
        if (front.x > a) out.push([a, Math.min(b, front.x)]);
        if (front.x + front.w < b) out.push([Math.max(a, front.x + front.w), b]);
        return out.filter(([p, q]) => q - p > 1);
      });
    }
    return { id: d.id, left, right, y: d.y, bottom: d.y + d.h, open };
  });
}

/** ダミーのウィンドウの中の地面（地面認識モード）：タイトルバーの下の端にあるツールバーの上の端。前のダミーに隠れた部分は除く */
export function dummyGrounds(): Ledge[] {
  const TOOLBAR = 30; // .dummy-title の高さくらい
  return dummies.flatMap((d, i) => {
    const y = d.y + TOOLBAR;
    let open: [number, number][] = [[d.x, d.x + d.w]];
    for (const front of dummies.slice(0, i)) {
      if (front.y > y || front.y + front.h <= y) continue;
      open = open.flatMap(([a, b]) => {
        const out: [number, number][] = [];
        if (front.x > a) out.push([a, Math.min(b, front.x)]);
        if (front.x + front.w < b) out.push([Math.max(a, front.x + front.w), b]);
        return out.filter(([p, q]) => q - p > 40);
      });
    }
    if (open.length === 0) return [];
    return [{ id: d.id * 65536 + 1, left: d.x, right: d.x + d.w, y, bottom: d.y + d.h, open, kind: "toolbar", name: "ダミーのツールバー", window: d.id }];
  });
}

/** ダミーのウィンドウの画面の地図（前にあるものから順に） */
export function dummyDesk(): DeskWindow[] {
  return dummies.map((d) => ({
    id: d.id,
    left: d.x,
    top: d.y,
    right: d.x + d.w,
    bottom: d.y + d.h,
    title: `ダミーのウィンドウ ${d.id}`,
    topmost: false,
    taskbar: false,
  }));
}

/** ダミーのウィンドウを出す・しまう。出したら true */
export function toggleDummyWindows(): boolean {
  if (dummies.length > 0) {
    for (const d of dummies) d.el.remove();
    dummies = [];
    return false;
  }
  const W = window.innerWidth;
  const H = window.innerHeight;
  dummies = LAYOUT.map(([fx, fy, fw, fh], i) => {
    const el = document.createElement("div");
    el.className = "dummy-window";
    el.style.zIndex = String(LAYOUT.length - i);
    el.innerHTML = `<div class="dummy-title"><span>ダミーのウィンドウ ${i + 1}</span><button type="button" aria-label="閉じる">×</button></div>`;
    document.body.prepend(el);
    const d: Dummy = { id: i + 1, el, x: Math.round(W * fx), y: Math.round(H * fy), w: Math.round(W * fw), h: Math.round(H * fh) };
    place(d);
    const bar = el.querySelector<HTMLDivElement>(".dummy-title")!;
    bar.addEventListener("pointerdown", (e) => {
      if ((e.target as HTMLElement).closest("button")) return;
      bar.setPointerCapture(e.pointerId);
      const from = { x: e.clientX - d.x, y: e.clientY - d.y };
      const move = (m: PointerEvent) => {
        d.x = m.clientX - from.x;
        d.y = m.clientY - from.y;
        place(d);
      };
      bar.addEventListener("pointermove", move);
      bar.addEventListener("pointerup", () => bar.removeEventListener("pointermove", move), { once: true });
    });
    el.querySelector("button")!.addEventListener("click", () => {
      el.remove();
      dummies = dummies.filter((x) => x !== d);
    });
    return d;
  });
  return true;
}

/** ダミーのウィンドウを (x, y) に動かす（確かめるスクリプトから、人がドラッグする代わりに） */
export function moveDummyWindow(id: number, x: number, y: number) {
  const d = dummies.find((d) => d.id === id);
  if (!d) return;
  d.x = x;
  d.y = y;
  place(d);
}

function place(d: Dummy) {
  d.el.style.transform = `translate(${d.x}px, ${d.y}px)`;
  d.el.style.width = `${d.w}px`;
  d.el.style.height = `${d.h}px`;
}
