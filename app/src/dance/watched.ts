import { CHANNELS, type Dance, type DancePose, PER_BEAT } from "./dance";

// 動画を見て、形を作り直した踊り（Issue 141）。動画は取り込まず、拍ごとの形（どこに手があり、どう傾いているか）を書いてある。
// 手の場所から腕の向きを計算して、覚えた踊り（dance.ts）と同じ形にする。直すときは、下の形と拍を変える。
//
// 向きは、どれも踊る人（ネム）の体の左がプラス。画面では、体の左が右側に見える。

/** 手の場所。両肩の真ん中から [自分の側の外へ, 上へ, 前へ]。腕の長さ = 1。外がマイナスなら、体の真ん中を越えて反対の側 */
type Hand = readonly [number, number, number];
/** 足を動かした先 [体の左へ, 前へ, 上へ]。脚の長さ = 1 */
type Foot = readonly [number, number, number];

interface Shape {
  left: Hand;
  right: Hand;
  leftFoot?: Foot;
  rightFoot?: Foot;
  /** 腰：体の左へ・下へ、向き（体の左へ） */
  x?: number;
  down?: number;
  yaw?: number;
  /** 上半身：前へ・体の左へ傾く、胸の向き */
  pitch?: number;
  roll?: number;
  twist?: number;
  headPitch?: number;
  headRoll?: number;
  /** 両足で跳ぶ高さ */
  hop?: number;
}
/** 何拍めに、どの形になっているか。あいだは、なめらかにつなぐ */
type Key = readonly [beat: number, shape: Shape];

/** 両肩の真ん中から肩まで（腕の長さとの比） */
const SHOULDER = 0.33;
const STAY: Foot = [0, 0, 0];

type Flat = Record<Exclude<keyof Shape, "left" | "right" | "leftFoot" | "rightFoot"> | `${"left" | "right"}${"Hand" | "Foot"}${0 | 1 | 2}`, number>;

function flat(s: Shape): Flat {
  const out: Record<string, number> = {};
  for (const name of ["x", "down", "yaw", "pitch", "roll", "twist", "headPitch", "headRoll", "hop"] as const) out[name] = s[name] ?? 0;
  for (const side of ["left", "right"] as const) {
    s[side].forEach((v, i) => (out[`${side}Hand${i}`] = v));
    (s[`${side}Foot`] ?? STAY).forEach((v, i) => (out[`${side}Foot${i}`] = v));
  }
  return out as Flat;
}

/** 肩から手までを、同じ長さの上腕と前腕でつなぐ。ひじは、下と外へ逃がす */
function arm(hand: Hand): { upper: Hand; fore: Hand } {
  let to = [hand[0] - SHOULDER, hand[1], hand[2]];
  const far = Math.hypot(...to) || 1e-6;
  // 届かないところ・肩に近すぎるところは、向きを変えずに直す
  const d = Math.min(0.985, Math.max(0.2, far));
  to = to.map((v) => (v * d) / far);
  const along = to.map((v) => v / d);
  const hint = [0.55, -1, -0.15];
  const on = hint.reduce((sum, v, i) => sum + v * along[i]!, 0);
  const across = hint.map((v, i) => v - on * along[i]!);
  const size = Math.hypot(...across) || 1;
  const bend = Math.sqrt(0.25 - (d * d) / 4);
  const elbow = to.map((v, i) => v / 2 + (across[i]! / size) * bend);
  return { upper: elbow.map((v) => v * 2) as unknown as Hand, fore: to.map((v, i) => (v - elbow[i]!) * 2) as unknown as Hand };
}

function pose(f: Flat): DancePose {
  const l = arm([f.leftHand0, f.leftHand1, f.leftHand2]);
  const r = arm([f.rightHand0, f.rightHand1, f.rightHand2]);
  return {
    x: f.x, z: 0, down: f.down - f.hop, yaw: f.yaw, pitch: f.pitch, roll: f.roll, twist: f.twist, headPitch: f.headPitch, headRoll: f.headRoll,
    leftFootX: f.leftFoot0, leftFootZ: f.leftFoot1, leftFootY: f.leftFoot2 + f.hop,
    rightFootX: f.rightFoot0, rightFootZ: f.rightFoot1, rightFootY: f.rightFoot2 + f.hop,
    leftArmX: l.upper[0], leftArmY: l.upper[1], leftArmZ: l.upper[2], leftForeX: l.fore[0], leftForeY: l.fore[1], leftForeZ: l.fore[2],
    rightArmX: -r.upper[0], rightArmY: r.upper[1], rightArmZ: r.upper[2], rightForeX: -r.fore[0], rightForeY: r.fore[1], rightForeZ: r.fore[2],
  };
}

