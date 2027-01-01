import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import { follow } from "./joint-spring";
import { FINGER_CHAINS, type BoneName, type Rig } from "./motion";
import { TorsoSurface } from "./torso";

// 手と手・前腕と前腕が重なったら、表面で止まるところまで離す。
// 動きは関節の角度で作るので、手を合わせる・重ねる・腕を交差させる形では、手の厚みの分だけ相手の中に入る。
// 動きごとに角度を直すと、体つきの違うモデルやこれから足す動きで、また重なる。そこで、角度を決めきった最後に 1 回だけ、
// 手の太さ（モデルの頂点から測ったカプセル）どうしの重なりを調べ、手首を動かして腕を解き直す。手の向きと指の形は変えない。
// その前に、手と前腕が体（服も含む。torso.ts）の中に入っていれば、肩から腕ごと外へ開く。
//
// 場所と長さは、両肩のつく骨（base）から見たもの。体が回っても・動いても、離す向きが変わらない。
// 骨の決まりは motion.ts。重なりの答え合わせは scripts/contact/measure.mjs。

const SIDES = ["left", "right"] as const;
type Side = (typeof SIDES)[number];

/** 骨についた棒（両端と太さ。骨から見た場所） */
export interface Capsule {
  bone: BoneName;
  a: THREE.Vector3;
  b: THREE.Vector3;
  r: number;
}
export type HandShape = Record<Side, Capsule[]>;

/** 前腕の太さ（前腕の長さとの比）。袖は布なので数えない */
const FOREARM = 0.13;
/** 前腕は、ひじ寄りのこの割合を見ない（交差するのは手首寄り。ひじ寄りは手首を動かしても離れない） */
const FOREARM_FROM = 0.3;
/** 手首を動かしたとき、交差した前腕が動く長さの目安（手首の動きとの比） */
const ARM_LEVER = 0.65;
/** 手のやわらかさ：測った太さより、これだけ細くみなす（比）。触れているときに、すき間が空いて見えないように */
const SOFT = 0.92;
/** 離す向きを選ぶとき、手のひら・手の甲（か、交差した前腕に直角）の向きから外れるほど、遠いとみなす度合い。重ねた手が横へ逃げないように */
const ASIDE = 1.5;
/** いま選んでいる向きを、これだけ近いとみなす（向きが行き来しないように）。1 コマで傾けてみる大きさ */
const KEEP = 0.8;
const TILT = 0.08;
/** 離す長さを追いかけるばねの速さ（1/秒） */
const RATE = 28;
/** これより長くコマがあいたら（秒）、追いかけずに合わせる */
const GAP = 0.2;
/** 離す長さの上限（腕の長さとの比）。これより深い重なりは、形そのものがおかしいので、動きのほうを直す */
const MOST = 0.3;

/** 体に入っていないかを見る、前腕の上の所（ひじ 0・手首 1）。ひじ寄りは、袖が体に触れていてよい */
const FOREARM_AT = [0.35, 0.5, 0.65, 0.8, 0.95];
/** 骨が体の表面から入るのを許す深さ（前腕の長さとの比）。下ろした腕の袖や、胸に当てた手が、体から浮かないように */
const SINK = { arm: 0.03, hand: 0 };
/** 体の外へ開く角度の、探す刻みと上限（ラジアン） */
const OPEN = 0.05;
const OPEN_MOST = 0.5;
/** 両手がこれより近いとき（腕の長さとの比）と、手そのものはこれより浅いとき（前腕の長さとの比）は、
 * 腕を開いても手首をもとの場所に残し、ひじだけを逃がす（組んだ手・手拍子・胸に当てた手が離れないように） */
const TOGETHER = [0.95, 0.6] as const;
const HAND_OUT = [0.08, 0] as const;
/** 腕が、これより伸びていたら（腕の長さとの比）、残さない */
const STRAIGHT = [0.85, 0.96] as const;
/** その度合いを追いかける速さ（1/秒） */
const STAY_RATE = 14;

