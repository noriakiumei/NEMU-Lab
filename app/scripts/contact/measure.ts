// 手と手・前腕と前腕・手と体の重なりを、モデルの頂点で測る。使い方は measure.mjs。
// 骨の太さの目安（src/characters/contact.ts）ではなく、見えているメッシュで測るので、直したあとの答え合わせに使える。
import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import { NELKA_ARM_FIT } from "../../src/characters";
import { loadVrmCharacter } from "../../src/characters/vrm";
import { builtInDances } from "../../src/dance/built-in";
import { allDances, parseDance, type Dance } from "../../src/dance/dance";
import { clips, previewActor } from "../../src/inspector/clips";

const SIDES = ["left", "right"] as const;
type Side = (typeof SIDES)[number];
const TORSO = ["hips", "spine", "chest", "upperChest"] as const;
/** 体の形を区切る升目（メートル） */
const CELL = 0.01;
/** 片手で見る頂点の数の目安。細かいモデルは、間を飛ばして見る */
const SEEN = 180;

/** 手と手・手と体・手と服・前腕と前腕 */
const KEYS = ["hands", "body", "coat", "arms"] as const;

export interface Result {
  id: string;
  label: string;
  /** 測ったコマの数と、重なりが目につくコマの数（LIMIT をこえる） */
  frames: number;
  bad: Record<(typeof KEYS)[number], number>;
  /** いちばん深い重なり（ミリ）と、その時刻（秒） */
  hands: number;
  handsAt: number;
  body: number;
  bodyAt: number;
  /** 羽織った服（コート）の外側の面から、どれだけ中か。服と体のすき間に袖が少し入るのは、見えないので許す */
  coat: number;
  coatAt: number;
  arms: number;
  armsAt: number;
  /** 手首と指先の、1 コマの速さの変わり方のいちばん大きいところ（ミリ/コマ²）。直したことでカクついていないかを見る */
  jerk: number;
}
const LIMIT = { hands: 8, body: 15, coat: 35, arms: 10 };

export function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 骨と頂点の場所を、いまの姿勢にそろえる。updateWorldMatrix では、SkinnedMesh の頂点の場所の基準が古いまま残る */
function sceneNow(vrm: VRM) {
  vrm.scene.updateWorldMatrix(true, false);
  vrm.scene.updateMatrixWorld(true);
}

/** 頂点と三角を、いちばん強くついている VRM の骨の名前ごとに分ける */
function parts(vrm: VRM) {
  const names = new Map<THREE.Object3D, string>();
  for (const name of Object.keys(vrm.humanoid.humanBones)) {
    const bone = vrm.humanoid.getRawBoneNode(name as never);
    if (bone) names.set(bone, name);
  }
  const owner = (bone: THREE.Object3D | null) => {
    while (bone && !names.has(bone)) bone = bone.parent;
    return bone ? names.get(bone)! : "";
  };
  const meshes: { mesh: THREE.SkinnedMesh; of: string[]; index: ArrayLike<number> }[] = [];
  vrm.scene.traverse((node) => {
    const mesh = node as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh || !mesh.geometry.index) return;
    // 服のゆれもの・小物・顔の板は数えない。M_Body・M_Pajama・M_Skin だけ
    const name = [mesh.material].flat()[0]?.name ?? "";
    if (!/^M_(Body|Pajama|Skin)$/.test(name) || /Gear|Tail|Ears|Hood/.test(mesh.name)) return;
    const si = mesh.geometry.getAttribute("skinIndex");
    const sw = mesh.geometry.getAttribute("skinWeight");
    const of: string[] = [];
    for (let i = 0; i < si.count; i++) {
      let best = 0;
      for (let k = 1; k < 4; k++) if (sw.getComponent(i, k) > sw.getComponent(i, best)) best = k;
      of.push(owner(mesh.skeleton.bones[si.getComponent(i, best)] ?? null));
    }
    // 輪郭線の材質のために、同じ三角が 2 回入っているものがある。1 回分だけ
    const all = mesh.geometry.index.array;
    const group = mesh.geometry.groups[0];
    const index = group ? all.slice(group.start, group.start + Math.min(group.count, all.length)) : all;
    meshes.push({ mesh, of, index });
  });
  return meshes;
}