/** 拍ごとの形をつないで、踊りにする。終わりは、はじめの形へつながる */
function dance(id: string, name: string, bpm: number, beats: number, source: string, keys: readonly Key[], hands?: Dance["hands"]): Dance {
  const shapes = keys.map(([beat, s]) => ({ beat, s: flat(s) }));
  const frames = Array.from({ length: beats * PER_BEAT }, (_, i) => {
    const at = i / PER_BEAT;
    const next = shapes.findIndex((k) => k.beat > at);
    const b = next < 0 ? { beat: shapes[0]!.beat + beats, s: shapes[0]!.s } : shapes[next]!;
    const a = next === 0 ? { beat: shapes.at(-1)!.beat - beats, s: shapes.at(-1)!.s } : shapes.at(next < 0 ? -1 : next - 1)!;
    const u = (at - a.beat) / (b.beat - a.beat);
    const w = u * u * (3 - 2 * u);
    const now = Object.fromEntries(Object.entries(a.s).map(([k, v]) => [k, v + (b.s[k as keyof Flat] - v) * w])) as Flat;
    const p = pose(now);
    return CHANNELS.map((c) => Math.round(p[c] * 1000) / 1000);
  });
  return { version: 1, id, name, ...(hands ? { hands } : {}), songs: [], bpm, beats, source, frames };
}

/** 左右を入れ替えた形 */
function mirror(s: Shape): Shape {
  const foot = (f?: Foot): Foot => (f ? [-f[0], f[1], f[2]] : STAY);
  return { ...s, left: s.right, right: s.left, leftFoot: foot(s.rightFoot), rightFoot: foot(s.leftFoot), x: -(s.x ?? 0), yaw: -(s.yaw ?? 0), roll: -(s.roll ?? 0), twist: -(s.twist ?? 0), headRoll: -(s.headRoll ?? 0) };
}
/** 同じ形のくり返し。keys を、every 拍ごとに times 回並べる */
const repeat = (keys: readonly Key[], every: number, times: number): Key[] => Array.from({ length: times }, (_, n) => keys.map(([b, s]): Key => [b + n * every, s])).flat();

// ---- 「心予報」のショート 3 本（どれも同じ振り付けを、ちがう人が踊る。約 144 BPM、1 つ 8 拍） ----

const FORECAST = "動画を見て作り直した：Eve「心予報」のショート（youtube.com/shorts の _jQ7qaEYxKI・EOWchQ12G4Y・qX7vsDXaL_Q）。振り付けは動画を作った人のもの。自分の PC で使うだけにし、配らない";

const palmsOpen: Shape = { left: [0.72, 0.12, 0.38], right: [0.72, 0.12, 0.38], headPitch: -0.05 };
const palmsShut: Shape = { left: [0.19, -0.08, 0.6], right: [0.19, -0.08, 0.6], down: 0.02 };
const palmsCheek: Shape = { left: [0.46, -0.04, 0.44], right: [0.46, -0.04, 0.44], down: 0.1, headRoll: 0.12, headPitch: 0.06 };

const fingersCheek: Shape = { left: [0.52, 0.02, 0.42], right: [0.52, 0.02, 0.42], down: 0, hop: 0.03 };
/** 人差し指を外へ。体の左の手が高い */
const fingersOut: Shape = { left: [0.95, 0.22, 0.25], right: [0.85, -0.14, 0.32], x: -0.1, roll: -0.14, headRoll: 0.12, yaw: 0.08, down: 0.05 };
const fingersMid: Shape = { left: [0.84, 0.02, 0.32], right: [0.84, 0.02, 0.32], down: 0.03 };