/** 頂点 1 つの場所（T ポーズ）と、いちばん強くついている骨の名前 */
type Point = { at: THREE.Vector3; bone: BoneName };

/** T ポーズのモデルの頂点から、手と指の太さを測る。手の骨か頂点がなければ undefined */
export function measureHands(loaded: VRM, bones: Rig["bones"]): HandShape | undefined {
  const names = new Map<THREE.Object3D, BoneName>();
  for (const side of SIDES) for (const name of [`${side}Hand`, ...FINGER_CHAINS.flat().map((n) => `${side}${n}`)] as BoneName[]) {
    const raw = loaded.humanoid.getRawBoneNode(name as never);
    if (raw) names.set(raw, name);
  }
  const points: Point[] = [];
  loaded.scene.traverse((node) => {
    const mesh = node as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    const mine = mesh.skeleton.bones.map((bone) => names.get(bone));
    if (!mine.some(Boolean)) return;
    mesh.skeleton.update();
    const index = mesh.geometry.getAttribute("skinIndex");
    const weight = mesh.geometry.getAttribute("skinWeight");
    for (let i = 0; i < index.count; i++) {
      let best = 0;
      for (let k = 1; k < 4; k++) if (weight.getComponent(i, k) > weight.getComponent(i, best)) best = k;
      const bone = mine[index.getComponent(i, best)];
      if (bone) points.push({ bone, at: mesh.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(mesh.matrixWorld) });
    }
  });
  const left = handShape(bones, points, "left");
  const right = handShape(bones, points, "right");
  return left && right ? { left, right } : undefined;
}

function handShape(bones: Rig["bones"], points: readonly Point[], side: Side): Capsule[] | undefined {
  const hand = bones[`${side}Hand`];
  if (!hand) return undefined;
  const all: Capsule[] = [];
  const near = new Map<BoneName, THREE.Vector3[]>();
  for (const { bone, at } of points) {
    const node = bones[bone];
    if (node && bone.startsWith(side)) near.set(bone, [...(near.get(bone) ?? []), node.worldToLocal(at.clone())]);
  }
  /** 骨 bone の頂点が、いちばん近い棒からどれだけ離れているかで、棒の太さを決める */
  const add = (bone: BoneName, lines: [THREE.Vector3, THREE.Vector3][]) => {
    const seen = near.get(bone) ?? [];
    if (seen.length < 4) return;
    const far = seen.map((p) => Math.min(...lines.map(([a, b]) => p.distanceTo(onLine(p, a, b, new THREE.Vector3()))))).sort((x, y) => x - y);
    const r = far[Math.floor(far.length * 0.6)]! * SOFT;
    for (const [a, b] of lines) all.push({ bone, a, b, r });
  };
  const palm: [THREE.Vector3, THREE.Vector3][] = [];
  for (const [i, chain] of FINGER_CHAINS.entries()) {
    const joints = chain.map((n) => `${side}${n}` as BoneName).filter((n) => bones[n]);
    joints.forEach((name, j) => {
      const next = joints[j + 1] && bones[joints[j + 1]!];
      const end = next ? next.position.clone() : tip(near.get(name) ?? [], bones[name]!.position);
      if (end) add(name, [[new THREE.Vector3(), end]]);
    });
    const root = i > 0 && joints[0] ? bones[joints[0]]! : null;
    if (root && root.parent === hand) palm.push([root.position.clone().multiplyScalar(0.2), root.position.clone()]);
  }
  if (palm.length) add(`${side}Hand`, palm);
  return all.length ? all : undefined;
}

/** 指先：骨の先に子がないので、骨の向き（along）にいちばん遠い頂点の、少し手前 */
function tip(seen: readonly THREE.Vector3[], along: THREE.Vector3): THREE.Vector3 | null {
  const dir = along.clone().normalize();
  const far = Math.max(0, ...seen.map((p) => p.dot(dir)));
  return far > 0 ? dir.multiplyScalar(far * 0.7) : null;
}

