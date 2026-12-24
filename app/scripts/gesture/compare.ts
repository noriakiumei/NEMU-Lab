// 待機のしぐさ（?act=scratch・yawn・cough・look）の、いまの動きと試作（台本＋IK＋毎回のずれ）を、横に並べて見比べるページ。線は、手の通り道。
// 録画：node scripts/links/film.mjs <出力先> --page "../gesture/compare.html?act=yawn&plays=6"。数値の検査：node scripts/gesture/check.mjs
// ブラウザで開くと（npx vite → /scripts/gesture/compare.html?play）、そのまま動く。
import * as THREE from "three";
import type { HumanoidBody } from "../../src/characters/humanoid";
import { NELKA_ARM_FIT } from "../../src/characters";
import { loadVrmCharacter } from "../../src/characters/vrm";
import type { Actor } from "../../src/actor";
import { previewActor } from "../../src/inspector/clips";
import type { IdleClock } from "../../src/idle";
import { SCRIPTS } from "../../src/characters/gesture/scripts";
import { HeadSurface } from "../../src/characters/gesture/surface";
import { BehaviorRecord } from "../../src/behavior-record";
import type { IdleAct } from "../../src/character";
import type { BoneName } from "../../src/characters/motion";

const query = new URLSearchParams(location.search);
/** 見比べる動き（?act=yawn など。既定は頭かき） */
let act = (query.get("act") ?? "scratch") as IdleAct;
const PLAYS = Number(query.get("plays") ?? 10);
/** 1 回ぶんの間隔（秒） */
const ROUND = { scratch: 5.2, yawn: 7.4, cough: 5.4, look: 6.8 }[act as string] ?? 7;

function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
Math.random = seeded(3);

interface Side {
  scene: THREE.Scene;
  actor: Actor;
  body: HumanoidBody;
  clock: IdleClock;
  bone(name: BoneName): THREE.Object3D;
}

async function side(scripted: boolean): Promise<Side> {
  const { body, vrm } = await loadVrmCharacter(`/models/${query.get("model") ?? "nemu"}.vrm`, seeded(7), query.get("model") === "nelka" ? NELKA_ARM_FIT : undefined);
  const scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, 1.2));
  const key = new THREE.DirectionalLight(0xffffff, 1.6);
  key.position.set(-2, 4, 3);
  scene.add(key);
  const actor = previewActor(scene, body, seeded(7));
  const clock = (actor as unknown as { idleClock: IdleClock }).idleClock;
  clock.scripted = scripted;
  // ほかの待機の動きは、自分から始めない
  (clock as unknown as { pick(): null }).pick = () => null;
  // 自分から歩き出さない
  actor.record = new BehaviorRecord([{ situation: "free", turn: [0, 4], distance: [0, null], links: [{ id: "hold", weight: 1, for: 9999 }] }]);
  actor.update(0);
  body.setFacing(0);
  return { scene, actor, body, clock, bone: (n) => vrm.humanoid.getNormalizedBoneNode(n)! };
}

const sides = [await side(false), await side(true)];
const renderer = new THREE.WebGLRenderer({ canvas: document.querySelector("canvas")!, alpha: true, antialias: true, stencil: true, preserveDrawingBuffer: true });
renderer.setSize(innerWidth, innerHeight);
renderer.autoClear = false;
const camera = new THREE.PerspectiveCamera(30, innerWidth / 2 / innerHeight, 0.01, 50);
const tip = new THREE.Vector3();
const trails = sides.map(() => [] as THREE.Line[]);
const paths = sides.map(() => [] as THREE.Vector3[]);

function frameCamera(s: Side) {
  const head = s.bone("head").getWorldPosition(new THREE.Vector3());
  camera.position.set(s.body.object.parent!.position.x - 0.9, head.y + 0.1, 2.5);
  camera.lookAt(s.body.object.parent!.position.x - 0.08, head.y - 0.12, 0);
}
function render() {
  renderer.setScissorTest(true);
  renderer.clear();
  sides.forEach((s, i) => {
    const w = innerWidth / 2;
    renderer.setViewport(i * w, 0, w, innerHeight);
    renderer.setScissor(i * w, 0, w, innerHeight);
    renderer.clear();
    camera.position.copy(cameras[i]!.position);
    camera.quaternion.copy(cameras[i]!.quaternion);
    renderer.render(s.scene, camera);
  });
}
for (let i = 0; i < 30; i++) for (const s of sides) s.actor.update(1 / 60);
renderer.setClearColor(0x000000, 0);
const cameras = sides.map((s) => {
  frameCamera(s);
  return { position: camera.position.clone(), quaternion: camera.quaternion.clone() };
});

function trail(i: number) {
  const s = sides[i]!;
  const points = paths[i]!;
  if (points.length < 2) return;
  const n = trails[i]!.length;
  const line = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(points),
    new THREE.LineBasicMaterial({ color: new THREE.Color().setHSL(n / PLAYS, 0.75, 0.42), depthTest: false, transparent: true, opacity: 0.8 }),
  );
  line.renderOrder = 999;
  s.scene.add(line);
  trails[i]!.push(line);
  points.length = 0;
}

