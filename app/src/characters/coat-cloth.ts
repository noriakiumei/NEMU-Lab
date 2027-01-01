import type { VRM } from "@pixiv/three-vrm";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { BAKED_DANCES } from "../cloth-choice";
import * as THREE from "three";
import { DancePlayer, DanceWrinkles, readTrack } from "./coat-dance";

// 試し：えりの下からすそと両袖までを、骨の列ではなく 1 枚ずつの面の布として計算する。
// 点・つなぎ・当たり判定は、すべて数の並び（Float32Array）で持ち、毎コマ新しいものを作らない。

const COLS = 15, ROWS = 9;           // 身ごろ：前の開きから反対側の開きまで × わきの下からすそまで
const RING = 8, STATIONS = 7;        // 袖：腕のまわり × ひじの上から袖口まで
const SLEEVE_X = [0.13, 0.165, 0.2, 0.24, 0.28, 0.315, 0.345];
const PANEL = COLS * ROWS, SLEEVE = RING * STATIONS;
const N = PANEL + 2 * SLEEVE;
export const COAT_POINTS = N;

/** 調整する値。測る道具から globalThis.P で変えられる */
const K = {
  SUB: 3, DAMP: 60, THICK: 0.006, ARM: 0.024, UPPER: 0.03, HAND: 0.022,
  HZ_TOP: 9, HZ_HEM: 5, SHZ_TOP: 9, SHZ_END: 7, STRETCH: 1.05, SQUASH: 0.35, SHEAR: 1.12, BOUNCE: 0.1,
  THIGH_FRONT: 0, THIGH_BACK: 0, SPEED: 9, ARMPUSH: 1, GRAV: 9.8, BEND: 0.6, PASS: 2, DRAPE: 0.92, ROW1: 0.02, SREACH: 0.012, SIDE: 0.03, MIX: 0.5, OWN: 1, SR0: 0.012, SR1: 0.25, SRP: 1, W0: 0.14, W1: 0.25, TUBE: 1, MITER: 1, EASE: 0.05, MORE: 0, LIM: 1.12, CHAIN: 1.1, SIDES: 5, SHELL: 1, FALL: 0.5, PBEND: 0.6, PSQUASH: 0.7, OVER: 0, SSHELL: 1, SB: 1, RING: 2, EDGE_ALL: 0, FADE: 0.7, TRI: 0, CULL: 0.05, EDGE: 3, FINAL: 0, PUSH_ARM: 0, PUSH: 1, PUSH_IT: 4, PUSH_MAX: 0.3, PUSH_GAP: 0.012, FREE: 1, AIR: 3, FRIC: 0.6, SBQ: 3, FLEX: 1, SLIDE: 0.6, PUSH_EASE: 0.1, PUSH_HEAD: 1, HEAD_R: 0.085, HEAD_Y: 0.07, HEAD_Z: 0.01,
};
type Knobs = typeof K;
const smooth = THREE.MathUtils.smoothstep, lerp = THREE.MathUtils.lerp;

interface Limb { bone: THREE.Object3D; to?: THREE.Object3D; a: THREE.Vector3; b: THREE.Vector3; r: number }
export interface CoatGround { colliderMatrix: THREE.Matrix4; shape: { calculateCollision(m: THREE.Matrix4, at: THREE.Vector3, r: number, n: THREE.Vector3): number } }