function onLine(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3, out: THREE.Vector3) {
  out.copy(b).sub(a);
  const t = THREE.MathUtils.clamp(((p.x - a.x) * out.x + (p.y - a.y) * out.y + (p.z - a.z) * out.z) / Math.max(1e-12, out.lengthSq()), 0, 1);
  return out.multiplyScalar(t).add(a);
}

/** base から見た棒。shape がないものは前腕 */
interface Bar {
  a: THREE.Vector3;
  b: THREE.Vector3;
  r: number;
  shape: Capsule | null;
}
interface Arm {
  side: Side;
  upper: THREE.Object3D;
  lower: THREE.Object3D;
  hand: THREE.Object3D;
  bars: Bar[];
  /** 手の甲の向き（base から見て） */
  face: THREE.Vector3;
  shoulder: THREE.Vector3;
  elbow: THREE.Vector3;
  wrist: THREE.Vector3;
  /** いま足している、手首のずれと、その速さ */
  push: THREE.Vector3;
  speed: THREE.Vector3;
  want: THREE.Vector3;
  /** いま体の外へ開いている向きと角度（回す軸 × ラジアン）と、その速さ */
  open: THREE.Vector3;
  opening: THREE.Vector3;
  wantOpen: THREE.Vector3;
  /** 開くときに、手首をもとの場所に残す度合いと、その途中の値 */
  stay: number;
  staying: number;
}

const NONE = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const FRONT = new THREE.Vector3(0, 0, 1);
const moved = new THREE.Vector3();
const inverse = new THREE.Matrix4();
const local = new THREE.Matrix4();
const [d1, d2, gap, normal] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const turn = new THREE.Quaternion();
const held = new THREE.Quaternion();
const above = new THREE.Quaternion();

/** 線分どうしのいちばん近い所。l を shift だけずらして測る。gap に、r から l への向きを入れ、長さの 2 乗を返す */
function closest(l: Bar, r: Bar, shift: THREE.Vector3): number {
  d1.copy(l.b).sub(l.a);
  d2.copy(r.b).sub(r.a);
  gap.copy(l.a).add(shift).sub(r.a);
  const [a, e, f, c, b] = [Math.max(1e-12, d1.lengthSq()), Math.max(1e-12, d2.lengthSq()), d2.dot(gap), d1.dot(gap), d1.dot(d2)];
  const den = a * e - b * b;
  const clamp = THREE.MathUtils.clamp;
  let s = den > 1e-9 * a * e ? clamp((b * f - c * e) / den, 0, 1) : 0.5;
  const t = clamp((b * s + f) / e, 0, 1);
  s = clamp((b * t - c) / a, 0, 1);
  gap.addScaledVector(d1, s).addScaledVector(d2, -t);
  return gap.lengthSq();
}

export class HandContact {
  private readonly arms: [Arm, Arm] | null;
  private readonly base: THREE.Object3D | null;
  private readonly length: number;
  /** 重なっているか（離しているか）と、選んでいる向き（左手を動かす向き） */
  private touching = false;
  private readonly dir = new THREE.Vector3();
  private readonly candidates = Array.from({ length: 12 }, () => new THREE.Vector3());

  constructor(rig: Rig) {
    const arm = (side: Side): Arm | null => {
      const [upper, lower, hand] = [rig.bones[`${side}UpperArm`], rig.bones[`${side}LowerArm`], rig.bones[`${side}Hand`]];
      const shape = rig.hands?.[side];
      if (!upper || !lower || !hand || !shape) return null;
      const bar = (r: number, shape: Capsule | null): Bar => ({ a: new THREE.Vector3(), b: new THREE.Vector3(), r, shape });
      const v = () => new THREE.Vector3();
      return {
        side, upper, lower, hand,
        bars: [bar(hand.position.length() * FOREARM, null), ...shape.map((c) => bar(c.r, c))],
        face: v(), shoulder: v(), elbow: v(), wrist: v(), push: v(), speed: v(), want: v(), open: v(), opening: v(), wantOpen: v(), stay: 0, staying: 0,
      };
    };
    const [left, right] = [arm("left"), arm("right")];
    this.base = (rig.bones.leftShoulder ?? rig.bones.leftUpperArm)?.parent ?? null;
    this.arms = left && right && this.base ? [left, right] : null;
    this.torso = this.arms && rig.torso ? new TorsoSurface(rig.torso, rig.bones) : null;
    this.length = left ? left.lower.position.length() + left.hand.position.length() : 0;
    this.nodes = new Map((left && right ? [...rig.hands!.left, ...rig.hands!.right] : []).map((c) => [c.bone, rig.bones[c.bone]!]));
  }
  private readonly torso: TorsoSurface | null;
  /** false なら、離さない（直す前と見比べる・測るとき） */
  enabled = true;
  private readonly nodes: Map<BoneName, THREE.Object3D>;

