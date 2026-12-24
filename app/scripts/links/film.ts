// つなぎの録画用のページ。film.mjs が 1 コマずつ進めて撮る（本物の画面やウィンドウは使わない）。
// ?scene=tour（ひととおり）・press（押す）・notice（新しいウィンドウに気づく）。&link={...} で、つなぎ方の数を変える。&label= は画面に出す説明
import { Actor } from "../../src/actor";
import { BehaviorRecord } from "../../src/behavior-record";
import { loadVrmCharacter } from "../../src/characters/vrm";
import { setDesk, type DeskWindow } from "../../src/desk";
import { Stage } from "../../src/stage";

const FLOOR = 680;
const $ = (id: string) => document.getElementById(id)!;
let seed = 11;
const random = () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
Math.random = random;

const stage = new Stage(document.querySelector("canvas")!, true);
stage.setFloor(FLOOR);
const { body } = await loadVrmCharacter("/models/nemu.vrm", random);
const actor = new Actor(stage, body, random);
const base = new BehaviorRecord();
const only = (situation: "command" | "purpose" | "free", ...links: { id: string; weight: number; [k: string]: unknown }[]) =>
  new BehaviorRecord([
    ...base.rows.filter((r) => r.situation !== situation && r.situation !== "free"),
    ...(situation === "free" ? [] : [{ situation: "free" as const, turn: [0, 4] as const, distance: [0, null] as const, links: [{ id: "hold", weight: 1, for: 999 }] }]),
    { situation, turn: [0, 4] as const, distance: [0, null] as const, links },
  ]);
const hold = () => (actor.record = only("free", { id: "hold", weight: 1, for: 999 }));
/** 目的なしのルールに、次にすることを今すぐ選ばせる */
const choose = (link: { id: string; [k: string]: unknown }) => {
  actor.record = only("free", { weight: 1, for: 999, ...link });
  (actor.links as unknown as { next: number }).next = 0.05;
};
const win = (id: string, title: string, x: number, y: number, w: number, h: number) => {
  const el = document.createElement("div");
  el.className = "win";
  el.id = id;
  el.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
  el.innerHTML = `<b>${title}</b>` + [80, 60, 70, 40].map((p) => `<i style="width:${p}%"></i>`).join("");
  document.body.append(el);
  return { id: Number(id.slice(1)), left: x, top: y, right: x + w, bottom: y + h, title, topmost: false, taskbar: false } satisfies DeskWindow;
};
const button = (x: number, y: number, text: string) => {
  const el = document.createElement("div");
  el.className = "btn";
  el.style.cssText = `left:${x - 55}px;top:${y - 20}px`;
  el.textContent = text;
  document.body.append(el);
  return el;
};
const press = (x: number, y: number, el: HTMLElement) => {
  seed = 5; // どの候補でも、同じ側へ回るように
  actor.pressForAction(x, y, () => {
    el.classList.add("on");
    actor.release();
  }, () => {});
};
const label = (text: string) => ($("label").textContent = text);
const clear = () => document.querySelectorAll(".win, .btn").forEach((e) => e.remove());

const params = new URLSearchParams(location.search);
const scene = params.get("scene") ?? "tour";
const given = JSON.parse(params.get("link") ?? "{}") as { id: string };
const start = (x: number, facing: number) => {
  hold();
  actor.x = x;
  (actor as unknown as { atHome: boolean }).atHome = false;
  body.setFacing?.(facing);
  label(params.get("label") ?? "");
};
const openWindow = (x: number) => {
  const w = win("w2", "新しいページ", x, 130, 420, 300);
  setDesk([w]);
  actor.noticeWindow(w);
};