/** 体の右、頭の高さで手をたたく */
const clapShut: Shape = { left: [-0.62, 0.3, 0.52], right: [0.7, 0.34, 0.5], yaw: -0.18, twist: -0.2, down: 0.05, roll: 0.06, headRoll: 0.06 };
const clapOpen: Shape = { left: [-0.42, 0.46, 0.5], right: [0.92, 0.22, 0.42], yaw: -0.18, twist: -0.2, down: 0, roll: 0.04 };

const fistsChest: Shape = { left: [0.26, -0.3, 0.5], right: [0.26, -0.3, 0.5], down: 0.05 };
const fingerHearts: Shape = { left: [0.54, -0.04, 0.44], right: [0.54, -0.04, 0.44], headPitch: 0.06 };
const heart: Shape = { left: [0.23, -0.24, 0.58], right: [0.23, -0.24, 0.58], headRoll: -0.18, x: -0.04, roll: -0.04, down: 0.03 };
const handsDown: Shape = { left: [0.1, -0.58, 0.52], right: [0.1, -0.58, 0.52], down: 0.12, headPitch: 0.14 };
const armsWide: Shape = { left: [0.95, 0.62, 0.1], right: [0.95, 0.72, 0.1], down: 0, headPitch: -0.08, roll: 0.05 };
const ring: Shape = { left: [0.5, 0.84, 0.16], right: [0.5, 0.84, 0.16], x: -0.08, roll: 0.24, headRoll: 0.12, down: 0.03 };

const hug: Shape = { left: [-0.3, -0.22, 0.42], right: [-0.3, -0.3, 0.5], x: 0.1, roll: 0.12, headRoll: 0.14, headPitch: 0.1, down: 0.04 };
const flung: Shape = { left: [1.12, 0.36, 0.12], right: [1.12, 0.36, 0.12], headPitch: -0.12, pitch: -0.05, hop: 0.03 };

const forecast = [
  dance("watched-palms", "手をひらいて合わせる", 144, 8, FORECAST, [
    [0, palmsOpen], [0.5, palmsShut], [1, palmsOpen], [1.5, palmsShut], [2, palmsOpen], [2.5, palmsShut], [3, palmsOpen], [3.5, palmsShut],
    [4, palmsCheek], [4.5, palmsShut], [5, palmsOpen], [5.5, palmsShut], [6, palmsCheek], [6.5, palmsShut], [7, mirror(palmsCheek)], [7.5, palmsShut],
  ]),
  dance("watched-fingers", "両手の人差し指", 144, 8, FORECAST, [
    [0, fingersCheek], [0.5, fingersMid], [1, fingersOut], [1.5, fingersMid], [2, fingersCheek], [2.5, fingersMid], [3, mirror(fingersOut)], [3.5, fingersMid],
    [4, fingersCheek], [4.5, fingersMid], [5, fingersOut], [5.5, fingersMid], [6, fingersCheek], [6.5, mirror(fingersOut)], [7, fingersOut], [7.5, mirror(fingersOut)],
  ], "point"),
  dance("watched-claps", "顔の横で手をたたく", 144, 8, FORECAST, repeat([[0, clapShut], [0.5, clapOpen]], 1, 8)),
  dance("watched-heart", "ハートから頭の上の輪", 144, 8, FORECAST, [
    [0, fistsChest], [0.5, fingerHearts], [1.5, fingerHearts], [2, fistsChest], [2.6, heart], [3.7, heart], [4.2, handsDown], [5, armsWide], [5.5, ring], [6.2, { ...ring, down: 0.08, roll: 0.28 }], [7, ring],
  ]),
  dance("watched-hug", "抱きしめて両手を広げる", 144, 8, FORECAST, [
    [0, hug], [1, mirror(hug)], [2, hug], [3, mirror(hug)], [4, hug], [4.6, { ...hug, x: 0, roll: 0, down: 0.12 }], [5.4, flung], [6.6, { ...flung, hop: 0, down: 0.03 }],
  ]),
];

// ---- 「快晴」（約 169 BPM） ----

const CLEAR = "動画を見て作り直した：Orangestar「快晴」（youtube.com/watch?v=BwGpXK3W6tE）。振り付けは動画を作った人のもの。自分の PC で使うだけにし、配らない";