  /** 骨の角度を決めきったあとに呼ぶ。on（手と手）・body（手と体）が false なら、離していた分をゆっくり戻すだけ */
  apply(dt: number, on = true, body = on) {
    if (!this.arms || dt <= 0) return;
    const [left, right] = this.arms;
    this.read();
    if (this.clearBody(dt, body && this.enabled)) this.read();
    const reach = left.wrist.distanceTo(right.wrist);
    left.want.set(0, 0, 0);
    right.want.set(0, 0, 0);
    // 両手が、手 2 つ分より離れていて、前腕も交差していなければ、調べるまでもない
    if (on && this.enabled && reach < this.length * 1.6) this.solve(left, right);
    else this.touching = false;
    for (const arm of this.arms) {
      if (dt > GAP) {
        arm.push.copy(arm.want);
        arm.speed.set(0, 0, 0);
      } else {
        gap.copy(arm.push).sub(arm.want);
        follow(gap, arm.speed, RATE, dt);
        arm.push.copy(arm.want).add(gap);
      }
      if (arm.push.length() > this.length * 1e-4) this.moveWrist(arm);
    }
  }

  /** 手と前腕を、体の外へ出す。腕を動かしたら true */
  private clearBody(dt: number, on: boolean): boolean {
    if (!this.torso) return false;
    this.torso.read(inverse);
    const [left, right] = this.arms!;
    const near = 1 - THREE.MathUtils.smoothstep(left.wrist.distanceTo(right.wrist) / this.length, TOGETHER[1], TOGETHER[0]);
    let changed = false;
    for (const arm of this.arms!) {
      arm.wantOpen.set(0, 0, 0);
      const stay = on ? Math.max(near, this.findOpen(arm)) : arm.stay;
      // 2 回に分けて追いかける（1 回だと、向かう先が急に変わったところで、手の動きが折れる）
      const lag = dt > GAP ? 0 : Math.exp(-STAY_RATE * dt);
      arm.staying = stay + (arm.staying - stay) * lag;
      arm.stay = arm.staying + (arm.stay - arm.staying) * lag;
      if (dt > GAP) {
        arm.open.copy(arm.wantOpen);
        arm.opening.set(0, 0, 0);
      } else {
        gap.copy(arm.open).sub(arm.wantOpen);
        follow(gap, arm.opening, RATE, dt);
        arm.open.copy(arm.wantOpen).add(gap);
      }
      const angle = arm.open.length();
      if (angle < 1e-4) continue;
      changed = true;
      // base から見た回し方を、上腕の親から見た回し方に直して当てる
      turn.setFromAxisAngle(d1.copy(arm.open).divideScalar(angle), angle);
      arm.upper.parent!.getWorldQuaternion(above).invert().multiply(this.base!.getWorldQuaternion(held));
      arm.upper.quaternion.premultiply(turn.premultiply(above).multiply(above.invert())).normalize();
      if (arm.stay <= 0) continue;
      const back = arm.wrist.clone();
      this.read();
      const push = arm.push.clone();
      arm.push.copy(back).sub(arm.wrist).multiplyScalar(arm.stay);
      this.moveWrist(arm);
      arm.push.copy(push);
    }
    return changed;
  }

