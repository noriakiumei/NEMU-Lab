import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import type { BoneName, Rig } from "./motion";

// 腰から肩の下までの、服も含めた体の表面。モデルの頂点から、高さと向きごとの太さを測る。
// 手と腕が体の中に入っていないかを調べるのに使う（contact.ts）。踊りの振りを移すときの大まかな太さ（body-shape.ts）より細かい。
//
// 場所は、腰の骨から見たもの（T ポーズ）。向きは、前（z）が 0、体の左（x）が 90 度。

/** 太さを測る骨。もものつけ根は、腰の横の面を作っている。
 * upperChest は、動きでは回さないので、chest といっしょに動くとみなす（motion.ts の BONES） */
const TORSO = ["hips", "spine", "chest", "upperChest", "leftUpperLeg", "rightUpperLeg"];
const PARTS = ["hips", "spine", "chest"] as const;
/** 輪切りの間隔（メートル）と、1 周を分ける数 */
const STEP = 0.02;
const TURN = 36;
/** 体から離れてゆれるもの・小物は、体に数えない */
const NOT_BODY = /Gear|Tail|Ears|Hood|Headphone/;
/** 羽織った服と体のすき間に、腕が入ってよい割合と、数えないすき間・上限（メートル）。コートはゆったりしていて、下ろした腕はいつも少し中にある */
const SLACK = 0.6;
const SLACK_FROM = 0.02;
const SLACK_MOST = 0.045;
/** 肩からこの高さ（メートル）だけ下より上は、数えない。えり・首もと・ヘッドホンに手をやる動きの、じゃまをしない。FADE の高さで、だんだん数えなくする */
const BELOW_SHOULDER = 0.06;
const FADE = 0.04;
/** となりの骨へ、これだけの高さをかけて移る（メートル） */
const BLEND = 0.04;

export interface TorsoShape {
  /** いちばん下の輪切りの高さ */
  low: number;
  /** これより上は、数えない高さ */
  top: number;
  /** 下から順に、向きごとの半径（TURN 個ずつ）。腕が入ってよいすき間は、除いてある */
  rows: Float32Array[];
  /** 体の骨と、T ポーズでの場所。下から順 */
  bones: { name: BoneName; at: THREE.Vector3 }[];
}

/** T ポーズのモデルから、体の表面を測る。測れなければ undefined */
export function measureTorso(loaded: VRM, bones: Rig["bones"]): TorsoShape | undefined {
  const h = loaded.humanoid;
  const place = (name: BoneName) => bones[name] && new THREE.Vector3().setFromMatrixPosition(bones[name]!.matrixWorld);
  const [hips, shoulder, leg] = [place("hips"), place("leftUpperArm"), place("leftUpperLeg")];
  if (!hips || !shoulder || !leg) return undefined;
  // 体の骨にじかについた所だけ。服のゆれる所は、腕に押されて動く（coat.ts・coat-cloth.ts）ので見ない
  const torso = new Set<THREE.Object3D>();
  for (const name of TORSO) {
    const bone = h.getRawBoneNode(name as never);
    if (bone) torso.add(bone);
  }
  // 脚のつけ根の少し下まで。その下は、もも
  const low = leg.y - hips.y - STEP;
  const top = shoulder.y - hips.y - BELOW_SHOULDER;
  const count = Math.ceil((top - low) / STEP) + 1;
  if (count < 2) return undefined;
  const rows = Array.from({ length: count }, () => new Float32Array(TURN));
  /** いちばん内側の面（羽織った服があれば、その下の体） */
  const inner = rows.map(() => new Float32Array(TURN).fill(Infinity));
  const add = (p: THREE.Vector3) => {
    const level = Math.round((p.y - low) / STEP);
    const row = rows[level];
    if (!row) return;
    const n = Math.round((Math.atan2(p.x, p.z) / (2 * Math.PI)) * TURN + TURN) % TURN;
    const r = Math.hypot(p.x, p.z);
    row[n] = Math.max(row[n]!, r);
    inner[level]![n] = Math.min(inner[level]![n]!, r);
  };
  const corner = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
  const v = new THREE.Vector3();
  loaded.scene.traverse((node) => {
    const mesh = node as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh || !mesh.geometry.index || NOT_BODY.test(mesh.name)) return;
    const mine = mesh.skeleton.bones.map((bone) => torso.has(bone));
    if (!mine.some(Boolean)) return;
    const joint = mesh.geometry.getAttribute("skinIndex");
    const weight = mesh.geometry.getAttribute("skinWeight");
    const on = (i: number) => {
      let best = 0;
      for (let k = 1; k < 4; k++) if (weight.getComponent(i, k) > weight.getComponent(i, best)) best = k;
      return mine[joint.getComponent(i, best)];
    };
    const index = mesh.geometry.index;
    for (let t = 0; t + 2 < index.count; t += 3) {
      const ids = [index.getX(t), index.getX(t + 1), index.getX(t + 2)];
      if (!ids.every(on)) continue;
      ids.forEach((i, n) => mesh.getVertexPosition(i, corner[n]!).applyMatrix4(mesh.matrixWorld).sub(hips));
      // 面が輪切りの間隔より大きくても抜けないように、面の上に細かく点を取る
      const [a, b, c] = corner;
      const steps = Math.min(40, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a), 1e-6) / (STEP / 2)));
      for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps - i; j++) add(v.copy(a).multiplyScalar(1 - (i + j) / steps).addScaledVector(b, i / steps).addScaledVector(c, j / steps));
    }
  });
  if (rows.some((row) => row.every((r) => r === 0))) return undefined;
  rows.forEach((row, level) => {
    row.forEach((r, n) => { if (r) row[n] = r - Math.min(SLACK_MOST, Math.max(0, r - inner[level]![n]! - SLACK_FROM) * SLACK); });
    fill(row);
  });
  return { low, top, rows, bones: PARTS.flatMap((name) => { const at = place(name); return at ? [{ name, at: at.sub(hips) }] : []; }) };
}