/** 体の右の足を横へ出し、腕は下 */
const stepOut: Shape = { left: [0.5, -0.78, 0.3], right: [0.62, -0.74, 0.28], rightFoot: [-0.2, 0, 0], x: -0.05, roll: 0.05, down: 0.05 };
/** 足をそろえ、両腕を体の右へ流す */
const armsFlow: Shape = { left: [-0.02, -0.28, 0.58], right: [0.98, -0.2, 0.36], leftFoot: [0, 0, 0.05], x: -0.03, yaw: -0.1, twist: -0.12, headRoll: -0.08, down: 0.01 };

const wide: Shape = { left: [0.95, -0.18, 0.42], right: [0.95, -0.18, 0.42], headPitch: -0.06, down: 0 };
const crossed: Shape = { left: [-0.3, -0.14, 0.6], right: [-0.26, -0.28, 0.72], down: 0.1, headPitch: 0.08, headRoll: 0.1, yaw: 0.08 };

/** 体の左の手をヘッドホンに当て、足を開いて立つ */
const listening = (right: Hand, x: number): Shape => ({ left: [0.58, 0.4, 0.1], right, leftFoot: [0.12, 0, 0], rightFoot: [-0.12, 0, 0], x, down: 0.05, roll: -x * 0.8, headRoll: x * 1.6 });

/** ギターを弾くまね。体の左の手はネック、右の手で弾く */
const strum = (up: number, more: Shape | object = {}): Shape => ({ left: [0.86, -0.1, 0.46], right: [up > 0 ? 0.02 : 0.42, up > 0 ? -0.3 : -0.66, 0.52], leftFoot: [0.1, 0, 0], rightFoot: [-0.1, 0, 0], down: 0.05, headPitch: 0.06, ...more });

const hopArms: Shape = { left: [0.72, -0.72, 0.16], right: [0.72, -0.72, 0.16] };

const clear = [
  dance("watched-steps", "左右にステップして腕を流す", 169.3, 8, CLEAR, repeat([[0, stepOut], [1.2, armsFlow], [2, mirror(stepOut)], [3.2, mirror(armsFlow)]], 4, 2)),
  dance("watched-cross", "両手を広げて胸で交差", 169.3, 8, CLEAR, repeat([[0, crossed], [0.8, wide], [1.3, { ...wide, left: [0.98, -0.1, 0.38], right: [0.98, -0.1, 0.38] }], [2, mirror(crossed)], [2.8, wide], [3.3, { ...wide, left: [0.98, -0.1, 0.38], right: [0.98, -0.1, 0.38] }]], 4, 2)),
  dance("watched-listen", "ヘッドホンに手を当てて揺れる", 169.3, 8, CLEAR, repeat([[0, listening([0.3, -0.72, 0.5], 0.06)], [1, listening([0.12, -0.42, 0.56], -0.02)], [1.5, listening([0.88, -0.4, 0.34], -0.06)]], 2, 4)),
  dance("watched-guitar", "ギターを弾くまね", 169.3, 8, CLEAR, repeat([[0, strum(1)], [0.5, strum(-1)], [1, strum(1, { x: 0.03 })], [1.5, strum(-1, { roll: -0.1, x: 0.05 })], [2, strum(1, { roll: -0.14, x: 0.07, down: 0.1, headRoll: -0.08 })], [2.5, strum(-1, { roll: -0.12, x: 0.05, down: 0.08 })], [3, strum(1, { x: 0.02 })], [3.5, strum(-1)]], 4, 2), "grip"),
  dance("watched-hops", "両足で小さく跳ねる", 169.3, 8, CLEAR, repeat([[0, { ...hopArms, down: 0.07 }], [0.5, { ...hopArms, left: [0.8, -0.64, 0.16], right: [0.8, -0.64, 0.16], hop: 0.11, x: 0.02 }], [1, { ...hopArms, down: 0.07 }], [1.5, { ...hopArms, left: [0.8, -0.64, 0.16], right: [0.8, -0.64, 0.16], hop: 0.11, x: -0.02 }]], 2, 4)),
];

/** 「心予報」のショートから分けた踊りと、「快晴」から分けた踊り */
export const watchedDances: Dance[] = [...forecast, ...clear];