  /** 腕が体の中に入っていれば、肩からどちらへ何ラジアン開けば外に出るか（wantOpen）を決める。手そのものが外にある度合いを返す */
  private findOpen(arm: Arm): number {
    const torso = this.torso!;
    const fore = arm.hand.position.length();
    /** 腕を q だけ回したときの、いちばん深い所の深さ。sum があれば、入っている所ごとの、外へ出る回し方を足す */
    const deepest = (q: THREE.Quaternion | null, sum?: THREE.Vector3) => {
      let most = 0;
      const look = (p: THREE.Vector3, sink: number) => {
        if (q) p.sub(arm.shoulder).applyQuaternion(q).add(arm.shoulder);
        const deep = torso.depth(p, sum && normal) - sink;
        if (deep <= 0) return;
        most = Math.max(most, deep);
        if (sum) sum.addScaledVector(d1.copy(p).sub(arm.shoulder).cross(normal), deep);
      };
      for (const k of FOREARM_AT) look(d2.copy(arm.elbow).lerp(arm.wrist, k), fore * SINK.arm);
      for (const bar of arm.bars) if (bar.shape) for (const k of [0, 1]) look(d2.copy(bar.a).lerp(bar.b, k), fore * SINK.hand);
      return most;
    };
    let hand = -Infinity;
    for (const bar of arm.bars) if (bar.shape) hand = Math.max(hand, torso.depth(bar.a), torso.depth(bar.b));
    // 伸びた腕は、手首を残すとひじも動けないので、腕ごと開く
    const reach = arm.wrist.distanceTo(arm.shoulder) / (arm.lower.position.length() + fore);
    const stay = (1 - THREE.MathUtils.smoothstep(hand / fore, HAND_OUT[1], HAND_OUT[0])) * (1 - THREE.MathUtils.smoothstep(reach, STRAIGHT[0], STRAIGHT[1]));
    const axis = arm.wantOpen;
    const now = deepest(null, axis);
    if (now <= 0 || axis.lengthSq() < 1e-14) {
      axis.set(0, 0, 0);
      return stay;
    }
    axis.normalize();
    const at = (angle: number) => deepest(turn.setFromAxisAngle(axis, angle));
    // 外に出るまで開いてから、境目を半分ずつせばめて探す。出きらなければ、いちばん浅くなる所まで
    let [best, least] = [0, now];
    for (let angle = OPEN; angle <= OPEN_MOST; angle += OPEN) {
      const deep = at(angle);
      if (deep < least) [best, least] = [angle, deep];
      if (deep <= 0) break;
    }
    if (least <= 0) {
      let near = best - OPEN;
      for (let n = 0; n < 5; n++) {
        const mid = (near + best) / 2;
        if (at(mid) > 0) near = mid;
        else best = mid;
      }
    }
    axis.multiplyScalar(best);
    return stay;
  }

  /** base から見た、腕と棒の場所を読む */
  private read() {
    const base = this.base!;
    base.updateWorldMatrix(true, false);
    inverse.copy(base.matrixWorld).invert();
    for (const arm of this.arms!) {
      arm.upper.updateWorldMatrix(true, true);
      const at = (node: THREE.Object3D, out: THREE.Vector3) => out.setFromMatrixPosition(node.matrixWorld).applyMatrix4(inverse);
      at(arm.upper, arm.shoulder);
      at(arm.lower, arm.elbow);
      at(arm.hand, arm.wrist);
      arm.face.set(0, 1, 0).transformDirection(local.multiplyMatrices(inverse, arm.hand.matrixWorld));
      for (const bar of arm.bars) {
        if (bar.shape) {
          local.multiplyMatrices(inverse, this.nodes.get(bar.shape.bone)!.matrixWorld);
          bar.a.copy(bar.shape.a).applyMatrix4(local);
          bar.b.copy(bar.shape.b).applyMatrix4(local);
        } else {
          bar.a.copy(arm.elbow).lerp(arm.wrist, FOREARM_FROM);
          bar.b.copy(arm.wrist);
        }
      }
    }
  }