/** 右手を使う側 */
const HAND_SIDE = SCRIPTS[act]?.other ? -1 : 1;
let t = 0;
let round = -1;
/** 1/60 秒を n コマ進めて描く。続きがあれば true */
function step(n: number): boolean {
  for (let k = 0; k < n; k++) {
    const next = Math.floor(t / ROUND);
    if (next !== round) {
      round = next;
      sides.forEach((_, i) => trail(i));
      if (round < PLAYS) for (const s of sides) s.clock.play(act, HAND_SIDE);
      document.querySelector("#count")!.textContent = `${Math.min(PLAYS, round + 1)} 回目 / ${PLAYS} 回`;
    }
    t += 1 / 60;
    sides.forEach((s, i) => {
      s.actor.update(1 / 60);
      if (s.clock.playing === act) paths[i]!.push(s.bone("rightMiddleDistal").getWorldPosition(new THREE.Vector3()));
    });
  }
  render();
  return t < PLAYS * ROUND + 1.5;
}

let shapeSeen: unknown = null;
/** 手の形を測る時刻（全体の長さに対する割合）。きょろきょろは、最初の側を見ているところ */
let HOLD = 0.5;
/** 台本の hand の書き方（[手の側, 上, 顔の前]）で見た、いまの手の向きと、指の骨の場所（度・表面からの cm） */
function handShape(s: Side, arm: "left" | "right", surface: HeadSurface) {
  const head = s.bone("head");
  const sign = arm === "left" ? 1 : -1;
  const at = (n: string) => HeadSurface.local(head, s.bone(`${arm}${n}` as BoneName).getWorldPosition(new THREE.Vector3()));
  const face = head.getWorldQuaternion(new THREE.Quaternion()).invert();
  const hand = s.bone(`${arm}Hand`).getWorldQuaternion(new THREE.Quaternion());
  const seen = (v: THREE.Vector3) => v.applyQuaternion(hand).applyQuaternion(face).toArray().map((x, i) => +(i ? x : x * sign).toFixed(2));
  const spot = (n: string) => {
    const p = at(n);
    const v = p.clone().sub(surface.center);
    const d = v.length();
    return [Math.round((Math.atan2(v.x, v.z) * sign * 180) / Math.PI), Math.round((Math.asin(v.y / d) * 180) / Math.PI), +(surface.outside(p) * 100).toFixed(1)];
  };
  return { fingers: seen(new THREE.Vector3(sign, 0, 0)), back: seen(new THREE.Vector3(0, 1, 0)), proximal: spot("MiddleProximal"), middle: spot("MiddleIntermediate"), tip: spot("MiddleDistal"), elbow: spot("LowerArm") };
}