const a = { el: null as HTMLElement | null };
const b = { el: null as HTMLElement | null };
/** 時刻（秒）と、そのときすること */
const tour: [number, () => void][] = [
  [0, () => {
    start(900, 0.5);
    label("① 指示あり：歩きながら手を伸ばして押す。押したら、その向きのまま次へ");
    a.el = button(330, 455, "ボタン A");
    b.el = button(1000, 455, "ボタン B");
  }],
  [1, () => press(330, 455, a.el!)],
  [5.2, () => press(1000, 455, b.el!)],
  [10.5, () => { clear(); label("② 指示なし・目的あり：新しいウィンドウに気づく（目 → 頭 → 体 → 歩く）"); }],
  [11.5, () => {
    actor.record = only("purpose", { ...(base.rows.find((r) => r.situation === "purpose" && r.turn[0] > 1 && r.distance[1] === 2.5)?.links.find((l) => l.id === "look-turn-walk") ?? { id: "look-turn-walk" }), weight: 1 });
    openWindow(240);
  }],
  [18.5, () => { label("③ 人間を意識する：話すときは、モニター側（こちら）を見る"); hold(); }],
  [19, () => { actor.talking = true; $("say").textContent = "これ、読んでたの？"; }],
  [23, () => { actor.talking = false; $("say").textContent = ""; label("④ 目的なし：向きを保って、しばらくしてから、ゆっくり変える"); }],
  [26, () => choose({ id: "slow-turn", by: 1.3, rate: 1.2, front: 0 })],
  [31, () => { label("④ 目的なし：少し歩く"); choose({ id: "stroll", far: 1.6, lead: 0.35 }); }],
  [38, () => { clear(); label("（まん中へ歩く）"); actor.walkTo(640); }],
];
const press3: [number, () => void][] = [
  [0, () => {
    start(900, 0.5);
    actor.record = only("command", { ...given, weight: 1 });
    a.el = button(330, 455, "ボタン A");
    b.el = button(1000, 455, "ボタン B");
  }],
  [0.8, () => press(330, 455, a.el!)],
  [4.6, () => press(1000, 455, b.el!)],
];
const notice: [number, () => void][] = [
  [0, () => start(900, 1.2)],
  [0.8, () => {
    actor.record = only("purpose", { ...given, weight: 1 });
    openWindow(240);
  }],
];
const script = scene === "press" ? press3 : scene === "notice" ? notice : tour;
const TOTAL = scene === "press" ? 9 : scene === "notice" ? 7 : 42;
let t = 0;
let at = 0;
/** frames コマ（1/60 秒ずつ）進めて描く。終わったら false */
function step(frames: number): boolean {
  for (let i = 0; i < frames; i++) {
    while (at < script.length && script[at][0] <= t) script[at++][1]();
    actor.update(1 / 60);
    t += 1 / 60;
  }
  stage.follow(actor.x, actor.topY, actor.bottomY);
  stage.render();
  $("say").style.left = `${actor.x}px`;
  $("say").style.top = `${actor.headY - 16}px`;
  $("clock").textContent = `${t.toFixed(1)} 秒`;
  return t < TOTAL;
}

/** 撮った画像（JPEG の data URL）を、動画（webm）にする */
async function encode(next: () => Promise<string | null>, fps: number): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = innerWidth;
  canvas.height = innerHeight;
  const g = canvas.getContext("2d")!;
  const rec = new MediaRecorder(canvas.captureStream(fps), { mimeType: "video/webm", videoBitsPerSecond: 5_000_000 });
  const parts: Blob[] = [];
  rec.ondataavailable = (e) => parts.push(e.data);
  rec.start();
  for (let i = 0, start = performance.now(); ; i++) {
    const url = await next();
    if (!url) break;
    const img = new Image();
    img.src = url;
    await img.decode();
    g.drawImage(img, 0, 0);
    await new Promise((r) => setTimeout(r, Math.max(0, start + ((i + 1) * 1000) / fps - performance.now())));
  }
  await new Promise((r) => { rec.onstop = r; rec.stop(); });
  const reader = new FileReader();
  return new Promise((r) => {
    reader.onload = () => r(reader.result as string);
    reader.readAsDataURL(new Blob(parts));
  });
}

Object.assign(window, { film: { step, encode, total: TOTAL } });