  /** 重なっていれば、どちらの手首をどれだけ動かすか（want）を決める */
  private solve(left: Arm, right: Arm) {
    // いちばん深い所の向き。重なっていなければ、何もしない
    gap.set(0, 0, 0);
    let deepest = 0;
    normal.set(0, 0, 0);
    
    for (const l of left.bars) for (const r of right.bars) {
      const deep = l.r + r.r - Math.sqrt(closest(l, r, NONE));
      if (deep > deepest) {
        deepest = deep;
        normal.copy(gap);
      }
    }
    if (deepest <= 0) {
      this.touching = false;
      return;
    }
    // 離す向き（左手を動かす向き）を選ぶ。いちばん短く離れる向きがよいが、手のひら・手の甲の向きから外れるほど、遠いとみなす。
    // 前のコマで選んだ向きがあれば、それと、そこから少し傾けた向きも比べる（コマごとに、だんだんよい向きへ寄る）
    const c = this.candidates;
    const cross = c[4]!.crossVectors(d1.copy(left.wrist).sub(left.elbow), d2.copy(right.wrist).sub(right.elbow)).normalize();
    c[0]!.copy(left.face);
    c[1]!.copy(left.face).negate();
    c[2]!.copy(right.face);
    c[3]!.copy(right.face).negate();
    c[5]!.copy(cross).negate();
    c[6]!.copy(normal).normalize();
    let count = 7;
    if (this.touching) {
      const side = d1.crossVectors(this.dir, Math.abs(this.dir.y) < 0.8 ? UP : FRONT).normalize();
      const over = d2.crossVectors(this.dir, side);
      c[7]!.copy(this.dir);
      for (const [n, axis, k] of [[8, side, TILT], [9, side, -TILT], [10, over, TILT], [11, over, -TILT]] as const) c[n]!.copy(this.dir).addScaledVector(axis, k).normalize();
      count = 12;
    }
    let best = -1;
    let cost = Infinity;
    let far = 0;
    let part = 0.5;
    // いまの向きから先に調べる（それより遠いとわかった向きは、途中でやめられる）
    for (let n = 0; n < count; n++) {
      const i = count - 1 - n;
      const dir = c[i]!;
      if (dir.lengthSq() < 0.5) continue;
      const facing = Math.max(Math.abs(dir.dot(left.face)), Math.abs(dir.dot(right.face)), Math.abs(dir.dot(cross)));
      const weight = (1 + ASIDE * (1 - facing)) * (i >= 7 ? KEEP : 1);
      const share = this.share(left, right, dir);
      const t = this.need(left, right, dir, share, cost / weight);
      if (t * weight < cost) [best, cost, far, part] = [i, t * weight, t, share];
    }
    if (best < 0) return;
    this.dir.copy(c[best]!);
    this.touching = true;
    far = Math.min(far, this.length * MOST);
    left.want.copy(this.dir).multiplyScalar(far * part);
    right.want.copy(this.dir).multiplyScalar(-far * (1 - part));
    // 体の中へ押しこむ分は、もう片方の手が外へ逃げる分に替える（両手の間は変わらない）
    for (const arm of [left, right]) {
      const out = d1.copy(arm.wrist).setY(0);
      if (out.lengthSq() < 1e-8) continue;
      const into = Math.min(0, arm.want.dot(out.normalize()));
      left.want.addScaledVector(out, -into);
      right.want.addScaledVector(out, -into);
    }
  }

  /** 左手が受け持つ割合。体から遠ざかるほうの手を、多く動かす（体に近いほうの手を、体の中へ押しこまない） */
  private share(left: Arm, right: Arm, dir: THREE.Vector3): number {
    d1.copy(left.wrist).add(right.wrist).multiplyScalar(0.5);
    d1.y = 0;
    const away = d1.lengthSq() > 1e-8 ? d1.normalize().dot(dir) : 0;
    return 0.5 + 0.5 * THREE.MathUtils.clamp(away * 1.5, -1, 1);
  }