/** 手のメッシュ（手首から先）。頂点と三角 */
function handMesh(meshes: ReturnType<typeof parts>, side: Side) {
  return pick(meshes, new RegExp(`^${side}(Hand|Thumb|Index|Middle|Ring|Little)`), /Skin/);
}
/** 骨の名前が mine に合う頂点と、そのあいだの三角 */
function pick(meshes: ReturnType<typeof parts>, mine: RegExp, material: RegExp) {
  const verts: { mesh: THREE.SkinnedMesh; i: number }[] = [];
  const tris: number[] = [];
  for (const { mesh, of, index } of meshes) {
    if (!material.test([mesh.material].flat()[0]!.name)) continue;
    const id = new Map<number, number>();
    const at = (i: number) => {
      let n = id.get(i);
      if (n === undefined) {
        n = verts.length;
        id.set(i, n);
        verts.push({ mesh, i });
      }
      return n;
    };
    for (let t = 0; t + 2 < index.length; t += 3) {
      const [a, b, c] = [index[t]!, index[t + 1]!, index[t + 2]!];
      if (mine.test(of[a]!) && mine.test(of[b]!) && mine.test(of[c]!)) tris.push(at(a), at(b), at(c));
    }
  }
  return { verts, tris, points: new Float32Array(verts.length * 3), skip: 3 * Math.max(1, Math.round(verts.length / SEEN)) };
}
type Hand = ReturnType<typeof handMesh>;

const v = new THREE.Vector3();
function posed(hand: Hand, box: THREE.Box3) {
  box.makeEmpty();
  hand.verts.forEach(({ mesh, i }, n) => {
    mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld).toArray(hand.points, n * 3);
    box.expandByPoint(v);
  });
}

/** 点が閉じた面の中にあるか（巻き数）と、面までの近さ。中になければ 0、中なら面までの長さ（メートル） */
function depthIn(hand: Hand, x: number, y: number, z: number): number {
  const p = hand.points;
  let turn = 0;
  let near = Infinity;
  for (let t = 0; t < hand.tris.length; t += 3) {
    const [i, j, k] = [hand.tris[t]! * 3, hand.tris[t + 1]! * 3, hand.tris[t + 2]! * 3];
    const ax = p[i]! - x, ay = p[i + 1]! - y, az = p[i + 2]! - z;
    const bx = p[j]! - x, by = p[j + 1]! - y, bz = p[j + 2]! - z;
    const cx = p[k]! - x, cy = p[k + 1]! - y, cz = p[k + 2]! - z;
    const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz), lc = Math.hypot(cx, cy, cz);
    const det = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    turn += 2 * Math.atan2(det, la * lb * lc + (ax * bx + ay * by + az * bz) * lc + (bx * cx + by * cy + bz * cz) * la + (cx * ax + cy * ay + cz * az) * lb);
    // 面までの近さは、頂点と重心までの近さで代える（三角が小さいので足りる）
    near = Math.min(near, la, lb, lc, Math.hypot(ax + bx + cx, ay + by + cy, az + bz + cz) / 3);
  }
  return Math.abs(turn) > 2 * Math.PI ? near : 0;
}

/**
 * T ポーズの体（腰〜胸。服も含む）を、升目に区切って中かどうかを決める。前後に見て、いちばん手前と奥の面のあいだで、
 * 横に見ても両端の面のあいだにある升目を中とする（服が二重の面でも、はさまれた所は中になる）。中の升目には、外までの長さを入れる
 */