/** 画面に描かずに、plays 回ずつ動かして測る */
function measure(plays: number, only?: number, which: IdleAct = act, mode: "stand" | "sit" | "cut" = "stand") {
  if (mode === "sit") for (const s of sides) {
    s.actor.sit(true);
    for (let i = 0; i < 300; i++) s.actor.update(1 / 60);
  }
  // 割り込み：しぐさの途中で、考え始める・ほかのしぐさ・はねる・ジャンプ
  const cuts = [
    (s: Side) => s.actor.setState("working"),
    (s: Side) => s.actor.playIdle("stretch"),
    (s: Side) => s.actor.hop(),
    (s: Side) => s.actor.jump(),
  ];
  const random = seeded(11);
  act = which;
  HOLD = which === "look" ? 0.27 : 0.5;
  return sides.filter((_, i) => only === undefined || i === only).map((s) => {
    const surface = s.body.surface()!;
    const seen = [];
    const worst = { sink: { hand: 1, forearm: 1 }, turn: 0, turnAt: "", jump: 0, jumpAt: 0 };
    const names: BoneName[] = ["head", "spine", "leftUpperArm", "leftLowerArm", "leftHand", "rightUpperArm", "rightLowerArm", "rightHand"];
    const grid = [60, 80, 100, 120].map((a) => [0, 20, 40].map((b) => Math.round(surface.distance((-a * Math.PI) / 180, (b * Math.PI) / 180) * 1000)));
    for (let p = 0; p < plays; p++) {
      const right = p % 2 === 0;
      const arm = right ? "right" : "left";
      s.clock.play(act, right === !SCRIPTS[act]?.other ? 1 : -1);
      const head = s.bone("head");
      const cutAt = mode === "cut" ? 20 + Math.floor(random() * 170) : -1;
      let after = 0;
      let before: THREE.Quaternion[] | null = null;
      let last: THREE.Vector3 | null = null;
      let touch: number[] | null = null;
      let high = 0;
      let frames = 0;
      let near = 1;
      const moves: number[] = [];
      while ((s.clock.playing === act || (cutAt > 0 && after++ < 45)) && frames < 600) {
        if (frames === cutAt) cuts[p % cuts.length]!(s);
        s.actor.update(1 / 60);
        frames++;
        const pose = names.map((n) => s.bone(n).quaternion.clone());
        if (before) pose.forEach((q, j) => {
          const a = q.angleTo(before![j]!);
          if (a > worst.turn) { worst.turn = a; worst.turnAt = `${names[j]} ${(frames / 60).toFixed(2)}秒 ${p}回目${cutAt > 0 ? ` 割り込み${p % 4}・${(cutAt / 60).toFixed(2)}秒` : ""}`; }
        });
        before = pose;
        head.updateWorldMatrix(true, false);
        const local = (o: THREE.Object3D) => HeadSurface.local(head, o.getWorldPosition(new THREE.Vector3()));
        for (const f of ["Index", "Middle", "Ring"] as const) {
          const out = surface.outside(local(s.bone(`${arm}${f}Distal`)));
          worst.sink.hand = Math.min(worst.sink.hand, out);
          near = Math.min(near, out);
        }
        const elbow = local(s.bone(`${arm}LowerArm`));
        const wrist = local(s.bone(`${arm}Hand`));
        for (const u of [0.4, 0.7, 1]) worst.sink.forearm = Math.min(worst.sink.forearm, surface.outside(elbow.clone().lerp(wrist, u)));
        s.bone(`${arm}MiddleDistal`).getWorldPosition(tip);
        if (last && tip.distanceTo(last) > worst.jump) { worst.jump = tip.distanceTo(last); worst.jumpAt = +(frames / 60).toFixed(2); }
        if (last) moves.push(+(tip.distanceTo(last) * 100).toFixed(1));
        last = tip.clone();
        if (tip.y > high) { high = tip.y; }
        // 触っている場所：動きの真ん中あたり
        const c = (s.clock as unknown as { current: { t: number; time: number } | null }).current;
        if (c && !touch && c.t > c.time * HOLD) {
          touch = local(s.bone(`${arm}MiddleDistal`)).toArray();
          shapeSeen = handShape(s, arm, surface);
        }
      }
      const shape = shapeSeen; shapeSeen = null;
      const v = new THREE.Vector3().fromArray(touch ?? [0, 0, 0]).sub(surface.center);
      seen.push({ shape, moves: p < 1 ? moves.join(" ") : undefined, arm, seconds: +(frames / 60).toFixed(2), near: +(near * 100).toFixed(1), side: Math.round((Math.abs(Math.atan2(v.x, v.z)) * 180) / Math.PI), up: Math.round((Math.asin(v.y / v.length()) * 180) / Math.PI), at: touch?.map((n) => +(n * 100).toFixed(1)) });
      if (cutAt > 0) s.actor.setState("idle");
      for (let k = 0; k < (cutAt > 0 ? 240 : 40); k++) s.actor.update(1 / 60);
    }
    return { which: s.clock.scripted ? "試作" : "いま", worst, head: { center: surface.center.y, grid }, seen };
  });
}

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

/** 手が頭に着いているところまで進めて描く（画像 1 枚で確かめる用） */
function pose(sec: number, play = 1, which: IdleAct = act) {
  act = which;
  for (const s of sides) s.clock.play(act, SCRIPTS[act]?.other ? -play : play);
  for (let i = 0; i < sec * 60; i++) for (const s of sides) s.actor.update(1 / 60);
  // 自分から座っていることがあるので、頭の高さに合わせ直す
  sides.forEach((s, i) => {
    frameCamera(s);
    cameras[i] = { position: camera.position.clone(), quaternion: camera.quaternion.clone() };
  });
  render();
}
render();
document.querySelectorAll("[data-name]").forEach((e) => { e.textContent = { scratch: "頭かき", yawn: "あくび", cough: "せき", look: "きょろきょろ" }[act as string] ?? act; });
/** 頭の形を測るのにかかる時間（ミリ秒）。最初のしぐさのときに 1 回だけ測る */
function cost() {
  const { body, bone } = sides[1]!;
  const start = performance.now();
  HeadSurface.measure(body.object, bone("head"), 0.3);
  return Math.round(performance.now() - start);
}
Object.assign(window, { cost, sit: () => { for (const s of sides) { s.actor.sit(true); for (let i = 0; i < 300; i++) s.actor.update(1 / 60); frameCamera(s); cameras[sides.indexOf(s)] = { position: camera.position.clone(), quaternion: camera.quaternion.clone() }; } }, film: { step, encode }, measure, pose, scripts: SCRIPTS });

if (new URLSearchParams(location.search).has("play")) {
  let last = performance.now();
  const tick = (now: number) => {
    const n = Math.min(4, Math.round((now - last) / (1000 / 60)));
    if (n > 0) {
      last = now;
      if (!step(n)) { t = 0; round = -1; for (const list of trails) for (const l of list.splice(0)) l.removeFromParent(); }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