  /** 左手を dir へ、右手を反対へ、合わせてどれだけ動かせば重なりがなくなるか（いちばん短い長さ）。most をこえたら、そこでやめる */
  private need(left: Arm, right: Arm, dir: THREE.Vector3, share: number, most: number): number {
    const fine = this.length * 1e-3;
    const hit = (t: number) => {
      for (const l of left.bars) for (const r of right.bars) {
        // 前腕は、手首を動かしても、ひじ寄りほど動かない
        const lever = share * (l.shape ? 1 : ARM_LEVER) + (1 - share) * (r.shape ? 1 : ARM_LEVER);
        const near = l.r + r.r - fine;
        if (closest(l, r, moved.copy(dir).multiplyScalar(t * lever)) < near * near) return true;
      }
      return false;
    };
    // 離れるまで広げてから、離れる境目を半分ずつせばめて探す
    const step = this.length * 0.03;
    let far = step;
    while (hit(far)) {
      far += step;
      if (far - step > most) return far;
    }
    let near = far - step;
    for (let n = 0; n < 6; n++) {
      const mid = (near + far) / 2;
      if (hit(mid)) near = mid;
      else far = mid;
    }
    return far;
  }

  /** 手首を push だけ動かし、ひじの曲げと上腕の向きを解き直す。手の向きは変えない */
  private moveWrist(arm: Arm) {
    const { upper, lower, hand, shoulder, elbow, wrist, push } = arm;
    const parent = upper.parent!;
    parent.getWorldQuaternion(above);
    const baseTurn = this.base!.getWorldQuaternion(new THREE.Quaternion());
    hand.getWorldQuaternion(held);
    const [a, b] = [lower.position.length(), hand.position.length()];
    const to = wrist.clone().add(push).sub(shoulder);
    const now = wrist.clone().sub(shoulder);
    const most = Math.max(now.length(), (a + b) * 0.995);
    const d = THREE.MathUtils.clamp(to.length(), Math.abs(a - b) + (a + b) * 0.05, most);
    to.normalize();
    // ひじ：曲げる軸（上腕と前腕に直角）は、いまのまま。伸びきっているときは、骨の決まりの軸（y）
    const first = elbow.clone().sub(shoulder);
    const second = wrist.clone().sub(elbow);
    const angle = (x: number) => Math.acos(THREE.MathUtils.clamp((a * a + b * b - x * x) / (2 * a * b), -1, 1));
    const axis = first.clone().cross(second);
    if (axis.lengthSq() < 1e-6 * a * a * b * b) {
      axis.set(0, arm.side === "left" ? -1 : 1, 0).applyQuaternion(upper.getWorldQuaternion(turn)).applyQuaternion(turn.copy(baseTurn).invert());
    }
    axis.normalize();
    // 内側の角が開くほど、曲げは浅くなる
    turn.setFromAxisAngle(axis, angle(now.length()) - angle(d));
    second.applyQuaternion(turn);
    const swing = new THREE.Quaternion().setFromUnitVectors(first.add(second).normalize(), to);
    // base の向きで決めた回り方を、画面の向きに直して当てる
    const world = (q: THREE.Quaternion) => q.premultiply(baseTurn).multiply(turn.copy(baseTurn).invert());
    const bend = world(new THREE.Quaternion().setFromAxisAngle(axis, angle(now.length()) - angle(d)));
    world(swing);
    const upperNow = upper.getWorldQuaternion(new THREE.Quaternion());
    const lowerNow = lower.getWorldQuaternion(new THREE.Quaternion());
    const upperNext = swing.clone().multiply(upperNow);
    const lowerNext = swing.clone().multiply(bend).multiply(lowerNow);
    upper.quaternion.copy(above.invert()).multiply(upperNext).normalize();
    lower.quaternion.copy(upperNext.invert()).multiply(lowerNext).normalize();
    hand.quaternion.copy(lowerNext.invert()).multiply(held).normalize();
  }
}
