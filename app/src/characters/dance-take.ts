import * as THREE from "three";
import type { Groove } from "../character";
import { type Dance, type DanceTake, TAKE_UNIT } from "../dance/dance";
import type { BoneName, Rig } from "./motion";

// 骨ごとの動き（決定 059。dance/dance.ts の DanceTake）を、NEMU. の骨へ当てる。
// 動きは NEMU. の体に合わせて前もって解いてあるので、ここでは足や手の場所を計算し直さない。
// 体つきの違うモデル・動きのない踊り・座って上半身だけで揺れるときは、これまでの当てはめ方（dance-pose.ts）で踊る。

/** 体つきの違いを、これだけ（脚の長さ = 1）まで同じとみなす */
const SAME_SIZE = 0.02;
/** 続けてもう 1 回りするとき、終わりの形からはじめの形へ移る長さ（拍） */
const SEAM = 0.5;

/** T ポーズでの、つけ根の骨から見た骨の場所。あいだにほかの骨（upperChest など）があれば、その分も足す */
function offset(bone: THREE.Object3D | undefined, root: THREE.Object3D | undefined): THREE.Vector3 | null {
  if (!bone || !root) return null;
  const out = new THREE.Vector3();
  for (let o: THREE.Object3D | null = bone; o !== root; o = o.parent) {
    if (!o) return null;
    out.add(o.position);
  }
  return out;
}

const legOf = ({ bones: b }: Rig) => (offset(b.leftLowerLeg, b.leftUpperLeg)?.length() ?? 0) + (offset(b.leftFoot, b.leftLowerLeg)?.length() ?? 0);

/**
 * 体つき。つけ根から足首までの脚の長さを 1 とした、骨の長さと場所（脚のつけ根の横・もも・すね・腰から背骨・背骨から胸・胸から首・首から頭・胸から鎖骨・鎖骨から肩・上腕・前腕）。
 * T ポーズの骨の場所だけを見るので、いつ測っても同じ。ない骨は 0。脚の骨がないモデルは空
 */
export function sizeOf(rig: Rig): number[] {
  const b = rig.bones;
  const leg = legOf(rig);
  const hip = offset(b.leftUpperLeg, b.hips);
  const parts = ([
    ["leftLowerLeg", "leftUpperLeg"], ["leftFoot", "leftLowerLeg"], ["spine", "hips"], ["chest", "spine"], ["neck", "chest"], ["head", "neck"],
    ["leftShoulder", "chest"], ["leftUpperArm", "leftShoulder"], ["leftLowerArm", "leftUpperArm"], ["leftHand", "leftLowerArm"],
  ] as const).map(([bone, root]) => offset(b[bone], b[root])?.length() ?? 0);
  if (leg <= 0 || !hip) return [];
  return [Math.abs(hip.x), ...parts].map((v) => v / leg);
}

/** この体で、踊りの骨ごとの動きをそのまま使えるか */
export function takeFits(dance: Dance, size: readonly number[]): boolean {
  const own = dance.take?.size;
  return !!own && own.length === size.length && own.every((v, i) => Math.abs(v - size[i]!) <= SAME_SIZE);
}

/** 骨ごとの動きで踊る度合い（0〜1）。使わないときは 0 */
export function takeAmount(groove: Groove | null | undefined, size: readonly number[]): number {
  const now = groove?.dance;
  return now && !now.stay && groove.legs > 0 && takeFits(now.dance, size) ? now.k * groove.legs : 0;
}

/**
 * 1 回りの中の at 拍めの、前後 2 コマずつと、それぞれの混ぜる重さ。コマのない所は、はじめ・終わりの形のまま。
 * 直線でつなぐと、コマのたびに速さが急に変わってカクついて見えるので、速さもつながる曲線（Catmull-Rom）で混ぜる
 */
function around(take: DanceTake, at: number): { frames: number[][]; weights: number[] } {
  const n = take.frames.length;
  const s = THREE.MathUtils.clamp((at - take.first) * take.perBeat, 0, n - 1);
  const i = Math.floor(s);
  const u = s - i;
  const [u2, u3] = [u * u, u * u * u];
  return {
    frames: [i - 1, i, i + 1, i + 2].map((k) => take.frames[THREE.MathUtils.clamp(k, 0, n - 1)]!),
    weights: [(-u3 + 2 * u2 - u) / 2, (3 * u3 - 5 * u2 + 2) / 2, (-3 * u3 + 4 * u2 + u) / 2, (u3 - u2) / 2],
  };
}

const now = new THREE.Quaternion();
const next = new THREE.Quaternion();
const spot = new THREE.Vector3();
const nextSpot = new THREE.Vector3();
const read = (out: THREE.Quaternion, frame: number[], b: number) => out.fromArray(frame, 3 + b * 4).normalize();