export class CoatCloth {
  readonly k: Knobs = { ...K, ...((globalThis as { P?: Partial<Knobs> }).P ?? {}) };
  readonly x = new Float32Array(N * 3);
  /** 実際に見せている点 */
  readonly shown = new Float32Array(N * 3);
  readonly index: number[] = [];
  readonly mesh: THREE.Mesh;
  /** つなぎの、もとの長さとの比の最大（測るため） */
  readonly edges: { i: number; j: number; rest: number }[] = [];
  private readonly old = new Float32Array(N * 3);
  private readonly rest = new Float32Array(N * 3);
  private readonly goal = new Float32Array(N * 3);
  private readonly goal0 = new Float32Array(N * 3);
  private readonly out = new Float32Array(N * 3);
  private readonly outRest = new Float32Array(N * 3);
  private readonly hz = new Float32Array(N);
  private readonly reach = new Float32Array(N);
  private readonly free = new Uint8Array(N);
  private readonly slack = new Float32Array(N);
  private readonly bones: THREE.Object3D[];
  private readonly toBone: THREE.Matrix4[];
  private readonly mats: Float32Array;
  private readonly wi = new Uint8Array(N * 4);
  private readonly ww = new Float32Array(N * 4);
  private readonly ei: Uint16Array; private readonly ej: Uint16Array;
  private readonly lo: Float32Array; private readonly hi: Float32Array; private readonly er: Float32Array;
  private readonly kind: Uint8Array;
  /** 当てる点：頂点か、4 つの頂点のまん中 */
  private readonly si: Int16Array;
  private readonly limbs: Limb[] = []; private head!: Limb;
  private readonly cap: Float32Array; private capWas = new Float32Array(0); private rub = [0, 0, 0, 0];
  /** 部分ごとの、当てる相手：[点の始まり, 終わり, 外から押すもの, 自由なもの, 内から押すもの] */
  private readonly parts: { from: number; to: number; outer: number[]; free: number[]; inner: number[] }[] = [];
  /** 布の厚み：当てる点ごとに、もの（limbs）それぞれへ足す距離 */
  private pad = new Float32Array(0);
  private readonly shell: THREE.Vector3[] = [];
  private readonly tparts: { tris: Uint16Array; caps: number[] }[] = []; private tpair = new Int32Array(1024); private tn = 0;
  private hot = new Int32Array(0); private readonly hotP = new Int32Array(N).fill(-1);
  private readonly eparts: { edges: Uint16Array; caps: number[] }[] = [];
  /** モデルに入っている布の骨（なければ空で、無地の面を見せる） */
  private own: THREE.Object3D[] = [];
  private readonly frame = new Float32Array(N * 9);
  private readonly near = new Uint16Array(N * 4);
  private parents: { bone: THREE.Object3D; inv: THREE.Matrix4; mine: number[] }[] = [];
  private started = false;
  private readonly arm = [new THREE.Matrix4(), new THREE.Matrix4()]; private readonly turn = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()]; private readonly center = new THREE.Vector3(); private readonly bendDir = new THREE.Vector3(); private readonly axis = [new THREE.Vector3(), new THREE.Vector3()];
  private last = 1 / 240; private frame_dt = 1 / 60; private capOk = false;
  private readonly m = new THREE.Matrix4(); private readonly v = new THREE.Vector3(); private readonly n = new THREE.Vector3();
  private readonly normals: THREE.BufferAttribute; private readonly positions: THREE.BufferAttribute;

  /** shoulders は、身ごろの肩にかぶさる所を肩の骨に付けるか（関節の動きの試作を使うとき。shoulder-rhythm.ts） */
  constructor(private readonly vrm: VRM, private readonly ground: CoatGround[], shoulders = false) {
    const scene = vrm.scene, raw = (n: string) => vrm.humanoid.getRawBoneNode(n as never)!;
    scene.updateWorldMatrix(true, true);
    const inv = scene.matrixWorld.clone().invert();
    this.own = Array.from({ length: N }, (_, i) => scene.getObjectByName(`J_cloth_${String(i).padStart(3, "0")}`)!);
    const real = !!this.own[0];
    if (!real) this.own = [];
    const { coat, others } = this.readMesh(inv, real);
    if (real) this.shapeFromBones(inv); else this.shape(coat);

    // ---- 体の骨に付ける
    const names = ["hips", "spine", "chest", "upperChest", "leftUpperLeg", "rightUpperLeg", "leftUpperArm", "leftLowerArm", "rightUpperArm", "rightLowerArm", "leftShoulder", "rightShoulder"];
    this.bones = names.map(raw);
    this.toBone = this.bones.map((b) => b.matrixWorld.clone().invert().multiply(scene.matrixWorld));
    this.mats = new Float32Array(names.length * 12);
    const set = (i: number, list: [number, number][]) => list.filter(([, w]) => w > 1e-4).slice(0, 4).forEach(([b, w], k) => { this.wi[i * 4 + k] = b; this.ww[i * 4 + k] = w; });
    const k = this.k;
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const i = r * COLS + c, X = this.rest[i * 3]!, y = this.rest[i * 3 + 1]!, u = Math.abs(c / (COLS - 1) - 0.5) * 2, d = r / (ROWS - 1);
      const t = [smooth(y, 0.62, 0.7), smooth(y, 0.69, 0.76), smooth(y, 0.75, 0.83)];
      const leg = smooth(-y, -0.62, -0.42) * lerp(k.THIGH_BACK, k.THIGH_FRONT, smooth(u, 0.2, 0.7));
      const left = smooth(X, -0.06, 0.06), cap = shoulders ? smooth(Math.abs(X), 0.02, 0.075) * smooth(y, 0.8, 0.87) : 0;
      set(i, ([[0, (1 - t[0]!) * (1 - leg)], [4, (1 - t[0]!) * leg * left], [5, (1 - t[0]!) * leg * (1 - left)], [1, t[0]! * (1 - t[1]!)], [2, t[0]! * t[1]! * (1 - t[2]!)], [3, t[0]! * t[1]! * t[2]! * (1 - cap)], [X > 0 ? 10 : 11, t[0]! * t[1]! * t[2]! * cap]] as [number, number][]).sort((p, q) => q[1] - p[1]));
      const side = smooth(Math.abs(X), 0.07, 0.115) * (1 - smooth(d, 0.2, 0.5));
      this.free[i] = r > 0 || side > 0.3 ? 1 : 0;
      this.slack[i] = smooth(d, 0.3, 0.6);
      this.hz[i] = lerp(k.HZ_TOP, k.HZ_HEM, smooth(d, 0.1, 0.8));
      this.reach[i] = (r === 0 ? 0 : k.ROW1 + 0.45 * Math.max(0, d - 0.1) ** 1.4) + k.SIDE * side;
    }
    for (let s = 0; s < 2; s++) for (let q = 0; q < STATIONS; q++) for (let a = 0; a < RING; a++) {
      const i = PANEL + s * SLEEVE + q * RING + a, w = smooth(SLEEVE_X[q]!, k.W0, k.W1), d = q / (STATIONS - 1);
      set(i, [[6 + 2 * s, 1 - w], [7 + 2 * s, w]]);
      this.free[i] = q > 0 ? 1 : 0;
      this.hz[i] = lerp(k.SHZ_TOP, k.SHZ_END, d);
      this.reach[i] = q === 0 ? 0 : k.FREE ? 9 : k.SR0 + k.SR1 * d ** k.SRP;
    }
    for (let i = 0; i < N; i++) { let sum = 0; for (let q = 0; q < 4; q++) sum += this.ww[i * 4 + q]!; for (let q = 0; q < 4; q++) this.ww[i * 4 + q]! /= sum; }

    // ---- つなぎ
    const P = (i: number) => new THREE.Vector3().fromArray(this.rest, i * 3);
    const lo: number[] = [], hi: number[] = [], kinds: number[] = [];
    const tie = (i: number, j: number, a: number, b: number, measure = 0) => { kinds.push(measure); const rest = P(i).distanceTo(P(j)); if (measure) this.edges.push({ i, j, rest }); links.push([i, j, rest]); lo.push(rest * a); hi.push(rest * b); };
    const links: [number, number, number][] = [], quads: number[][] = [[], [], []];
    const grid = (at: (r: number, c: number) => number, rows: number, cols: number, closed: boolean, part: number) => {
      const C = (c: number) => (closed ? c % cols : c);
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        if (r > 0) tie(at(r - 1, c), at(r, c), 0.93, k.STRETCH, 1);
        if (r > 1) tie(at(r - 2, c), at(r, c), closed ? k.BEND : k.PBEND, 9);
        if (closed || c + 1 < cols) {
          tie(at(r, c), at(r, C(c + 1)), closed ? k.SQUASH : k.PSQUASH, k.STRETCH, 2);
          if (r > 0) {
            const q = [at(r - 1, c), at(r - 1, C(c + 1)), at(r, C(c + 1)), at(r, c)] as const;
            tie(q[0], q[2], 0.6, k.SHEAR); tie(q[1], q[3], 0.6, k.SHEAR);
            quads[part]!.push(...q); this.index.push(q[0], q[3], q[1], q[1], q[3], q[2]);
          }
        }
        if (closed || c + 2 < cols) if (r > 0) tie(at(r, c), at(r, C(c + 2)), closed ? k.BEND : k.PBEND, 9);
      }
    };
    grid((r, c) => r * COLS + c, ROWS, COLS, false, 0);
    for (let s = 0; s < 2; s++) grid((r, c) => PANEL + s * SLEEVE + r * RING + c, STATIONS, RING, true, 1 + s);
    this.ei = Uint16Array.from(links, (l) => l[0]); this.ej = Uint16Array.from(links, (l) => l[1]); this.er = Float32Array.from(links, (l) => l[2]);
    this.kind = Uint8Array.from(kinds); this.lo = Float32Array.from(lo); this.hi = Float32Array.from(hi);

    // ---- 当たり判定：体のメッシュから太さを測る
    const local = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv);
    const torso = (bone: string, y: number, half = 0.035) => {
      const near = others.filter((p) => Math.abs(p.y - y) < half && Math.abs(p.x) < 0.13);
      const pick = (l: number[], f: number) => l.sort((a, b) => a - b)[Math.floor(l.length * f)] ?? 0;
      const wide = pick(near.map((p) => Math.abs(p.x)), 0.93), zs = near.map((p) => p.z), back = pick(zs, 0.05), front = pick([...zs], 0.95);
      const r = (front - back) / 2, z = (front + back) / 2, a = Math.max(0.001, wide - r);
      return { bone: raw(bone), a: new THREE.Vector3(-a, y, z), b: new THREE.Vector3(a, y, z), r };
    };
    const limb = (from: string, to: string, r?: number) => {
      const a = local(raw(from)), b = local(raw(to)), d = b.clone().sub(a);
      let R = r;
      if (R === undefined) {
        const f: number[] = [];
        for (const p of others) { const e = p.clone().sub(a), t = e.dot(d) / d.lengthSq(); if (t < 0.2 || t > 0.85) continue; const q = e.addScaledVector(d, -t).length(); if (q < 0.075) f.push(q); }
        f.sort((p, q) => p - q); R = f[Math.floor(f.length * 0.85)] ?? 0.045;
      }
      return { bone: raw(from), a, b, r: R };
    };
    const body = [torso("hips", 0.6), torso("spine", 0.68), torso("chest", 0.755)];
    const legs = ["left", "right"].flatMap((s) => [limb(`${s}UpperLeg`, `${s}LowerLeg`), limb(`${s}LowerLeg`, `${s}Foot`)]);
    const arms = ["left", "right"].map((s) => [limb(`${s}UpperArm`, `${s}LowerArm`, k.UPPER), limb(`${s}LowerArm`, `${s}Hand`, k.ARM), limb(`${s}Hand`, `${s}MiddleDistal`, k.HAND)]);
    this.limbs.push(...body, ...legs, ...arms.flat());
    // 頭：腕を押し出す相手にだけ使う丸（布には当てない）。頭の骨から少し上の、顔と髪のまん中
    { const c = local(raw("head")).add(new THREE.Vector3(0, k.HEAD_Y, k.HEAD_Z)); this.head = { bone: raw("head"), a: c, b: c.clone(), r: k.HEAD_R }; }
    const B = [0, 1, 2], L = [3, 4, 5, 6], A = [[7, 8, 9], [10, 11, 12]];
    const samples: number[] = [];
    const add = (from: number, to: number, q: number[], outer: number[], free: number[], inner: number[]) => {
      const start = samples.length / 4;
      for (let i = from; i < to; i++) if (this.free[i]) samples.push(i, -1, -1, -1);
      samples.push(...q);
      this.parts.push({ from: start, to: samples.length / 4, outer, free, inner });
    };
    add(0, PANEL, quads[0]!, [8, 9, 11, 12], [], [...B, ...L]);
    // 袖は、段ごとに近くのものだけに当てる：ひじまでは上腕、ひじから先は前腕と、体・脚
    for (let s = 0; s < 2; s++) for (let q = 1; q < STATIONS; q++) {
      const at = PANEL + s * SLEEVE + q * RING, [upper, fore, hand] = A[s] as [number, number, number];
      add(at, at + RING, quads[1 + s]!.slice((q - 1) * RING * 4, q * RING * 4), [], q < 3 && !k.FREE ? L : [...(k.SB && q >= k.SBQ ? B : []), ...L, ...A[1 - s]!.slice(1)], k.FREE ? [upper, fore, hand] : q < 2 ? [upper] : q < 5 ? [fore] : [fore, hand]);
    }
    // 袖と体：肩に近い段はもとから体の当たりに重なっているので、SBQ 段より先の辺だけ当てる
    if (k.SB) for (let s = 0; s < 2; s++) { const lo = PANEL + s * SLEEVE; this.eparts.push({ edges: Uint16Array.from(links.flatMap((l, e) => (kinds[e] && l[0] >= lo + k.SBQ * 8 && l[0] < lo + SLEEVE && l[1] >= lo + k.SBQ * 8 && l[1] < lo + SLEEVE ? [l[0], l[1]] : []))), caps: B }); }
    this.si = Int16Array.from(samples); this.hot = new Int32Array(samples.length / 4);
    // 辺（点と点のあいだ）を当てる相手：身ごろは体と脚、袖は自分の腕・脚・反対の腕
    const edgesOf = (lo: number, hi: number) => links.flatMap((l, e) => (kinds[e] && l[0] >= lo && l[0] < hi ? [l[0], l[1]] : []));
    this.eparts.push({ edges: Uint16Array.from(edgesOf(0, PANEL)), caps: [...B, ...L] });
    for (let s = 0; s < 2; s++) this.eparts.push({ edges: Uint16Array.from(edgesOf(PANEL + s * SLEEVE, PANEL + (s + 1) * SLEEVE)), caps: [...L, ...A[1 - s]!.slice(1)] }); // 自分の腕は入れない：辺が腕の芯をまたぐと、腕を袖の外へ押し出す向きになるため
    // 三角形を当てる相手（辺と同じ分け方）
    { const ix = this.index, pick = (ok: (i: number) => boolean) => { const o: number[] = []; for (let t = 0; t < ix.length; t += 3) if (ok(ix[t]!) && ok(ix[t + 1]!) && ok(ix[t + 2]!)) o.push(ix[t]!, ix[t + 1]!, ix[t + 2]!); return Uint16Array.from(o); };
      this.tparts.push({ tris: pick((i) => i < PANEL), caps: [...B, ...L] });
      for (let s = 0; s < 2; s++) { const lo = PANEL + s * SLEEVE; this.tparts.push({ tris: pick((i) => i >= lo && i < lo + SLEEVE), caps: [...L, ...A[1 - s]!.slice(1)] }); if (k.SB) this.tparts.push({ tris: pick((i) => i >= lo + k.SBQ * 8 && i < lo + SLEEVE), caps: B }); } }
    // 辺を、三角形の辺ぜんぶ（ななめも）に取りかえる：ななめの線を体が抜けないように
    if (k.EDGE_ALL) { this.eparts.length = 0; for (const { tris, caps } of this.tparts) { const seen = new Set<number>(), o: number[] = []; for (let t = 0; t < tris.length; t += 3) for (let e = 0; e < 3; e++) { const a = tris[t + e]!, b = tris[t + (e + 1) % 3]!, key = Math.min(a, b) * 1000 + Math.max(a, b); if (!seen.has(key)) { seen.add(key); o.push(a, b); } } this.eparts.push({ edges: Uint16Array.from(o), caps }); } }
    // もとの姿勢で布に当たる分は、触れるだけの太さにする
    const line = new THREE.Line3(), at = new THREE.Vector3(), near = new THREE.Vector3();
    for (const part of this.parts) for (const l of part.inner) {
      const { a, b } = this.limbs[l]!; line.set(a, b);
      let min = Infinity;
      for (let s = part.from; s < part.to; s++) {
        const id = [0, 1, 2, 3].map((q) => this.si[s * 4 + q]!).filter((i) => i >= 0);
        at.set(0, 0, 0); id.forEach((i) => at.add(P(i))); at.divideScalar(id.length);
        min = Math.min(min, line.closestPointToPoint(at, true, near).distanceTo(at));
      }
      const l0 = this.limbs[l]!; (l0 as Limb & { was: number }).was = l0.r;
      l0.r = Math.max(l0.r * 0.6, Math.min(l0.r, min - k.THICK));
    }
    this.thicken();
    for (const l of [...this.limbs, this.head]) { const back = l.bone.matrixWorld.clone().invert().multiply(scene.matrixWorld); l.a.applyMatrix4(back); l.b.applyMatrix4(back); }
    this.cap = new Float32Array(this.limbs.length * 8); this.capWas = new Float32Array(this.limbs.length * 6);

    // ---- 見せる面
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", (this.positions = new THREE.BufferAttribute(new Float32Array(N * 3), 3).setUsage(THREE.DynamicDrawUsage)));
    g.setAttribute("normal", (this.normals = new THREE.BufferAttribute(new Float32Array(N * 3), 3).setUsage(THREE.DynamicDrawUsage)));
    g.setIndex(this.index);
    this.mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: 0x8d80b8, side: THREE.DoubleSide }));
    this.mesh.name = "CoatCloth"; this.mesh.frustumCulled = false; this.mesh.matrixAutoUpdate = false;
    if (!real) scene.add(this.mesh);
    else {
      // 布の骨の向きは、となりの点から決める
      for (let i = 0; i < N; i++) {
        const sl = i >= PANEL, b = sl ? PANEL + Math.floor((i - PANEL) / SLEEVE) * SLEEVE : 0, w = sl ? RING : COLS, h = sl ? STATIONS : ROWS, r = Math.floor((i - b) / w), c = (i - b) % w;
        const C = (q: number) => (sl ? (q + w) % w : Math.min(w - 1, Math.max(0, q))), R = (q: number) => Math.min(h - 1, Math.max(0, q));
        this.near.set([b + r * w + C(c - 1), b + r * w + C(c + 1), b + R(r - 1) * w + c, b + R(r + 1) * w + c], i * 4);
      }
      const f = new Float32Array(9), rest3 = new THREE.Matrix4(), e = rest3.elements, by = new Map<THREE.Object3D, number[]>();
      this.own.forEach((bone, i) => {
        // もとの姿勢の向き（転置）に、骨のもとの向きを掛けておく
        this.axes(this.rest, i, f); rest3.multiplyMatrices(inv, bone.matrixWorld);
        for (let c = 0; c < 3; c++) for (let q = 0; q < 3; q++) this.frame[i * 9 + c * 3 + q] = f[q * 3]! * e[c * 4]! + f[q * 3 + 1]! * e[c * 4 + 1]! + f[q * 3 + 2]! * e[c * 4 + 2]!;
        bone.matrixAutoUpdate = false; by.set(bone.parent!, [...(by.get(bone.parent!) ?? []), i]);
      });
      for (let q = 0; q < 2; q++) {
        const bone = scene.getObjectByName(`J_strap_tip_${q}`); if (!bone) continue;
        const at = local(bone); let hem = 0, best = Infinity;
        for (let c = 0; c < COLS; c++) { const i = PANEL - COLS + c, d = (this.rest[i * 3]! - at.x) ** 2 + (this.rest[i * 3 + 2]! - at.z) ** 2; if (d < best) { best = d; hem = i; } }
        rest3.multiplyMatrices(inv, bone.matrixWorld); bone.matrixAutoUpdate = false;
        this.tips.push({ bone, hem, offset: at.sub(P(hem)), rest: this.turnAt(this.rest, hem, new THREE.Quaternion()).invert(), base: new THREE.Quaternion().setFromRotationMatrix(rest3) });
      }
      const shells: THREE.Mesh[] = []; for (const name of ["NEMU_Coat", "NEMU_CoatGear"]) scene.traverse((o) => { if (!(o as THREE.SkinnedMesh).isSkinnedMesh) return; for (let q: THREE.Object3D | null = o; q; q = q.parent) if (/^NEMU_(CoatGear|Coat)$/.test(q.name)) { if (q.name === name) shells.push(o as THREE.Mesh); return; } });
      if (shells.length === 2) this.wrinkles = new DanceWrinkles(shells);
      for (const s of ["left", "right"]) this.joints.push(raw(`${s}LowerArm`), raw(`${s}Hand`)); for (const s of ["left", "right"]) this.joints.push(raw(`${s}LowerLeg`), raw(`${s}Foot`));
      this.parents = [...by].map(([bone, mine]) => ({ bone, inv: new THREE.Matrix4(), mine }));
    }
  }

  /** 本物のコートには厚みがある。点ごとに、裏と表がどれだけはみ出すかを測り、当てる太さに足す（もとの姿勢で当たる分は足さない） */
  private thicken() {
    const n = this.si.length / 4, L = this.limbs.length, { si, rest, outRest, k } = this, at = new Float32Array(n * 3), ins: number[][] = Array.from({ length: n }, () => []);
    this.pad = new Float32Array(n * L);
    for (let s = 0; s < n; s++) { let c = 0; for (let q = 0; q < 4; q++) { const i = si[s * 4 + q]!; if (i < 0) continue; c++; for (let a = 0; a < 3; a++) at[s * 3 + a]! += rest[i * 3 + a]!; } for (let a = 0; a < 3; a++) at[s * 3 + a]! /= c; }
    for (const p of this.shell) {
      let best = 0.05 ** 2, own = -1;
      for (let s = 0; s < n; s++) { const x = at[s * 3]! - p.x, y = at[s * 3 + 1]! - p.y, z = at[s * 3 + 2]! - p.z, d = x * x + y * y + z * z; if (d < best) { best = d; own = s; } }
      if (own < 0) continue; const o = si[own * 4]! * 3; ins[own]!.push((at[own * 3]! - p.x) * outRest[o]! + (at[own * 3 + 1]! - p.y) * outRest[o + 1]! + (at[own * 3 + 2]! - p.z) * outRest[o + 2]!);
    }
    const line = new THREE.Line3(), v = new THREE.Vector3(), near = new THREE.Vector3();
    for (const part of this.parts) for (let s = part.from; s < part.to; s++) {
      const d = ins[s]!.sort((a, b) => a - b); if (!d.length) continue;
      const inside = Math.max(0, d[Math.floor(d.length * 0.95)]!), outside = Math.max(0, -d[Math.floor(d.length * 0.05)]!);
      v.fromArray(at, s * 3);
      for (const l of part.inner) { const { a, b, r } = this.limbs[l]!; this.pad[s * L + l] = Math.max(0, Math.min((si[s * 4]! < PANEL ? k.SHELL : k.SSHELL) * inside, line.set(a, b).closestPointToPoint(v, true, near).distanceTo(v) - r - k.THICK)); }
      for (const l of [...part.outer, ...part.free]) this.pad[s * L + l] = k.SHELL * outside + (l < 3 ? k.OVER : 0); // 袖は、体の上に着ている身ごろの外を通る
    }
  }

  /** M_Body から、いちばん大きいひとつながり（コート）の三角形と、それ以外の点を読む。コートは見えなくする */
  private readMesh(inv: THREE.Matrix4, real: boolean) {
    const coat: THREE.Vector3[] = [], others: THREE.Vector3[] = [];
    this.vrm.scene.traverse((o) => {
      const mesh = o as THREE.SkinnedMesh, name = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material as THREE.Material | undefined)?.name;
      if (!mesh.isSkinnedMesh || (name !== "M_Body" && name !== "M_Skin")) return;
      for (let q: THREE.Object3D | null = mesh; q; q = q.parent) if (/^NEMU_CoatGear/.test(q.name)) return; else if (/^NEMU_Coat/.test(q.name)) { const pos = mesh.geometry.getAttribute("position"); mesh.skeleton.update(); for (let i = 0; i < pos.count; i++) this.shell.push(mesh.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(mesh.matrixWorld).applyMatrix4(inv)); return; }
      mesh.skeleton.update();
      const pos = mesh.geometry.getAttribute("position"), ix = mesh.geometry.index!, root = Array.from({ length: pos.count }, (_, i) => i), at: THREE.Vector3[] = [];
      const find = (i: number) => { while (root[i] !== i) i = root[i] = root[root[i]!]!; return i; };
      const seen = new Map<string, number>(), used = new Set<number>(ix.array as Iterable<number>);
      for (let i = 0; i < pos.count; i++) { at.push(used.has(i) ? mesh.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(mesh.matrixWorld).applyMatrix4(inv) : new THREE.Vector3()); if (!used.has(i)) continue; const key = [pos.getX(i), pos.getY(i), pos.getZ(i)].map((v) => v.toFixed(5)).join(); const j = seen.get(key); if (j === undefined) seen.set(key, i); else root[find(i)] = find(j); }
      for (let i = 0; i < ix.count; i += 3) { const a = find(ix.getX(i)); root[find(ix.getX(i + 1))] = a; root[find(ix.getX(i + 2))] = a; }
      const size = new Map<number, number>(); for (const i of used) size.set(find(i), (size.get(find(i)) ?? 0) + 1);
      const big = !real && name === "M_Body" ? [...size].sort((a, b) => b[1] - a[1])[0]![0] : -1;
      const I = mesh.geometry.getAttribute("skinIndex"), W = mesh.geometry.getAttribute("skinWeight");
      const dress = (i: number) => { let w = 0; for (let k = 0; k < 4; k++) if (/^J_(coat|sleeve)/.test(mesh.skeleton.bones[I.getComponent(i, k)]!.name)) w += W.getComponent(i, k); return w > 0.3; };
      for (const i of used) if (find(i) !== big && !dress(i)) others.push(at[i]!);
      if (real) return;
      const keep: number[] = [];
      for (let i = 0; i < ix.count; i += 3) {
        const t = [ix.getX(i), ix.getX(i + 1), ix.getX(i + 2)], own = find(t[0]!) === big;
        if (own) t.forEach((j) => coat.push(at[j]!));
        // えりと肩（体に固定する部分）は、いまのモデルのものを残して見せる
        const yoke = t.every((j) => at[j]!.y > 0.795 && Math.abs(at[j]!.x) < 0.14);
        if (own ? yoke : !t.every(dress)) keep.push(...t);
      }
      mesh.geometry.setIndex(keep);
      for (const g of mesh.geometry.groups) { g.start = 0; g.count = keep.length; }
    });
    return { coat, others };
  }

  /** いまのコートの形から、点のもとの場所を取る */
  private shape(coat: THREE.Vector3[]) {
    const ray = new THREE.Ray(), hit = new THREE.Vector3();
    const cast = (from: THREE.Vector3, dir: THREE.Vector3, max: number) => {
      ray.set(from, dir); let best = -1;
      for (let i = 0; i < coat.length; i += 3) if (ray.intersectTriangle(coat[i]!, coat[i + 1]!, coat[i + 2]!, false, hit)) { const d = hit.distanceTo(from); if (d < max && d > best) best = d; }
      return best;
    };
    const Z = 0.01, rad = THREE.MathUtils.degToRad;
    const at = (y: number, deg: number) => cast(new THREE.Vector3(0, y, Z), new THREE.Vector3(Math.sin(rad(deg)), 0, Math.cos(rad(deg))), 0.27);
    // 前の開き：高さごとに、最初に当たる角度
    const open = (y: number) => { for (let a = 5; a < 120; a += 3) if (at(y, a) > 0 && at(y, -a) > 0) return a + 2; return NaN; };
    const top = 0.802, opens = Array.from({ length: ROWS }, (_, r) => open(lerp(top, 0.36, r / (ROWS - 1))));
    const good = opens.filter((a) => !Number.isNaN(a)), mean = good.reduce((s, a) => s + a, 0) / good.length;
    for (let c = 0; c < COLS; c++) {
      const ang = (r: number) => { const o = Number.isNaN(opens[r]!) ? mean : (opens[r]! + mean) / 2; return lerp(o, 360 - o, c / (COLS - 1)); };
      let hem = 0.36; for (let y = 0.36; y > 0.22; y -= 0.006) if (at(y, ang(ROWS - 1)) > 0) hem = y;
      const ds = Array.from({ length: ROWS }, (_, r) => at(lerp(top, hem, r / (ROWS - 1)), ang(r)));
      for (let r = 0; r < ROWS; r++) {
        let d = ds[r]!;
        if (d < 0) { const up = ds.slice(0, r).reverse().find((q) => q > 0), down = ds.slice(r).find((q) => q > 0); d = up && down ? (up + down) / 2 : (up ?? down ?? 0.14); }
        const a = rad(ang(r)); this.rest.set([Math.sin(a) * d, lerp(top, hem, r / (ROWS - 1)), Z + Math.cos(a) * d], (r * COLS + c) * 3);
        this.outRest.set([Math.sin(a), 0, Math.cos(a)], (r * COLS + c) * 3);
      }
    }
    for (let s = 0; s < 2; s++) for (let a = 0; a < RING; a++) {
      const t = (a / RING) * 2 * Math.PI, dir = new THREE.Vector3(0, Math.cos(t), Math.sin(t)); let prev = 0.045;
      SLEEVE_X.forEach((X, q) => {
        const from = new THREE.Vector3(s ? -X : X, 0.872, 0.024); let d = cast(from, dir, 0.13); if (d < 0.03) d = prev; prev = d; if (q > 0 && q < 5) d = Math.max(d, this.k.EASE);
        const i = PANEL + s * SLEEVE + q * RING + a; this.rest.set(from.addScaledVector(dir, d).toArray(), i * 3); this.outRest.set(dir.toArray(), i * 3);
      });
    }
  }

  /** いま踊っている踊り（id・何拍め・度合い） */
  dancing: { id: string; at: number; k: number } | null = null;

  reset() { this.started = false; this.play = null; this.playK = 0; this.wrinkles?.set(null, 0); }

  // ---- 踊りの布：前もって計算した動きを当てはめる
  /** 計算した布の読みこみ。使わない設定（BAKED_DANCES）か、なければ null（いつもの布のまま） */
  /** アプリに入っている踊りの布。なければ、ドキュメントの踊りのフォルダに置いたもの（src-tauri/src/dances.rs の dance_cloth） */
  load: (id: string) => Promise<ArrayBuffer | null> = async (id) => {
    if (!BAKED_DANCES) return null;
    const r = await fetch(`${import.meta.env.BASE_URL}dance-cloth/${encodeURIComponent(id)}.cloth.bin`).catch(() => null);
    if (r?.ok && !/html/.test(r.headers.get("content-type") ?? "")) return r.arrayBuffer();
    if (!isTauri()) return null;
    const kept = await invoke<ArrayBuffer>("dance_cloth", { id });
    return kept.byteLength > 0 ? kept : null;
  };
  private readonly players = new Map<string, DancePlayer | null>();
  private wrinkles: DanceWrinkles | null = null;
  private play: { id: string; player: DancePlayer; at: number; pace: number } | null = null;
  /** 0：いつもの布、1：計算した布だけ（物理の計算は休む） */
  playK = 0; private playing = false; private lastK = 0;
  /** 計算したときの体からの、ずれ（測るため） */
  apart = 0;
  private readonly live = new Float32Array(N * 3); private readonly was = new Float32Array(N * 3); private wasOk = false;
  private readonly joints: THREE.Object3D[] = []; private readonly at8 = new Float32Array(24);
  /** 前もって読んでおく */
  async prepare(id: string) {
    if (this.players.has(id)) return; this.players.set(id, null);
    try { const b = await this.load(id); if (b) { const t = readTrack(b); if (t.points === N && this.wrinkles) { await this.wrinkles.ready(t); this.players.set(id, new DancePlayer(t)); } } } catch { /* 読めなければ、いつもの布で踊る */ }
  }
  /** 今のコマで、計算した布をどれだけ見せるか。1 なら物理の計算はいらない */
  private stepPlay(dt: number, sit: number) {
    const d = this.dancing; if (d) void this.prepare(d.id);
    if (!this.play && d) { const player = this.players.get(d.id); if (player && this.wrinkles) this.play = { id: d.id, player, at: d.at, pace: 0 }; }
    const p = this.play; if (!p) return;
    const same = d?.id === p.id, k = same ? d!.k : 0, falling = k < this.lastK; this.lastK = k;
    if (same) { let step = d!.at - p.at; const B = p.player.track.beats; step -= Math.round(step / B) * B; if (step >= 0 && step < 1) p.pace = step / dt; p.at = d!.at; } else p.at += p.pace * dt; // 踊りが終わっても、消えるまでは同じ速さで進める
    // 腰から見た、ひじ・手首・ひざ・足首
    const inv = this.m.fromArray([this.mats[0]!, this.mats[1]!, this.mats[2]!, 0, this.mats[3]!, this.mats[4]!, this.mats[5]!, 0, this.mats[6]!, this.mats[7]!, this.mats[8]!, 0, this.mats[9]!, this.mats[10]!, this.mats[11]!, 1]).invert();
    this.joints.forEach((b, i) => this.v.setFromMatrixPosition(b.matrixWorld).applyMatrix4(inv).toArray(this.at8, i * 3));
    this.apart = p.player.apart(p.at, this.at8);
    this.playing = same && sit < 0.01 && k > (falling ? 0.96 : 0.9) && this.apart < (this.playing ? 0.07 : 0.05);
    if (this.playing && this.playK === 0) this.wrinkles!.use(p.player.track);
    this.playK = Math.min(1, Math.max(0, this.playK + (this.playing ? dt : -dt) / this.k.FADE));
    if (!this.playing && this.playK === 0) { this.play = null; this.wasOk = false; this.wrinkles!.set(null, 0); }
  }
  /** いつもの布の点を取っておき、計算した布の点と混ぜる */
  private mixPlay(dt: number, shift: THREE.Vector3) {
    const p = this.play; if (!p || this.playK === 0) return;
    const { x, old, live, was } = this, u = this.playK, w = u * u * (3 - 2 * u); p.player.sample(p.at, this.mats); const b = p.player.x;
    if (u === 1) {
      // いつもの布へもどるときのために、場所と勢いを渡しておく
      this.last = 1 / 180; const c = this.last / dt;
      for (let a = 0; a < N * 3; a++) { const s = a % 3 === 0 ? shift.x : a % 3 === 1 ? shift.y : 0; x[a] = b[a]!; old[a] = b[a]! - (this.wasOk ? b[a]! - was[a]! - s : 0) * c; }
      this.capOk = false;
    } else { live.set(x); for (let a = 0; a < N * 3; a++) x[a] = x[a]! + (b[a]! - x[a]!) * w; }
    was.set(b); this.wasOk = true; this.wrinkles!.set(p.player.weights, w);
  }

  update(dt: number, shift: THREE.Vector3, sit: number, floorY: number) {
    if (dt <= 0) return;
    const { k, x, old, goal, goal0, out, rest, outRest, wi, ww, mats, free, cap } = this;
    const S = this.vrm.scene.matrixWorld.getMaxScaleOnAxis();
    const PR = (globalThis as { PROF?: number[] }).PROF; let pt = PR ? performance.now() : 0; const lap = (i: number) => { if (PR) { const n = performance.now(); PR[i] = (PR[i] || 0) + n - pt; pt = n; } };
    for (let q = 0; q < 2; q++) this.limbs[9 + 3 * q]!.bone.getWorldPosition(this.handWas[q]!);
    if (k.PUSH) this.pushArms(S);
    lap(0);
    // ---- 骨から、点の目標を決める
    for (let b = 0; b < this.bones.length; b++) { const e = this.m.multiplyMatrices(this.bones[b]!.matrixWorld, this.toBone[b]!).elements; for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) mats[b * 12 + c * 3 + r] = e[c * 4 + r]!; }
    goal0.set(goal);
    let far = 0;
    for (let i = 0; i < N; i++) {
      const a = i * 3, X = rest[a]!, Y = rest[a + 1]!, Z = rest[a + 2]!, ox = outRest[a]!, oy = outRest[a + 1]!, oz = outRest[a + 2]!;
      let gx = 0, gy = 0, gz = 0, nx = 0, ny = 0, nz = 0;
      for (let q = i * 4; q < i * 4 + 4; q++) {
        const w = ww[q]!; if (w === 0) continue; const m = wi[q]! * 12;
        gx += w * (mats[m]! * X + mats[m + 3]! * Y + mats[m + 6]! * Z + mats[m + 9]!); gy += w * (mats[m + 1]! * X + mats[m + 4]! * Y + mats[m + 7]! * Z + mats[m + 10]!); gz += w * (mats[m + 2]! * X + mats[m + 5]! * Y + mats[m + 8]! * Z + mats[m + 11]!);
        nx += w * (mats[m]! * ox + mats[m + 3]! * oy + mats[m + 6]! * oz); ny += w * (mats[m + 1]! * ox + mats[m + 4]! * oy + mats[m + 7]! * oz); nz += w * (mats[m + 2]! * ox + mats[m + 5]! * oy + mats[m + 8]! * oz);
      }
      const l = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1); out[a] = nx * l; out[a + 1] = ny * l; out[a + 2] = nz * l;
      far = Math.max(far, Math.abs(gx - goal[a]!) + Math.abs(gy - goal[a + 1]!) + Math.abs(gz - goal[a + 2]!));
      goal[a] = gx; goal[a + 1] = gy; goal[a + 2] = gz;
    }
    this.stepPlay(dt, sit);
    if (this.playK === 1 && this.started) { this.mixPlay(dt, shift); this.shown.set(x); if (PR) { lap(1); PR[9] = (PR[9] || 0) + 1; } this.poseBones(S); this.poseTips(S, floorY); lap(8); return; }
    if (k.TUBE) this.tube();
    if (!this.started || far > 1.2 * S) { x.set(goal); old.set(goal); goal0.set(goal); this.started = true; this.capOk = false; }
    else for (let a = 0; a < N * 3; a += 3) { x[a]! += shift.x; x[a + 1]! += shift.y; old[a]! += shift.x; old[a + 1]! += shift.y; goal0[a]! += shift.x; goal0[a + 1]! += shift.y; }
    // ---- 当たり判定の場所
    for (let l = 0; l < this.limbs.length; l++) {
      const { bone, a, b, r } = this.limbs[l]!, p = this.v.copy(a).applyMatrix4(bone.matrixWorld), q = this.n.copy(b).applyMatrix4(bone.matrixWorld).sub(p), c = l * 8;
      for (let e = 0; e < 6; e++) this.capWas[l * 6 + e] = this.capOk ? cap[c + e]! + (e < 2 ? (e ? shift.y : shift.x) : 0) : NaN;
      cap[c] = p.x; cap[c + 1] = p.y; cap[c + 2] = p.z; cap[c + 3] = q.x; cap[c + 4] = q.y; cap[c + 5] = q.z; cap[c + 6] = 1 / (q.lengthSq() || 1); cap[c + 7] = (r + k.THICK) * S;
    }
    // 腿を深く曲げたら（しゃがむ・ひざを抱える）、すそは腿に付いて上がらず、重さで垂れる
    let flex = 0; for (const l of [4, 5]) flex = Math.max(flex, 1 - (mats[l * 12 + 3]! * mats[3]! + mats[l * 12 + 4]! * mats[4]! + mats[l * 12 + 5]! * mats[5]!) / (S * S));
    const loose = Math.max(sit, k.FLEX * smooth(flex, 0.35, 1));
    this.capOk = true;
    // このコマで当たりうる相手だけを、点ごとに覚える（遠いものは、刻みごとに見ない）
    { const { si, hot } = this, L = this.limbs.length, M = k.CULL * S + Math.min(dt, 1 / 15) * 1.5 * S;
      for (let s = 0; s < hot.length; s++) {
        const i0 = si[s * 4]! * 3, i1 = si[s * 4 + 1]!; let X = x[i0]!, Y = x[i0 + 1]!, Z = x[i0 + 2]!, bits = k.CULL ? 0 : -1;
        if (i1 >= 0) { const b = i1 * 3, d = si[s * 4 + 2]! * 3, e = si[s * 4 + 3]! * 3; X = (X + x[b]! + x[d]! + x[e]!) / 4; Y = (Y + x[b + 1]! + x[d + 1]! + x[e + 1]!) / 4; Z = (Z + x[b + 2]! + x[d + 2]! + x[e + 2]!) / 4; }
        if (k.CULL) for (let l = 0; l < L; l++) {
          const c = l * 8, W = this.capWas, w = l * 6, ok = W[w] === W[w]; let best = Infinity;
          // 相手の、前のコマの場所といまの場所の両方から測る
          for (let pass = 0; pass < (ok ? 2 : 1); pass++) {
            const px = pass ? W[w]! : cap[c]!, py = pass ? W[w + 1]! : cap[c + 1]!, pz = pass ? W[w + 2]! : cap[c + 2]!, ax = pass ? W[w + 3]! : cap[c + 3]!, ay = pass ? W[w + 4]! : cap[c + 4]!, az = pass ? W[w + 5]! : cap[c + 5]!;
            let nx = X - px, ny = Y - py, nz = Z - pz, t = (nx * ax + ny * ay + nz * az) / (ax * ax + ay * ay + az * az || 1); t = t < 0 ? 0 : t > 1 ? 1 : t; nx -= ax * t; ny -= ay * t; nz -= az * t;
            best = Math.min(best, nx * nx + ny * ny + nz * nz);
          }
          const R = cap[c + 7]! + this.pad[s * L + l]! * S + M; if (best < R * R) bits |= 1 << l;
        }
        hot[s] = bits; if (i1 < 0) this.hotP[si[s * 4]!] = bits;
      }
    }
    if (k.TRI) this.triPick(S);
    lap(1);
    // ---- 進める
    const steps = Math.max(1, Math.round(k.SUB * Math.min(dt * 60, 4))), h = Math.min(dt, 1 / 15) / steps; this.frame_dt = h * steps;
    const hip = mats.subarray(3, 6), hl = Math.hypot(hip[0]!, hip[1]!, hip[2]!), grav = k.GRAV * S * h * h, limit = k.SPEED * S * h;
    // もとの形は、立って重さがかかった姿。体を傾けた分だけ、下へ垂れる
    const gx = grav * (hip[0]! / hl), gy = grav * (hip[1]! / hl - 1), gz = grav * (hip[2]! / hl);
    for (let s = 1; s <= steps; s++) {
      const u = s / steps, lose = 1 - Math.exp(-h * k.DAMP), keep = (h / this.last) * (1 - lose); this.last = h;
      for (let i = 0; i < N; i++) {
        const a = i * 3, tx = goal0[a]! + (goal[a]! - goal0[a]!) * u, ty = goal0[a + 1]! + (goal[a + 1]! - goal0[a + 1]!) * u, tz = goal0[a + 2]! + (goal[a + 2]! - goal0[a + 2]!) * u;
        if (!free[i]) { x[a] = tx; x[a + 1] = ty; x[a + 2] = tz; old[a] = tx; old[a + 1] = ty; old[a + 2] = tz; continue; }
        const w = 6.2832 * this.hz[i]! * h, sl = loose * this.slack[i]!, f = Math.min(1, w * w) * (1 - k.DRAPE * sl), px = x[a]!, py = x[a + 1]!, pz = x[a + 2]!;
        const qx = (goal[a]! - goal0[a]!) / steps, qy = (goal[a + 1]! - goal0[a + 1]!) / steps, qz = (goal[a + 2]! - goal0[a + 2]!) / steps;
        const oldx = old[a]!, oldy = old[a + 1]!, oldz = old[a + 2]!;
        let vx = qx * lose + (px - old[a]!) * keep, vy = qy * lose + (py - old[a + 1]!) * keep, vz = qz * lose + (pz - old[a + 2]!) * keep;
        const v = Math.sqrt(vx * vx + vy * vy + vz * vz); if (v > limit) { const c = limit / v; vx *= c; vy *= c; vz *= c; }
        old[a] = px; old[a + 1] = py; old[a + 2] = pz;
        // 自由な袖：目標へは引かない。重さと、空気の抵抗と、当たりだけで動く
        if (i >= PANEL && k.FREE) { const ka = (keep / (1 - lose)) * Math.exp(-h * k.AIR); x[a] = px + (px - oldx) * ka; x[a + 1] = py + (py - oldy) * ka - grav; x[a + 2] = pz + (pz - oldz) * ka; continue; }
        let nx = px + vx + (tx - px) * f + gx * (1 - sl), ny = py + vy + (ty - py) * f + gy * (1 - sl) - grav * sl, nz = pz + vz + (tz - pz) * f + gz * (1 - sl);
        const dx = nx - tx, dy = ny - ty, dz = nz - tz, d = Math.sqrt(dx * dx + dy * dy + dz * dz), max = this.reach[i]! * S;
        if (d > max) { const c = max / d; nx = tx + dx * c; ny = ty + dy * c; nz = tz + dz * c; }
        x[a] = nx; x[a + 1] = ny; x[a + 2] = nz;
      }
      lap(2);
      for (let p = 0; p < k.PASS; p++) { this.tie(S); lap(3); this.collide(sit, floorY, S, h); lap(4); if (k.TRI !== 1 && (k.EDGE > 2 || (k.EDGE === 2 && p === k.PASS - 1))) this.edgePass(S); if (k.TRI) this.triPass(); lap(5); if (k.RING) this.ringPass(); this.hold(S, u); lap(6); }
      for (let p = 0; p < k.MORE && this.over(S); p++) { this.tie(S); this.collide(sit, floorY, S, h); this.hold(S, u); }
    }
    if (k.RING > 1) this.ringPass();
    if (k.CHAIN) this.chain(S);
    if (k.RING === 1 || k.RING === 3) this.ringPass();
    // 仕上げ：長さよりも「入らない」を優先する
    // 「入らない」と「伸びない」を交互にくり返し、布が体の上をすべって両方を満たす所へ寄せる。最後は「入らない」で終える
    for (let p = 0; p < k.FINAL; p++) { this.collide(loose, floorY, S, h); if (k.EDGE) this.edgePass(S); if (p < k.FINAL - 1 && k.CHAIN) this.chain(S); }
    lap(7);
    this.mixPlay(dt, shift); this.shown.set(x);
    if (this.own.length) { this.poseBones(S); this.poseTips(S, floorY); } else this.show();
    if (this.playK > 0 && this.playK < 1) x.set(this.live);
    lap(8); if (PR) PR[9] = (PR[9] || 0) + 1;
  }

  /** 現実では、腕は体と服に当たって止まる。前腕と手が体・脚（服の厚み込み）に入っていたら、肩から腕を回して外へ出す。動きのデータは変えず、このコマの骨だけを直す */
  readonly pushed = [0, 0]; readonly handWas = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly pq = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()]; private readonly pv = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  private pushArms(S: number) {
    const [P, C, bestP, bestN, O, ax] = this.pv as [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3], [turn, world, parent] = this.pq as [THREE.Quaternion, THREE.Quaternion, THREE.Quaternion], k = this.k, line = this.pline;
    for (let s = 0; s < 2; s++) {
      const upper = this.bones[6 + 2 * s]!; this.pushed[s] = 0;
      let moved = false; const was = this.pushWas.copy(upper.quaternion), ease = this.pushEase[s]!;
      for (let it = 0; it < k.PUSH_IT; it++) {
        if (moved) upper.updateWorldMatrix(false, true); let best = 0;
        // 相手：体と脚。前腕は、反対の前腕とも（手どうしは、手拍子や手を組む動きがあるので当てない）。腕どうしは、先に動かす腕が半分だけ引き受ける
        for (let l = 8 + 3 * s; l <= 9 + 3 * s; l++) for (let b0 = 0; b0 < 8; b0++) {
          const other = b0 === 7, b = other ? 11 - 3 * s : b0; if (other && (!k.PUSH_ARM || l !== 8 + 3 * s)) continue;
          const A = this.limbs[l]!, B = this.limbs[b]!, need = (A.r + B.r + (other ? 4 * k.THICK : 2 * k.THICK + k.PUSH_GAP)) * S, share = other && s === 0 ? 0.5 : 1;
          line.start.copy(B.a).applyMatrix4(B.bone.matrixWorld); line.end.copy(B.b).applyMatrix4(B.bone.matrixWorld);
          // 腕どうしは、ひじ寄りの半分だけ：手首のあたりは、手を組むときに近づくのが正しい
          if (other) line.end.lerp(line.start, 0.5);
          for (let u = 0; u <= (other ? 0.5 : 1); u += 0.25) {
            P.copy(A.a).lerp(A.b, u).applyMatrix4(A.bone.matrixWorld); line.closestPointToPoint(P, true, C); const d = P.distanceTo(C), pen = (need - d) * share;
            if (pen > best) { best = pen; bestP.copy(P); bestN.copy(P).sub(C).divideScalar(d || 1e-6); }
          }
        }
        // 頭とも当てる（上腕と、前腕のひじ寄りの半分だけ。手首のあたりは、ほおに手を当てる動きなどで近づくのが正しい）
        if (k.PUSH_HEAD) for (let l = 7 + 3 * s; l <= 8 + 3 * s; l++) {
          const A = this.limbs[l]!, B = this.head, need = (A.r + B.r + k.PUSH_GAP) * S; C.copy(B.a).applyMatrix4(B.bone.matrixWorld);
          for (let u = l === 7 + 3 * s ? 0.25 : 0; u <= (l === 7 + 3 * s ? 1 : 0.5); u += 0.25) { P.copy(A.a).lerp(A.b, u).applyMatrix4(A.bone.matrixWorld); const d = P.distanceTo(C), pen = need - d; if (pen > best) { best = pen; bestP.copy(P); bestN.copy(P).sub(C).divideScalar(d || 1e-6); } }
        }
        if (best <= 1e-5 * S) break;
        this.pushed[s] = Math.max(this.pushed[s]!, best / S);
        upper.getWorldPosition(O); P.copy(bestP).sub(O); ax.copy(P).cross(bestN); const len = ax.length(); if (len < 1e-9) break;
        // 軸のまわりに φ 回すと、点は当たりの向きへ φ×len だけ動く
        turn.setFromAxisAngle(ax.divideScalar(len), Math.min(k.PUSH_MAX, best / len));
        upper.getWorldQuaternion(world); upper.parent!.getWorldQuaternion(parent); upper.quaternion.copy(parent.invert().multiply(turn.multiply(world))); moved = true;
      }
      // 押し出しは、少しずつ効かせる：深く重なると押す向きがコマごとに入れかわり、腕が毎コマ飛ぶため（しゃがんで押す動きで、手が 30 cm 飛んだ）
      if (k.PUSH_EASE < 1) { if (moved) ease.slerp(world.copy(upper.quaternion).multiply(parent.copy(was).invert()), k.PUSH_EASE); else ease.slerp(turn.identity(), k.PUSH_EASE); if (moved || Math.abs(ease.w) < 0.9999995) { upper.quaternion.copy(ease).multiply(was); moved = true; } }
      if (moved) upper.updateWorldMatrix(false, true);
    }
  }
  private readonly pushWas = new THREE.Quaternion(); private readonly pushEase = [new THREE.Quaternion(), new THREE.Quaternion()];
  private readonly pline = new THREE.Line3();

  /** 袖の目標：まん中の線は腕に沿わせ、輪の向きは上腕と前腕の間でなめらかに回す。ひじを曲げても、輪がつぶれない */
  private tube() {
    const { goal, out, rest, outRest, v, n } = this;
    for (let s = 0; s < 2; s++) {
      for (let b = 0; b < 2; b++) { const m = this.arm[b]!, id = 6 + 2 * s + b; m.multiplyMatrices(this.bones[id]!.matrixWorld, this.toBone[id]!); m.decompose(v, this.turn[b]!, n); this.axis[b]!.set(s ? -1 : 1, 0, 0).applyQuaternion(this.turn[b]!); }
      const size = n.x;
      for (let q = 0; q < STATIONS; q++) {
        const w = smooth(SLEEVE_X[q]!, this.k.W0, this.k.W1), X = s ? -SLEEVE_X[q]! : SLEEVE_X[q]!, t = this.turn[2]!.copy(this.turn[0]!).slerp(this.turn[1]!, w);
        const c = this.center.set(X, 0.872, 0.024).applyMatrix4(this.arm[0]!).multiplyScalar(1 - w).addScaledVector(n.set(X, 0.872, 0.024).applyMatrix4(this.arm[1]!), w);
        // T ポーズで上になる側は、腕を下ろすと支えがなくなって腕へ寄る
        const fall = 1 - this.k.FALL * Math.max(0, -this.axis[0]!.y * (1 - w) - this.axis[1]!.y * w) * q / (STATIONS - 1);
        const e = this.bendDir.copy(this.axis[0]!).multiplyScalar(-1).add(this.axis[1]!), sharp = e.length() / 2, wide = this.k.MITER * (1 / Math.max(0.6, Math.sqrt(Math.max(0, 1 - (sharp * 4 * w * (1 - w)) ** 2))) - 1); if (sharp > 1e-3) e.normalize();
        for (let a = 0; a < RING; a++) {
          const i = (PANEL + s * SLEEVE + q * RING + a) * 3;
          v.set(rest[i]! - X, (rest[i + 1]! - 0.872) * (rest[i + 1]! > 0.872 ? fall : 1), rest[i + 2]! - 0.024).applyQuaternion(t); v.addScaledVector(e, v.dot(e) * wide).multiplyScalar(size).add(c); goal[i] = v.x; goal[i + 1] = v.y; goal[i + 2] = v.z;
          v.set(outRest[i]!, outRest[i + 1]!, outRest[i + 2]!).applyQuaternion(t); out[i] = v.x; out[i + 1] = v.y; out[i + 2] = v.z;
        }
      }
    }
  }

  private hold(S: number, u: number) {
    const { x, goal, goal0, reach, free } = this;
    for (let i = 0; i < N; i++) {
      if (!free[i] || reach[i]! > 0.1) continue;
      const a = i * 3, tx = goal0[a]! + (goal[a]! - goal0[a]!) * u, ty = goal0[a + 1]! + (goal[a + 1]! - goal0[a + 1]!) * u, tz = goal0[a + 2]! + (goal[a + 2]! - goal0[a + 2]!) * u;
      const dx = x[a]! - tx, dy = x[a + 1]! - ty, dz = x[a + 2]! - tz, q = dx * dx + dy * dy + dz * dz, max = reach[i]! * S; if (q <= max * max) continue;
      const c = max / Math.sqrt(q); x[a] = tx + dx * c; x[a + 1] = ty + dy * c; x[a + 2] = tz + dz * c;
    }
  }

  /** 仕上げ：上から順に、布の長さが上限をこえないようにする。となりとの幅も少しならす。勢いには残さない */
  private chain(S: number) {
    const { ei, ej, er, free } = this, max = this.k.CHAIN;
    for (let p = 0; p <= this.k.SIDES; p++) {
      for (let e = 0; e < ei.length; e++) {
        const kind = this.kind[e]!; if (kind === 0 || (kind === 2 && p === this.k.SIDES)) continue;
        const i = ei[e]!, j = ej[e]!, a = i * 3, b = j * 3, { x, old } = this, dx = x[b]! - x[a]!, dy = x[b + 1]! - x[a + 1]!, dz = x[b + 2]! - x[a + 2]!, q = dx * dx + dy * dy + dz * dz, H = er[e]! * S * max;
        if (q <= H * H) continue;
        const c = 1 - H / Math.sqrt(q), w = kind === 1 ? (free[j] ? 1 : 0) : free[j] ? (free[i] ? 0.5 : 1) : 0, z = kind === 1 ? 0 : free[i] ? (free[j] ? 0.5 : 1) : 0, cb = c * w, ca = c * z;
        x[b]! -= dx * cb; x[b + 1]! -= dy * cb; x[b + 2]! -= dz * cb; old[b]! -= dx * cb; old[b + 1]! -= dy * cb; old[b + 2]! -= dz * cb;
        x[a]! += dx * ca; x[a + 1]! += dy * ca; x[a + 2]! += dz * ca; old[a]! += dx * ca; old[a + 1]! += dy * ca; old[a + 2]! += dz * ca;
      }
    }
  }

  private over(S: number) {
    const { x, ei, ej, hi } = this, m = (this.k.LIM * S) ** 2; let n = 0;
    for (let e = 0; e < ei.length; e++) { const a = ei[e]! * 3, b = ej[e]! * 3, dx = x[b]! - x[a]!, dy = x[b + 1]! - x[a + 1]!, dz = x[b + 2]! - x[a + 2]!; if (dx * dx + dy * dy + dz * dz > hi[e]! * hi[e]! * m && ++n > 3) return true; }
    return false;
  }

  private tie(S: number) {
    const { x, ei, ej, lo, hi, free } = this;
    for (let e = 0; e < ei.length; e++) {
      const i = ei[e]!, j = ej[e]!, a = i * 3, b = j * 3, dx = x[b]! - x[a]!, dy = x[b + 1]! - x[a + 1]!, dz = x[b + 2]! - x[a + 2]!, q = dx * dx + dy * dy + dz * dz, L = lo[e]! * S, H = hi[e]! * S;
      if (q >= L * L && q <= H * H) continue;
      const w = free[i]! + free[j]!; if (w === 0) continue;
      const d = Math.sqrt(q) || 1e-6, c = (d - (d > H ? H : L)) / d / w, ca = c * free[i]!, cb = c * free[j]!;
      x[a]! += dx * ca; x[a + 1]! += dy * ca; x[a + 2]! += dz * ca; x[b]! -= dx * cb; x[b + 1]! -= dy * cb; x[b + 2]! -= dz * cb;
    }
  }

  private collide(sit: number, floorY: number, S: number, h: number) {
    const { x, old, free, si, out, cap, k, hot } = this, up = 1.5 * S * h;
    for (let i = 0; i < PANEL; i++) {
      if (!free[i]) continue; const a = i * 3;
      if (x[a + 1]! < floorY) { const m = Math.min(up, floorY - x[a + 1]!); x[a + 1]! += m; old[a + 1]! += m; }
      if (sit > 0.01 && i > 3 * COLS) for (const { colliderMatrix, shape } of this.ground) {
        const d = -shape.calculateCollision(colliderMatrix, this.v.set(x[a]!, x[a + 1]!, x[a + 2]!), k.THICK * S, this.n);
        if (d > 0) { const m = Math.min(d, up); x[a]! += this.n.x * m; x[a + 1]! += this.n.y * m; x[a + 2]! += this.n.z * m; old[a]! += this.n.x * m; old[a + 1]! += this.n.y * m; old[a + 2]! += this.n.z * m; }
      }
    }
    for (const part of this.parts) for (let s = part.from; s < part.to; s++) {
      const i0 = si[s * 4]!, i1 = si[s * 4 + 1]!, quad = i1 >= 0, i2 = si[s * 4 + 2]!, i3 = si[s * 4 + 3]!;
      for (let side = -1; side <= 1; side++) {
        const list = side < 0 ? part.outer : side > 0 ? part.inner : part.free;
        for (let q = 0; q < list.length; q++) {
          if (!((hot[s]! >> list[q]!) & 1)) continue;
          const c = list[q]! * 8, a = i0 * 3; let X = x[a]!, Y = x[a + 1]!, Z = x[a + 2]!;
          if (quad) { const b = i1 * 3, d = i2 * 3, e = i3 * 3; X = (X + x[b]! + x[d]! + x[e]!) / 4; Y = (Y + x[b + 1]! + x[d + 1]! + x[e + 1]!) / 4; Z = (Z + x[b + 2]! + x[d + 2]! + x[e + 2]!) / 4; }
          let nx = X - cap[c]!, ny = Y - cap[c + 1]!, nz = Z - cap[c + 2]!; const ax = cap[c + 3]!, ay = cap[c + 4]!, az = cap[c + 5]!, R = cap[c + 7]! + this.pad[s * this.limbs.length + list[q]!]! * S;
          let t = (nx * ax + ny * ay + nz * az) * cap[c + 6]!; t = t < 0 ? 0 : t > 1 ? 1 : t; nx -= ax * t; ny -= ay * t; nz -= az * t;
          const l2 = nx * nx + ny * ny + nz * nz; if (l2 >= R * R) continue;
          { const w = list[q]! * 6, W = this.capWas, rub = this.rub; if (W[w] === W[w]) { const f = h / this.frame_dt; rub[0] = (cap[c]! + ax * t - W[w]! - W[w + 3]! * t) * f; rub[1] = (cap[c + 1]! + ay * t - W[w + 1]! - W[w + 4]! * t) * f; rub[2] = (cap[c + 2]! + az * t - W[w + 2]! - W[w + 5]! * t) * f; rub[3] = k.FREE ? k.FRIC : 0; } else rub[3] = 0; }
          const ox = out[a]!, oy = out[a + 1]!, oz = out[a + 2]!, face = nx * ox + ny * oy + nz * oz, l = Math.sqrt(l2); let move: number;
          if (side < 0) {
            // 腕：布は体の側へ逃がす（腕の芯より外へ出ていても、体の側へ戻す）
            const want = face + Math.sqrt(Math.max(0, face * face + R * R - l2)); nx = -ox; ny = -oy; nz = -oz; move = Math.min(want, 0.02 * S) * k.ARMPUSH;
          } else if (side > 0 && i0 >= PANEL) {
            // 袖の中の腕：ひじを曲げると、もとの向きと当たった向きが食いちがう。2 つを混ぜて、押す向きが急に入れ替わらないようにする
            const v = (k.FREE ? 0 : k.MIX * R); nx += ox * v; ny += oy * v; nz += oz * v; const m = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1e-6); nx *= m; ny *= m; nz *= m; move = (R - l) * k.OWN;
          } else if (side > 0 && face < 0) {
            // 体の芯を越えて反対へ抜けかけた布は、もとの側へ戻す
            move = Math.min(-face + Math.sqrt(face * face + R * R - l2), 0.03 * S); nx = ox; ny = oy; nz = oz;
          } else { move = R - l; const v = 1 / (l || 1e-6); nx *= v; ny *= v; nz *= v; }
          this.push(i0, nx * move, ny * move, nz * move); if (quad) { this.push(i1, nx * move, ny * move, nz * move); this.push(i2, nx * move, ny * move, nz * move); this.push(i3, nx * move, ny * move, nz * move); }
        }
      }
    }
  }
  /** 辺と、体のカプセルの芯（線分）のいちばん近い所を式で求め、太さより近ければ辺の両端を押し出す。点と点のあいだを体が抜けないようにする */
  private edgePass(S: number) {
    const { x, old, cap, free, hotP } = this; let fixed = 0;
    for (const part of this.eparts) for (const l of part.caps) {
      const c = l * 8, cx = cap[c]!, cy = cap[c + 1]!, cz = cap[c + 2]!, dx = cap[c + 3]!, dy = cap[c + 4]!, dz = cap[c + 5]!, dd = 1 / cap[c + 6]!, R = cap[c + 7]!, R2 = R * R, { edges } = part;
      // 遠い辺は、芯のまん中からの距離で先に捨てる
      const mx = cx + dx * 0.5, my = cy + dy * 0.5, mz = cz + dz * 0.5, far = (Math.sqrt(dd) * 0.5 + R + 0.08 * S) ** 2;
      for (let e = 0; e < edges.length; e += 2) {
        const i = edges[e]!, j = edges[e + 1]!; if (!(((hotP[i]! | hotP[j]!) >> l) & 1)) continue; const a = i * 3, b = j * 3, ax = x[a]!, ay = x[a + 1]!, az = x[a + 2]!;
        if ((ax - mx) ** 2 + (ay - my) ** 2 + (az - mz) ** 2 > far) continue;
        const ex = x[b]! - ax, ey = x[b + 1]! - ay, ez = x[b + 2]! - az, rx = ax - cx, ry = ay - cy, rz = az - cz;
        const ee = ex * ex + ey * ey + ez * ez, ed = ex * dx + ey * dy + ez * dz, er = ex * rx + ey * ry + ez * rz, dr = dx * rx + dy * ry + dz * rz, den = ee * dd - ed * ed;
        let u = den > 1e-12 ? (ed * dr - er * dd) / den : 0; u = u < 0 ? 0 : u > 1 ? 1 : u;
        let t = (ed * u + dr) / dd; if (t < 0) { t = 0; u = -er / ee; } else if (t > 1) { t = 1; u = (ed - er) / ee; } u = u < 0 ? 0 : u > 1 ? 1 : u;
        if (u < 0.02 || u > 0.98) continue; // 端は、点の当たりが見る
        const nx = rx + ex * u - dx * t, ny = ry + ey * u - dy * t, nz = rz + ez * u - dz * t, l2 = nx * nx + ny * ny + nz * nz; if (l2 >= R2) continue;
        const len = Math.sqrt(l2) || 1e-6, wa = free[i] ? 1 - u : 0, wb = free[j] ? u : 0, w = wa * wa + wb * wb; if (w < 0.25) continue;
        const m = (R - len) / len / w, pa = m * wa, pb = m * wb; fixed++; if ((globalThis as any).EDBG) { const d = (globalThis as any).EDBG, key = (i >= PANEL ? '袖' : '身') + '×' + this.limbs[l]!.bone.name; d[key] = (d[key] || 0) + 1; }
        x[a]! += nx * pa; x[a + 1]! += ny * pa; x[a + 2]! += nz * pa; old[a]! += nx * pa; old[a + 1]! += ny * pa; old[a + 2]! += nz * pa;
        x[b]! += nx * pb; x[b + 1]! += ny * pb; x[b + 2]! += nz * pb; old[b]! += nx * pb; old[b + 1]! += ny * pb; old[b + 2]! += nz * pb;
      }
    }
    return fixed;
  }
  /** 袖の輪は腕を通している：輪の中心が、腕の芯から（輪の半径−腕の太さ）より離れたら、輪ごと腕のほうへ戻す。腕が袖の外へ抜けないことを、形のうえで守る */
  private ringPass() {
    const { x, old, cap, free, goal } = this, slide = this.k.SLIDE;
    for (let s = 0; s < 2; s++) for (let q = 1; q < 7; q++) {
      const base = (PANEL + s * SLEEVE + q * 8) * 3; let cx = 0, cy = 0, cz = 0, rad = 0;
      for (let i = 0; i < 24; i += 3) { cx += x[base + i]!; cy += x[base + i + 1]!; cz += x[base + i + 2]!; } cx /= 8; cy /= 8; cz /= 8;
      // 袖は肩のほうへ、たたまれる分までしか上がれない：輪が、いつもの場所の SLIDE 倍より肩に近づいたら、腕に沿って戻す（肩の先へ抜けて、戻らなくなるのを防ぐ）
      if (slide) { let gx = 0, gy = 0, gz = 0; for (let i = 0; i < 24; i += 3) { gx += goal[base + i]!; gy += goal[base + i + 1]!; gz += goal[base + i + 2]!; }
        const U = (7 + s * 3) * 8, F = U + 8, lu = 1 / Math.sqrt(cap[U + 6]!), lf = 1 / Math.sqrt(cap[F + 6]!);
        const along = (px: number, py: number, pz: number) => { const tf = ((px - cap[F]!) * cap[F + 3]! + (py - cap[F + 1]!) * cap[F + 4]! + (pz - cap[F + 2]!) * cap[F + 5]!) * cap[F + 6]!; return tf > 0 ? lu + tf * lf : ((px - cap[U]!) * cap[U + 3]! + (py - cap[U + 1]!) * cap[U + 4]! + (pz - cap[U + 2]!) * cap[U + 5]!) * cap[U + 6]! * lu; };
        const now = along(cx, cy, cz), need = along(gx / 8, gy / 8, gz / 8) * slide - now;
        if (need > 0) { const c = now + need > lu ? F : U, m = need * (c === F ? 1 / lf : 1 / lu), mx = cap[c + 3]! * m, my = cap[c + 4]! * m, mz = cap[c + 5]! * m; cx += mx; cy += my; cz += mz;
          for (let i = 0; i < 8; i++) { if (!free[PANEL + s * SLEEVE + q * 8 + i]) continue; const a = base + i * 3; x[a]! += mx; x[a + 1]! += my; x[a + 2]! += mz; old[a]! += mx; old[a + 1]! += my; old[a + 2]! += mz; } } }
      for (let i = 0; i < 24; i += 3) rad += Math.hypot(x[base + i]! - cx, x[base + i + 1]! - cy, x[base + i + 2]! - cz); rad /= 8;
      // 腕の芯（上腕・前腕・手）のいちばん近い所。手の先より外へはみ出た輪は、そのまま垂れてよい
      let best = Infinity, bx = 0, by = 0, bz = 0, bR = 0, end = false;
      for (let a = 0; a < 3; a++) { const c = (7 + s * 3 + a) * 8; let t = ((cx - cap[c]!) * cap[c + 3]! + (cy - cap[c + 1]!) * cap[c + 4]! + (cz - cap[c + 2]!) * cap[c + 5]!) * cap[c + 6]!; const over = t > 1; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const dx = cap[c]! + cap[c + 3]! * t - cx, dy = cap[c + 1]! + cap[c + 4]! * t - cy, dz = cap[c + 2]! + cap[c + 5]! * t - cz, d = dx * dx + dy * dy + dz * dz; if (d < best) { best = d; bx = dx; by = dy; bz = dz; bR = cap[c + 7]!; end = a === 2 && over; } }
      if (end) continue; const d = Math.sqrt(best), ok = Math.max(0, rad - bR); if (d <= ok) continue;
      const m = (d - ok) / d, mx = bx * m, my = by * m, mz = bz * m;
      for (let i = 0; i < 8; i++) { if (!free[PANEL + s * SLEEVE + q * 8 + i]) continue; const a = base + i * 3; x[a]! += mx; x[a + 1]! += my; x[a + 2]! += mz; old[a]! += mx; old[a + 1]! += my; old[a + 2]! += mz; }
    }
  }
  /** 辺 (i,j) と棒 c の芯の、いちばん近い所。SR[0]＝辺の上の位置、SR[1..3]＝芯から辺への向き、SR[4]＝距離の 2 乗 */
  private readonly SR = new Float32Array(5);
  private seg(i: number, j: number, c: number) {
    const { x, cap, SR } = this, a = i * 3, b = j * 3, ex = x[b]! - x[a]!, ey = x[b + 1]! - x[a + 1]!, ez = x[b + 2]! - x[a + 2]!, dx = cap[c + 3]!, dy = cap[c + 4]!, dz = cap[c + 5]!, dd = 1 / cap[c + 6]!, rx = x[a]! - cap[c]!, ry = x[a + 1]! - cap[c + 1]!, rz = x[a + 2]! - cap[c + 2]!;
    const ee = ex * ex + ey * ey + ez * ez, ed = ex * dx + ey * dy + ez * dz, er = ex * rx + ey * ry + ez * rz, dr = dx * rx + dy * ry + dz * rz, den = ee * dd - ed * ed;
    let u = den > 1e-12 ? (ed * dr - er * dd) / den : 0.5; u = u < 0 ? 0 : u > 1 ? 1 : u;
    let t = (ed * u + dr) / dd; if (t < 0) { t = 0; u = -er / ee; } else if (t > 1) { t = 1; u = (ed - er) / ee; } u = u < 0 ? 0 : u > 1 ? 1 : u;
    SR[0] = u; SR[1] = rx + ex * u - dx * t; SR[2] = ry + ey * u - dy * t; SR[3] = rz + ez * u - dz * t; SR[4] = SR[1]! * SR[1]! + SR[2]! * SR[2]! + SR[3]! * SR[3]!;
  }
  /** 1 コマに 1 回：三角形と棒の、近い組だけを選ぶ */
  private triFar = 0;
  private triPick(S: number) {
    const { tparts, hotP } = this; let n = 0; this.triFar = 0.05 * S;
    for (let p = 0; p < tparts.length; p++) { const { tris, caps } = tparts[p]!; for (let f = 0; f < tris.length; f += 3) { const bits = hotP[tris[f]!]! | hotP[tris[f + 1]!]! | hotP[tris[f + 2]!]!; if (!bits) continue; for (const l of caps) if ((bits >> l) & 1) { if (n + 2 > this.tpair.length) { const more = new Int32Array(this.tpair.length * 2); more.set(this.tpair); this.tpair = more; } this.tpair[n++] = p << 16 | f; this.tpair[n++] = l; } } }
    this.tn = n;
  }
  /** 布の三角形と棒：3 つの辺と芯のいちばん近い所、芯の両端から面への垂線のうち、いちばん近い所で押す。押す量は 3 点の重みで分ける */
  private triPass() {
    const { x, old, cap, free, SR, tpair, tparts } = this, edgesToo = this.k.TRI === 1;
    for (let z = 0; z < this.tn; z += 2) {
      const pf = tpair[z]!, T = tparts[pf >> 16]!.tris, f = pf & 0xffff, c = tpair[z + 1]! * 8, R = cap[c + 7]!, i = T[f]!, j = T[f + 1]!, k = T[f + 2]!, p = i * 3, q = j * 3, s = k * 3;
      // 三角形のまん中が芯から遠ければ、くわしく調べない
      { const gx = (x[p]! + x[q]! + x[s]!) / 3 - cap[c]!, gy = (x[p + 1]! + x[q + 1]! + x[s + 1]!) / 3 - cap[c + 1]!, gz = (x[p + 2]! + x[q + 2]! + x[s + 2]!) / 3 - cap[c + 2]!; let t = (gx * cap[c + 3]! + gy * cap[c + 4]! + gz * cap[c + 5]!) * cap[c + 6]!; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const hx = gx - cap[c + 3]! * t, hy = gy - cap[c + 4]! * t, hz = gz - cap[c + 5]! * t, lim = R + this.triFar; if (hx * hx + hy * hy + hz * hz > lim * lim) continue; }
      let D = R * R, wi = 0, wj = 0, wk = 0, X = 0, Y = 0, Z = 0;
      if (edgesToo) { this.seg(i, j, c); if (SR[4]! < D) { D = SR[4]!; wi = 1 - SR[0]!; wj = SR[0]!; wk = 0; X = SR[1]!; Y = SR[2]!; Z = SR[3]!; }
      this.seg(j, k, c); if (SR[4]! < D) { D = SR[4]!; wj = 1 - SR[0]!; wk = SR[0]!; wi = 0; X = SR[1]!; Y = SR[2]!; Z = SR[3]!; }
      this.seg(k, i, c); if (SR[4]! < D) { D = SR[4]!; wk = 1 - SR[0]!; wi = SR[0]!; wj = 0; X = SR[1]!; Y = SR[2]!; Z = SR[3]!; } }
      const ax = x[q]! - x[p]!, ay = x[q + 1]! - x[p + 1]!, az = x[q + 2]! - x[p + 2]!, bx = x[s]! - x[p]!, by = x[s + 1]! - x[p + 1]!, bz = x[s + 2]! - x[p + 2]!;
      const mx = ay * bz - az * by, my = az * bx - ax * bz, mz = ax * by - ay * bx, mm = mx * mx + my * my + mz * mz;
      if (mm > 1e-16) for (let e = 0; e < 2; e++) {
        const ex = cap[c]! + cap[c + 3]! * e - x[p]!, ey = cap[c + 1]! + cap[c + 4]! * e - x[p + 1]!, ez = cap[c + 2]! + cap[c + 5]! * e - x[p + 2]!, h = (ex * mx + ey * my + ez * mz) / mm, dd = h * h * mm; if (dd >= D) continue;
        const cx = ex - mx * h, cy = ey - my * h, cz = ez - mz * h, v = ((cy * bz - cz * by) * mx + (cz * bx - cx * bz) * my + (cx * by - cy * bx) * mz) / mm, u = ((ay * cz - az * cy) * mx + (az * cx - ax * cz) * my + (ax * cy - ay * cx) * mz) / mm;
        if (v < 0 || u < 0 || u + v > 1) continue; D = dd; wi = 1 - u - v; wj = v; wk = u; X = -mx * h; Y = -my * h; Z = -mz * h;
      }
      if (D >= R * R || D < 1e-12) continue;
      const fi = free[i] ? wi : 0, fj = free[j] ? wj : 0, fk = free[k] ? wk : 0, W = fi * fi + fj * fj + fk * fk; if (W < 0.2) continue;
      const l = Math.sqrt(D), m = (R - l) / l / W, mi = m * fi, mj = m * fj, mk = m * fk;
      x[p]! += X * mi; x[p + 1]! += Y * mi; x[p + 2]! += Z * mi; old[p]! += X * mi; old[p + 1]! += Y * mi; old[p + 2]! += Z * mi;
      x[q]! += X * mj; x[q + 1]! += Y * mj; x[q + 2]! += Z * mj; old[q]! += X * mj; old[q + 1]! += Y * mj; old[q + 2]! += Z * mj;
      x[s]! += X * mk; x[s + 1]! += Y * mk; x[s + 2]! += Z * mk; old[s]! += X * mk; old[s + 1]! += Y * mk; old[s + 2]! += Z * mk;
    }
  }
  private push(i: number, dx: number, dy: number, dz: number) {
    if (!this.free[i]) return; const { x, old } = this, a = i * 3, c = 1 - this.k.BOUNCE, u = i >= PANEL || this.k.FREE > 1 ? this.rub[3]! : 0;
    // こすれ：当たっている相手の動きへ、布の速さを寄せる（腕に袖が持っていかれる）
    if (u) { old[a] = x[a]! - ((x[a]! - old[a]!) * (1 - u) + this.rub[0]! * u); old[a + 1] = x[a + 1]! - ((x[a + 1]! - old[a + 1]!) * (1 - u) + this.rub[1]! * u); old[a + 2] = x[a + 2]! - ((x[a + 2]! - old[a + 2]!) * (1 - u) + this.rub[2]! * u); }
    x[a]! += dx; x[a + 1]! += dy; x[a + 2]! += dz; old[a]! += dx * c; old[a + 1]! += dy * c; old[a + 2]! += dz * c;
  }

  /** 点のまわりの向き：縦・面の外・その両方に直角（列ごとに並べる） */
  private axes(x: Float32Array, i: number, f: Float32Array) {
    const n = i * 4, a = this.near[n]! * 3, b = this.near[n + 1]! * 3, c = this.near[n + 2]! * 3, d = this.near[n + 3]! * 3;
    let ux = x[d]! - x[c]!, uy = x[d + 1]! - x[c + 1]!, uz = x[d + 2]! - x[c + 2]!, l = 1 / (Math.sqrt(ux * ux + uy * uy + uz * uz) || 1e-9); ux *= l; uy *= l; uz *= l;
    const sx = x[b]! - x[a]!, sy = x[b + 1]! - x[a + 1]!, sz = x[b + 2]! - x[a + 2]!;
    let nx = uy * sz - uz * sy, ny = uz * sx - ux * sz, nz = ux * sy - uy * sx; l = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1e-9); nx *= l; ny *= l; nz *= l;
    f[0] = ux; f[1] = uy; f[2] = uz; f[3] = nx; f[4] = ny; f[5] = nz; f[6] = uy * nz - uz * ny; f[7] = uz * nx - ux * nz; f[8] = ux * ny - uy * nx;
  }
  private readonly now = new Float32Array(9);
  /** すそより下へ伸びるひもの先：すその点に付いて動き、床に着いたら床に沿って寝る */
  private tips: { bone: THREE.Object3D; hem: number; offset: THREE.Vector3; rest: THREE.Quaternion; base: THREE.Quaternion }[] = [];
  private readonly tq = [new THREE.Quaternion(), new THREE.Quaternion()]; private readonly tv = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]; private readonly tm = new THREE.Matrix4();
  private turnAt(x: Float32Array, i: number, q: THREE.Quaternion) { const f = this.now; this.axes(x, i, f); this.tm.set(f[0]!, f[3]!, f[6]!, 0, f[1]!, f[4]!, f[7]!, 0, f[2]!, f[5]!, f[8]!, 0, 0, 0, 0, 1); return q.setFromRotationMatrix(this.tm); }
  private poseTips(S: number, floorY: number) {
    const [turn, lay] = this.tq as [THREE.Quaternion, THREE.Quaternion], [way, to, flat] = this.tv as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
    for (const t of this.tips) {
      const i = t.hem * 3; this.turnAt(this.x, t.hem, turn).multiply(t.rest); way.copy(t.offset).applyQuaternion(turn).multiplyScalar(S); to.copy(way);
      const L = way.length(), low = floorY + this.k.THICK * S - this.x[i + 1]!;
      if (to.y < low) {
        const y = Math.min(0, low), wide = Math.sqrt(Math.max(0, L * L - y * y)); flat.set(to.x, 0, to.z);
        if (flat.lengthSq() < 1e-8) flat.set(this.out[i]!, 0, this.out[i + 2]!);
        flat.setLength(wide); to.set(flat.x, y, flat.z);
      }
      lay.setFromUnitVectors(way.divideScalar(L), flat.copy(to).normalize()).multiply(turn).multiply(t.base);
      to.x += this.x[i]!; to.y += this.x[i + 1]!; to.z += this.x[i + 2]!;
      this.world.compose(to, lay, way.setScalar(S)); t.bone.matrix.copy(t.bone.parent!.matrixWorld).invert().multiply(this.world); t.bone.matrixWorld.copy(this.world); t.bone.matrixWorldNeedsUpdate = true;
    }
  }
  private readonly world = new THREE.Matrix4();
  /** 点の場所と向きを、布の骨に写す */
  private poseBones(S: number) {
    const f = this.now, F = this.frame, e = this.world.elements, x = this.x;
    for (const { bone: parent, inv, mine } of this.parents) {
      inv.copy(parent.matrixWorld).invert();
      for (const i of mine) {
        this.axes(x, i, f); const k = i * 9;
        for (let c = 0; c < 3; c++) for (let q = 0; q < 3; q++) e[c * 4 + q] = S * (f[q]! * F[k + c * 3]! + f[3 + q]! * F[k + c * 3 + 1]! + f[6 + q]! * F[k + c * 3 + 2]!);
        e[12] = x[i * 3]!; e[13] = x[i * 3 + 1]!; e[14] = x[i * 3 + 2]!;
        const bone = this.own[i]!; bone.matrix.multiplyMatrices(inv, this.world); bone.matrixWorld.copy(this.world); bone.matrixWorldNeedsUpdate = true;
      }
    }
  }

  /** 布の骨の場所を、点のもとの場所にする */
  private shapeFromBones(inv: THREE.Matrix4) {
    this.own.forEach((bone, i) => {
      const p = bone.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv); this.rest.set(p.toArray(), i * 3);
      (i < PANEL ? p.setY(0).add(new THREE.Vector3(0, 0, -0.01)) : p.setX(0).sub(new THREE.Vector3(0, 0.872, 0.024))).normalize(); this.outRest.set(p.toArray(), i * 3);
    });
  }

  /** 見せる面の場所と向き */
  private show() {
    const p = this.positions.array as Float32Array, n = this.normals.array as Float32Array, e = this.m.copy(this.vrm.scene.matrixWorld).invert().elements, { x, index } = this;
    for (let a = 0; a < N * 3; a += 3) { const X = x[a]!, Y = x[a + 1]!, Z = x[a + 2]!; p[a] = e[0]! * X + e[4]! * Y + e[8]! * Z + e[12]!; p[a + 1] = e[1]! * X + e[5]! * Y + e[9]! * Z + e[13]!; p[a + 2] = e[2]! * X + e[6]! * Y + e[10]! * Z + e[14]!; }
    n.fill(0);
    for (let t = 0; t < index.length; t += 3) {
      const a = index[t]! * 3, b = index[t + 1]! * 3, c = index[t + 2]! * 3, ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!, vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      n[a]! += nx; n[a + 1]! += ny; n[a + 2]! += nz; n[b]! += nx; n[b + 1]! += ny; n[b + 2]! += nz; n[c]! += nx; n[c + 1]! += ny; n[c + 2]! += nz;
    }
    for (let a = 0; a < N * 3; a += 3) { const l = 1 / (Math.sqrt(n[a]! ** 2 + n[a + 1]! ** 2 + n[a + 2]! ** 2) || 1); n[a]! *= l; n[a + 1]! *= l; n[a + 2]! *= l; }
    this.positions.needsUpdate = true; this.normals.needsUpdate = true;
  }
}