function torsoGrid(vrm: VRM, meshes: ReturnType<typeof parts>, low: number, top: number) {
  const half = 0.36;
  // 体は、舞台のどこかに置かれている。腰を真ん中にする
  const { x: ox, z: oz } = new THREE.Vector3().setFromMatrixPosition(vrm.humanoid.getRawBoneNode("hips")!.matrixWorld);
  const nx = Math.round((2 * half) / CELL), nz = nx, ny = Math.round((top - low) / CELL);
  const front = new Float32Array(nx * ny).fill(-99), back = new Float32Array(nx * ny).fill(99);
  const left = new Float32Array(nz * ny).fill(-99), right = new Float32Array(nz * ny).fill(99);
  const [a, b, c, q] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  for (const { mesh, of, index } of meshes) {
    for (let t = 0; t + 2 < index.length; t += 3) {
      const ids = [index[t]!, index[t + 1]!, index[t + 2]!];
      if (!ids.every((i) => (TORSO as readonly string[]).includes(of[i]!))) continue;
      [a, b, c].forEach((p, n) => mesh.getVertexPosition(ids[n]!, p).applyMatrix4(mesh.matrixWorld));
      const steps = Math.min(40, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / (CELL * 0.5)));
      for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps - i; j++) {
        q.copy(a).multiplyScalar(1 - (i + j) / steps).addScaledVector(b, i / steps).addScaledVector(c, j / steps);
        const y = Math.floor((q.y - low) / CELL), x = Math.floor((q.x - ox + half) / CELL), z = Math.floor((q.z - oz + half) / CELL);
        if (y < 0 || y >= ny || x < 0 || x >= nx || z < 0 || z >= nz) continue;
        front[y * nx + x] = Math.max(front[y * nx + x]!, q.z);
        back[y * nx + x] = Math.min(back[y * nx + x]!, q.z);
        left[y * nz + z] = Math.max(left[y * nz + z]!, q.x);
        right[y * nz + z] = Math.min(right[y * nz + z]!, q.x);
      }
    }
  }
  const at = (x: number, y: number, z: number) => (y * nz + z) * nx + x;
  const depth = new Float32Array(nx * ny * nz);
  for (let y = 0; y < ny; y++) for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
    const [px, pz] = [ox + (x + 0.5) * CELL - half, oz + (z + 0.5) * CELL - half];
    if (pz < front[y * nx + x]! && pz > back[y * nx + x]! && px < left[y * nz + z]! && px > right[y * nz + z]!) depth[at(x, y, z)] = 9;
  }
  // 外までの長さ：となりの升目から順に広げる（同じ高さの中だけ。上下へは抜けない）
  for (let y = 0; y < ny; y++) for (let pass = 0; pass < 2; pass++) {
    const f = pass === 0;
    for (let i = 0; i < nz; i++) for (let j = 0; j < nx; j++) {
      const [x, z] = f ? [j, i] : [nx - 1 - j, nz - 1 - i];
      let d = depth[at(x, y, z)]!;
      if (d === 0) continue;
      const s = f ? -1 : 1;
      const look = (dx: number, dz: number, w: number) => {
        const [xx, zz] = [x + dx, z + dz];
        d = Math.min(d, (xx < 0 || zz < 0 || xx >= nx || zz >= nz ? 0 : depth[at(xx, y, zz)]!) + w * CELL);
      };
      look(s, 0, 1); look(0, s, 1); look(s, s, 1.41); look(-s, s, 1.41);
      depth[at(x, y, z)] = d;
    }
  }
  const bones = TORSO.flatMap((name) => {
    const bone = vrm.humanoid.getRawBoneNode(name);
    return bone ? [{ bone, rest: bone.matrixWorld.clone(), y: v.setFromMatrixPosition(bone.matrixWorld).y, back: new THREE.Matrix4() }] : [];
  });
  const p = new THREE.Vector3();
  return {
    prepare() {
      for (const b of bones) b.back.copy(b.bone.matrixWorld).invert().premultiply(b.rest);
    },
    /** 世界の点が、体の中にどれだけ入っているか（メートル）。その高さを受け持つ骨の、T ポーズの場所に戻して調べる */
    depth(x: number, y: number, z: number) {
      for (let i = bones.length - 1; i >= 0; i--) {
        p.set(x, y, z).applyMatrix4(bones[i]!.back);
        if (i > 0 && p.y < bones[i]!.y) continue;
        const [gx, gy, gz] = [Math.floor((p.x - ox + half) / CELL), Math.floor((p.y - low) / CELL), Math.floor((p.z - oz + half) / CELL)];
        return gx < 0 || gy < 0 || gz < 0 || gx >= nx || gy >= ny || gz >= nz ? 0 : Math.max(0, depth[at(gx, gy, gz)]! - CELL / 2);
      }
      return 0;
    },
  };
}