/** 前後のコマの b 番めの骨の向きを、重さで混ぜる。符号だけ違う同じ向きは、いちばん近いコマ（2 つめ）にそろえてから */
function mix(out: THREE.Quaternion, { frames, weights }: ReturnType<typeof around>, b: number) {
  read(out, frames[1]!, b);
  const [ox, oy, oz, ow] = [out.x, out.y, out.z, out.w];
  let [x, y, z, w] = [0, 0, 0, 0];
  frames.forEach((frame, i) => {
    read(next, frame, b);
    const k = weights[i]! * (next.x * ox + next.y * oy + next.z * oz + next.w * ow < 0 ? -1 : 1);
    x += next.x * k;
    y += next.y * k;
    z += next.z * k;
    w += next.w * k;
  });
  return out.set(x, y, z, w).normalize();
}

/** 踊りの at 拍めの形を、いまの骨の形へ k だけ混ぜる。hips は、立っているときの腰の骨の場所。upper なら、上半身だけの動きを使う */
export function applyTake(rig: Rig, dance: Dance, at: number, k: number, hips: THREE.Vector3, upper = false) {
  const take = (upper && dance.upper) || dance.take!;
  // 踊りのはじめの拍より前（負）は、そのまま
  const into = at < 0 ? at : at % dance.beats;
  const near = around(take, into);
  // 2 回りめからは、前の回りの終わりの形から移る
  const seam = at >= dance.beats && into < SEAM ? 1 - THREE.MathUtils.smoothstep(into / SEAM, 0, 1) : 0;
  const last = take.frames.at(-1)!;
  take.bones.forEach((name, i) => {
    const bone = rig.bones[name as BoneName];
    if (!bone) return;
    mix(now, near, i);
    if (seam > 0) now.slerp(read(next, last, i), seam);
    bone.quaternion.slerp(now, k);
  });
  spot.set(0, 0, 0);
  near.frames.forEach((frame, i) => spot.addScaledVector(nextSpot.fromArray(frame), near.weights[i]!));
  if (seam > 0) spot.lerp(nextSpot.fromArray(last), seam);
  rig.bones.hips?.position.copy(hips).addScaledVector(spot, (legOf(rig) / TAKE_UNIT) * k);
}

/** 踊りの足が床からこれだけ上がっていたら、入り・抜けで足の置き方を直しはじめる高さと、すっかり直す高さ（メートル） */
const RAISED = [0.03, 0.1] as const;
const LEG_BONES = ["hips", "leftUpperLeg", "leftLowerLeg", "leftFoot", "rightUpperLeg", "rightLowerLeg", "rightFoot"] as const;

/**
 * 踊りへ入る・踊りから抜けるあいだ（k が 0〜1 のあいだ）の、足首を置く場所（左・右の順）と、置く度合い。
 * 骨の向きを混ぜるだけだと、上げた足が、横へ動いているうちに床へ着いてすべる。先に横を寄せて、立つ場所の真上から下ろす。
 * from は、混ぜる前の足首の場所（画面の中）、floor は、混ぜる前の形で腰を下げている分。床についている足は null（混ぜたまま）
 */
export function landing(rig: Rig, dance: Dance, at: number, k: number, hips: THREE.Vector3, from: readonly THREE.Vector3[], floor: number, upper = false): { spots: (THREE.Vector3 | null)[]; weight: number } {
  const bones = Object.fromEntries(LEG_BONES.flatMap((name) => (rig.bones[name] ? [[name, rig.bones[name]]] : []))) as Rig["bones"];
  const kept = Object.values(bones).map((bone) => ({ bone: bone!, q: bone!.quaternion.clone(), p: bone!.position.clone() }));
  applyTake({ ...rig, bones }, dance, at, 1, hips, upper);
  const spots = [bones.leftFoot, bones.rightFoot].map((foot, i) => {
    const start = from[i];
    if (!foot || !start) return null;
    const full = foot.getWorldPosition(new THREE.Vector3());
    const raised = THREE.MathUtils.smoothstep(full.y - start.y + floor, RAISED[0], RAISED[1]);
    if (raised === 0) return null;
    const side = k * THREE.MathUtils.lerp(1, k, raised);
    return new THREE.Vector3(THREE.MathUtils.lerp(start.x, full.x, side), THREE.MathUtils.lerp(start.y, full.y, k), THREE.MathUtils.lerp(start.z, full.z, side));
  });
  for (const { bone, q, p } of kept) {
    bone.quaternion.copy(q);
    bone.position.copy(p);
  }
  return { spots, weight: THREE.MathUtils.smoothstep(1 - k, 0, 0.2) };
}