/** 頂点のない向きを、両どなりの向きのあいだで埋める */
function fill(row: Float32Array) {
  const seen = [...row];
  for (let n = 0; n < TURN; n++) {
    if (seen[n]) continue;
    let [a, b] = [1, 1];
    while (!seen[(n - a + TURN) % TURN]) a++;
    while (!seen[(n + b) % TURN]) b++;
    row[n] = (seen[(n - a + TURN) % TURN]! * b + seen[(n + b) % TURN]! * a) / (a + b);
  }
}

const p = new THREE.Vector3();
const q = new THREE.Vector3();

/** いまの姿勢での、体の表面 */
export class TorsoSurface {
  private readonly parts: { bone: THREE.Object3D; at: THREE.Vector3; from: THREE.Matrix4 }[];

  constructor(private readonly shape: TorsoShape, bones: Rig["bones"]) {
    this.parts = shape.bones.map(({ name, at }) => ({ bone: bones[name]!, at, from: new THREE.Matrix4() }));
  }

  /** いまの骨の角度を読む。toBase は、画面の場所を、depth に渡す場所に直す行列 */
  read(toBase: THREE.Matrix4) {
    for (const part of this.parts) {
      part.bone.updateWorldMatrix(true, false);
      part.from.multiplyMatrices(toBase, part.bone.matrixWorld).invert();
    }
  }

  /** at が、体の表面からどれだけ中にあるか（メートル。外ならマイナス）。out に、外へ出る向きを入れる */
  depth(at: THREE.Vector3, out?: THREE.Vector3): number {
    // その高さを受け持つ骨から見た場所（T ポーズ）。骨の境目では、両方をまぜる
    const parts = this.parts;
    const local = (i: number, to: THREE.Vector3) => to.copy(at).applyMatrix4(parts[i]!.from).add(parts[i]!.at);
    let i = parts.length - 1;
    while (i > 0 && local(i, p).y < parts[i]!.at.y - BLEND / 2) i--;
    if (i === 0) local(0, p);
    const above = i > 0 ? THREE.MathUtils.smoothstep(p.y, parts[i]!.at.y - BLEND / 2, parts[i]!.at.y + BLEND / 2) : 1;
    if (above < 1) p.lerp(local(i - 1, q), 1 - above);
    const row = (p.y - this.shape.low) / STEP;
    const far = Math.hypot(p.x, p.z);
    const angle = (Math.atan2(p.x, p.z) / (2 * Math.PI)) * TURN + TURN;
    const edge = this.radius(row, angle);
    if (out) {
      // 外へ出る向き：表面の傾きに直角
      const slope = ((this.radius(row, angle + 2) - this.radius(row, angle - 2)) / ((4 * 2 * Math.PI) / TURN)) / Math.max(edge, 1e-3);
      const [s, c] = far > 1e-6 ? [p.x / far, p.z / far] : [0, 1];
      out.set(s - slope * c, 0, c + slope * s).normalize().transformDirection(q4.copy(parts[i]!.from).invert());
    }
    return edge - far - Math.max(0, p.y - this.shape.top + FADE);
  }

  private radius(row: number, angle: number): number {
    const { rows } = this.shape;
    if (row < -1) return 0;
    row = Math.min(row, rows.length - 1);
    const at = (r: number) => {
      const line = rows[r];
      if (!line) return 0;
      const n = Math.floor(angle);
      const [a, b] = [line[(n + TURN) % TURN]!, line[(n + 1 + TURN) % TURN]!];
      return a + (b - a) * (angle - n);
    };
    const r = Math.floor(row);
    return at(r) + (at(r + 1) - at(r)) * (row - r);
  }
}
const q4 = new THREE.Matrix4();