/** 2 本の線分のいちばん近い長さ */
function segments(p1: THREE.Vector3, q1: THREE.Vector3, p2: THREE.Vector3, q2: THREE.Vector3): number {
  const d1 = q1.clone().sub(p1), d2 = q2.clone().sub(p2), r = p1.clone().sub(p2);
  const a = d1.dot(d1), e = d2.dot(d2), f = d2.dot(r), c = d1.dot(r), b = d1.dot(d2);
  const den = a * e - b * b;
  let s = den > 1e-12 ? THREE.MathUtils.clamp((b * f - c * e) / den, 0, 1) : 0;
  let t = (b * s + f) / e;
  if (t < 0 || t > 1) {
    t = THREE.MathUtils.clamp(t, 0, 1);
    s = THREE.MathUtils.clamp((b * t - c) / a, 0, 1);
  }
  return p1.clone().addScaledVector(d1, s).distanceTo(p2.clone().addScaledVector(d2, t));
}

export interface Play {
  id: string;
  label: string;
  seconds: number;
  start(actor: ReturnType<typeof previewActor>): void;
}
export function plays(extra: readonly unknown[] = []): Play[] {
  const dances = allDances([], builtInDances).concat(extra.map(parseDance).filter((d): d is Dance => d !== null));
  return [
    ...clips.map((c) => ({ id: c.id, label: c.label, seconds: c.seconds + 1.5, start: (a: never) => c.start(a) })),
    ...dances.map((d) => ({ id: "dance:" + d.id, label: "踊り「" + d.name + "」", seconds: ((d.beats + 4) * 60) / d.bpm, start: (a: ReturnType<typeof previewActor>) => a.sampleDance(d) })),
  ] as Play[];
}

export async function stage(model: string, play: Play) {
  const random = Math.random;
  Math.random = seeded(3);
  const { body, vrm } = await loadVrmCharacter(`/models/${model}.vrm`, seeded(7), model === "nelka" ? NELKA_ARM_FIT : undefined);
  const scene = new THREE.Scene();
  const actor = previewActor(scene, body, seeded(7));
  return { body, vrm, scene, actor, begin() { actor.update(0); for (let i = 0; i < 60; i++) actor.update(1 / 60); play.start(actor); }, end() { Math.random = random; } };
}

/** 動きを 1 つ通して測る。raw なら、手を離すしくみ（contact.ts）を切って、動きが決めた形のまま測る。every は、何コマ（1/60 秒）おきに重なりを見るか */
export async function measure(model: string, play: Play, raw = false, every = 4): Promise<Result> {
  const { body, vrm, actor, begin, end } = await stage(model, play);
  sceneNow(vrm);
  const meshes = parts(vrm);
  const hands = { left: handMesh(meshes, "left"), right: handMesh(meshes, "right") };
  const bone = (name: string) => vrm.humanoid.getRawBoneNode(name as never)!;
  const y = (name: string) => v.setFromMatrixPosition(bone(name).matrixWorld).y;
  // 肩の高さから、脚のつけ根の少し下まで。すそは布なので見ない
  const torso = torsoGrid(vrm, meshes, y("leftUpperLeg") - 0.02, y("neck"));
  // 服と体のすき間は、メッシュの巻き数では外になる。体は巻き数で、羽織った服は升目で見る
  const shell = pick(meshes, /^(hips|spine|chest|upperChest)$/, /./);
  const shellBox = new THREE.Box3();
  const boxes = { left: new THREE.Box3(), right: new THREE.Box3() };
  const out: Result = { id: play.id, label: play.label, frames: 0, bad: { hands: 0, body: 0, coat: 0, arms: 0 }, hands: 0, handsAt: 0, body: 0, bodyAt: 0, coat: 0, coatAt: 0, arms: 0, armsAt: 0, jerk: 0 };
  /** 前腕の太さの目安：腕の骨から皮膚まで。袖は布なので数えない */
  const flesh = 0.02;
  const pos = (name: string) => new THREE.Vector3().setFromMatrixPosition(bone(name).matrixWorld);
  body.contact.enabled = !raw;
  begin();
  const trail: THREE.Vector3[][] = [];
  for (let n = 0; n < play.seconds * 60; n++) {
    actor.update(1 / 60);
    sceneNow(vrm);
    trail.push(SIDES.flatMap((s) => [pos(`${s}Hand`), pos(`${s}MiddleDistal`)]));
    if (trail.length > 2) {
      const [a, b, c] = trail.slice(-3) as [THREE.Vector3[], THREE.Vector3[], THREE.Vector3[]];
      a.forEach((p, i) => { out.jerk = Math.max(out.jerk, 1000 * v.copy(p).addScaledVector(b[i]!, -2).add(c[i]!).length()); });
      trail.shift();
    }
    if (n % every) continue;
    out.frames++;
    for (const s of SIDES) posed(hands[s], boxes[s]);
    const now = { hands: 0, body: 0, coat: 0, arms: 0 };
    if (boxes.left.intersectsBox(boxes.right)) for (const [s, o] of [["left", "right"], ["right", "left"]] as const) {
      const p = hands[s].points;
      for (let i = 0; i < p.length; i += hands[s].skip) {
        if (boxes[o].containsPoint(v.set(p[i]!, p[i + 1]!, p[i + 2]!))) now.hands = Math.max(now.hands, depthIn(hands[o], v.x, v.y, v.z));
      }
    }
    torso.prepare();
    let fresh = false;
    const inBody = (x: number, y: number, z: number) => {
      const coat = torso.depth(x, y, z);
      now.coat = Math.max(now.coat, coat);
      if (coat <= now.body) return;
      if (!fresh) posed(shell, shellBox);
      fresh = true;
      now.body = Math.max(now.body, depthIn(shell, x, y, z));
    };
    for (const s of SIDES) {
      const p = hands[s].points;
      for (let i = 0; i < p.length; i += hands[s].skip * 4) inBody(p[i]!, p[i + 1]!, p[i + 2]!);
    }
    // 前腕は、ひじ寄りを除いた骨の上の点で見る（袖は布なので数えない）
    for (const s of SIDES) for (const k of [0.4, 0.6, 0.8]) {
      const p = pos(`${s}LowerArm`).lerp(pos(`${s}Hand`), k);
      inBody(p.x, p.y, p.z);
    }
    now.arms = Math.max(0, 2 * flesh - segments(pos("leftLowerArm"), pos("leftHand"), pos("rightLowerArm"), pos("rightHand")));
    for (const key of KEYS) {
      const mm = now[key] * 1000;
      if (mm > LIMIT[key]) out.bad[key]++;
      if (mm > out[key]) {
        out[key] = Math.round(mm * 10) / 10;
        out[`${key}At`] = Math.round((n / 60) * 100) / 100;
      }
    }
  }
  end();
  out.jerk = Math.round(out.jerk * 10) / 10;
  return out;
}

Object.assign(window, {
  list: (extra?: unknown[]) => plays(extra).map(({ id, label, seconds }) => ({ id, label, seconds })),
  measure: (model: string, id: string, extra?: unknown[], raw?: boolean) => measure(model, plays(extra).find((p) => p.id === id)!, raw),
  ready: true,
});
