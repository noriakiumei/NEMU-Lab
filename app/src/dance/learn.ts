import { CHANNELS, type Channel, type DanceFace, type DancePose, HANDS_TOUCH, heelBob, LEG_CHANNELS, MAX_BEATS, MIN_BEATS, MORE_CHANNELS, PER_BEAT, TOE_CHANNELS } from "./dance";

// 人の踊りの記録（関節の場所の並び）から、踊りを覚える。
// 1. 体の部分ごとの動きの値（dance.ts の CHANNELS）に直す。体の大きさ・立っている場所・向いている方角は、ここで消える
// 2. 動きの強弱から、テンポと拍の位置を推定する（人は、拍で動きを止め、拍と拍のあいだで大きく動くことが多い）
// 3. 拍で区切り、くり返しても継ぎ目が目立たない区間を選んで、終わりをはじめにつなぐ
// 4. 手拍子（両手が開いてから閉じきるところ）を見つけて、ゆっくり開いて速く打つ形に直す。読み取りのふるえで、手をこすり合わせているように見えるのを防ぐ
// どれもこの PC の中で計算する。元のファイルは残さない。

export const JOINTS = [
  "head",
  "leftShoulder", "leftElbow", "leftWrist", "rightShoulder", "rightElbow", "rightWrist",
  "leftHip", "leftKnee", "leftAnkle", "rightHip", "rightKnee", "rightAnkle",
] as const;
export type JointName = (typeof JOINTS)[number];
export type Vec = [number, number, number];
/** 関節の場所（y が上。長さの単位は問わない） */
export interface Skeleton {
  fps: number;
  frames: Record<JointName, Vec>[];
  /** 前（z）が、見ている人のほうだと分かっている（動画）。横を向いて踊るところを、横向きのまま覚える */
  faced?: boolean;
  /** 左右の足の、かかとを上げている角度（ラジアン）。コマごと。読めなかったものは、拍に合わせた上下で代える */
  heels?: readonly (readonly [number, number])[];
  /** 画面の中の、右の手首から左の手首まで（腕の長さ = 1。x は右、y は上）。コマごと。動画だけ */
  hands?: readonly (readonly [number, number])[];
  /** 腰の沈み（脚の長さ = 1）。コマごと。動画だけ（正面からでは、ひざの曲がりが骨の向きに出ないので、画面の中の腰の高さから読む） */
  sink?: readonly number[];
  /** 左右の足の、つま先の向き（ラジアン。プラスで体の左へ。見ている人のほうが 0）。コマごと。動画だけ */
  toes?: readonly (readonly [number, number])[];
}

export interface Learned {
  bpm: number;
  beats: number;
  /** 踊った人の、体の真ん中から肩までの長さ（肩から手首まで = 1） */
  shoulder?: number;
  frames: number[][];
  /** 表情（動きの大きさから決めたもの） */
  faces?: DanceFace[];
  /** 踊りのはじめの拍が、元の記録の何秒目か（動画の音と照らし合わせるのに使う。踊りのファイルには入れない） */
  from: number;
}

/** 覚える値の並び：体・足・腕と、脚の向き、両手の間とかかと */
const NAMES = [...CHANNELS, ...LEG_CHANNELS, ...MORE_CHANNELS, ...TOE_CHANNELS] as const;
/** 動画の奥行きは、両手が近いときにはあてにならない。これ（腕の長さとの比）より小さい前後の差は、ないものとみなす */
const DEPTH_SLACK = 0.35;
/** 動画で、両手の間に足す前後のずれ（画面の中の間との比）。手拍子は、正面から見える左右・上下の動きに、前後の動きが重なっている。右手が手前 */
const DIAGONAL = 0.5;
/** 両手が近いとみなす間（腕の長さとの比）：ここまでは近い、ここからは離れている */
const NEAR = [0.45, 0.8] as const;

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mid = (a: Vec, b: Vec): Vec => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const size = (a: Vec) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec): Vec => {
  const n = size(a) || 1;
  return [a[0] / n, a[1] / n, a[2] / n];
};
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
export const rank = (values: number[], at: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * at))]!;
const median = (values: number[]) => rank(values, 0.5);

/** 前後 half 個の平均（端は、あるところだけで平均する）。2 回かけて、なめらかにする */
function average(values: number[], half: number): number[] {
  const once = (v: number[]) => {
    const sum = [0];
    for (const x of v) sum.push(sum.at(-1)! + x);
    return v.map((_, i) => {
      const from = Math.max(0, i - half);
      const to = Math.min(v.length, i + half + 1);
      return (sum[to]! - sum[from]!) / (to - from);
    });
  };
  return half < 1 ? values : once(once(values));
}

/** 角度の並びを、±π で飛ばない続いた値にする */
function unroll(angles: number[]): number[] {
  let now = angles[0] ?? 0;
  return angles.map((a) => (now += wrap(a - now)));
}

/** テンポを探す範囲（BPM）と、いちばんありそうなテンポ */
const TEMPO: [number, number] = [65, 170];
const TEMPO_CENTER = 112;

/** 体の動きの強さ（関節の速さの合計）。拍で小さくなる */
function effort({ fps, frames }: Skeleton): number[] {
  const parts: JointName[] = ["head", "leftWrist", "rightWrist", "leftAnkle", "rightAnkle", "leftHip", "rightHip"];
  const speed = frames.map((f, i) => {
    const before = frames[Math.max(0, i - 1)]!;
    return parts.reduce((sum, j) => sum + size(sub(f[j], before[j])), 0) * fps;
  });
  const smooth = average(speed, Math.round(fps * 0.03));
  const slow = average(smooth, Math.round(fps * 0.9));
  const level = slow.reduce((a, b) => a + b, 0) / slow.length || 1;
  return smooth.map((v, i) => (v - slow[i]!) / level);
}

/** テンポ（BPM）・はじめの拍の時刻（秒）・拍がどれだけはっきりしているか（0〜1） */
export interface Beat {
  bpm: number;
  first: number;
  sure: number;
}

/** 踊りの動きから、拍を推定する */
export const beatOfMotion = (skeleton: Skeleton, bpm?: number) => findBeat(effort(skeleton), skeleton.fps, bpm);

/** 音の強さを見る間隔（1 秒に何回） */
const SOUND_FPS = 100;

/** 踊りの動画の音から、拍を推定する。音が大きくなった瞬間を拍とみなす */
export function beatOfSound(samples: Float32Array, rate: number, bpm?: number): Beat {
  const hop = Math.round(rate / SOUND_FPS);
  const level: number[] = [];
  // 低い音（キック・ベース）と全体の、両方の立ち上がりを見る
  const low: number[] = [];
  let smooth = 0;
  const pass = 1 - Math.exp((-2 * Math.PI * 150) / rate);
  for (let i = 0; i + hop <= samples.length; i += hop) {
    let all = 0;
    let deep = 0;
    for (let k = i; k < i + hop; k++) {
      smooth += (samples[k]! - smooth) * pass;
      all += samples[k]! ** 2;
      deep += smooth ** 2;
    }
    level.push(Math.log(1 + 100 * Math.sqrt(all / hop)));
    low.push(Math.log(1 + 100 * Math.sqrt(deep / hop)));
  }
  const rise = level.map((v, i) => Math.max(0, v - (level[i - 1] ?? v)) + 1.5 * Math.max(0, low[i]! - (low[i - 1] ?? low[i]!)));
  const near = average(rise, 1);
  const slow = average(near, SOUND_FPS);
  return findBeat(near.map((v, i) => slow[i]! - v), SOUND_FPS, bpm);
}

/**
 * 拍で小さくなる値の並び e から、テンポとはじめの拍を探す。bpm を渡すと、そのテンポで拍の位置だけを探す
 */
function findBeat(e: number[], fps: number, bpm?: number): Beat {
  const n = e.length;
  const same = (lag: number) => {
    if (lag >= n * 0.75) return 0;
    const whole = Math.floor(lag);
    const u = lag - whole;
    let sum = 0;
    for (let i = 0; i + whole + 1 < n; i++) sum += e[i]! * (e[i + whole]! * (1 - u) + e[i + whole + 1]! * u);
    return sum / (n - whole);
  };
  /** テンポ b の波が、動きの強さにどれだけ入っているか（大きさと位相） */
  const wave = (b: number) => {
    let re = 0;
    let im = 0;
    for (let i = 0; i < n; i++) {
      const a = ((Math.PI * 2 * i) / fps) * (b / 60);
      re += e[i]! * Math.cos(a);
      im += e[i]! * Math.sin(a);
    }
    return { size: Math.hypot(re, im), phase: Math.atan2(im, re) };
  };
  let found = bpm ?? 0;
  if (!bpm) {
    let best = -Infinity;
    for (let b = TEMPO[0]; b <= TEMPO[1]; b += 0.5) {
      const lag = (60 / b) * fps;
      const score = (same(lag) + 0.7 * same(lag * 2) + 0.5 * same(lag * 4)) * Math.exp(-0.5 * (Math.log2(b / TEMPO_CENTER) / 0.7) ** 2);
      if (score > best) [best, found] = [score, b];
    }
    // 長い踊りでも拍がずれていかないよう、近くを細かく探す
    const near = found;
    best = -1;
    for (let b = near * 0.98; b <= near * 1.02; b += 0.05) {
      const s = wave(b).size;
      if (s > best) [best, found] = [s, b];
    }
  }
  // 強さがいちばん小さくなるところが拍
  const period = 60 / found;
  const least = (wave(found).phase / (Math.PI * 2) + 0.5) * period;
  const power = same(0) || 1;
  return { bpm: found, first: ((least % period) + period) % period, sure: Math.min(1, Math.max(0, same(period * fps) / power)) };
}

/** 関節の場所を、体の部分ごとの動きの値に直す。beat は 1 拍の長さ（秒） */
export function toChannels({ fps, frames, faced, heels, hands: shown, sink, toes }: Skeleton, beat: number): DancePose[] {
  const arm = median(frames.map((f) => (size(sub(f.leftElbow, f.leftShoulder)) + size(sub(f.leftWrist, f.leftElbow)) + size(sub(f.rightElbow, f.rightShoulder)) + size(sub(f.rightWrist, f.rightElbow))) / 2)) || 1;
  const leg = median(frames.map((f) => (size(sub(f.leftHip, f.leftKnee)) + size(sub(f.leftKnee, f.leftAnkle)) + size(sub(f.rightHip, f.rightKnee)) + size(sub(f.rightKnee, f.rightAnkle))) / 2));
  if (!(leg > 0)) throw new Error("脚の動きが読めませんでした");
  const yaws = unroll(frames.map((f) => {
    const left = sub(f.leftHip, f.rightHip);
    return Math.atan2(-left[2], left[0]);
  }));
  // 立っている場所と方角：前後 2 拍ずつの平均。歩き回る・ぐるりと回るのは、ここで消えて、その場の踊りになる。
  // 見ている人の方向が分かっているときの方角は、そちら（回った回数の分だけ足す）
  const half = Math.round(beat * 2 * fps);
  const facing = average(faced ? average(yaws, half).map((a) => Math.round(a / (2 * Math.PI)) * 2 * Math.PI) : yaws, half);
  const feet = frames.map((f) => mid(f.leftAnkle, f.rightAnkle));
  const spotX = average(feet.map((p) => p[0]), half);
  const spotZ = average(feet.map((p) => p[2]), half);
  const floor = { left: rank(frames.map((f) => f.leftAnkle[1]), 0.05), right: rank(frames.map((f) => f.rightAnkle[1]), 0.05) };
  const hipY = frames.map((f) => mid(f.leftHip, f.rightHip)[1]);
  // まっすぐ立っているときの、低いほうの足首から腰までの高さ。跳んだ高さ・つま先立ちは入れない
  const low = frames.map((f) => Math.min(f.leftAnkle[1], f.rightAnkle[1]));
  const stand = rank(hipY.map((y, i) => y - low[i]!), 0.95);

  const raw = frames.map((f, i): DancePose => {
    const a = facing[i]!;
    const left: Vec = [Math.cos(a), 0, -Math.sin(a)];
    const front: Vec = [Math.sin(a), 0, Math.cos(a)];
    const from = (p: Vec): Vec => [p[0] - spotX[i]!, p[1], p[2] - spotZ[i]!];
    const hip = from(mid(f.leftHip, f.rightHip));
    const hipYaw = yaws[i]!;
    const hipLeft: Vec = [Math.cos(hipYaw), 0, -Math.sin(hipYaw)];
    const hipFront: Vec = [Math.sin(hipYaw), 0, Math.cos(hipYaw)];
    const neck = mid(f.leftShoulder, f.rightShoulder);
    const trunk = sub(neck, mid(f.leftHip, f.rightHip));
    const across = sub(f.leftShoulder, f.rightShoulder);
    // 胸の向き：X は体の左、Y は上、Z は前
    const X = unit(across);
    const up = unit(sub(trunk, X.map((v) => v * dot(trunk, X)) as Vec));
    const Z = cross(X, up);
    const inChest = (v: Vec): Vec => [dot(v, X), dot(v, up), dot(v, Z)];
    const head = inChest(sub(f.head, neck));
    const bone = (to: JointName, start: JointName) => inChest(unit(sub(f[to], f[start])));
    const [lf, rf] = [from(f.leftAnkle), from(f.rightAnkle)];
    // 脚の向きは、腰から見る（X は体の左、Y は上、Z は前）
    const inHips = (v: Vec): Vec => [dot(v, hipLeft), v[1], dot(v, hipFront)];
    const limb = (to: JointName, start: JointName) => inHips(unit(sub(f[to], f[start])));
    const [lt, ls, rt, rs] = [limb("leftKnee", "leftHip"), limb("leftAnkle", "leftKnee"), limb("rightKnee", "rightHip"), limb("rightAnkle", "rightKnee")];
    const [la, lw] = [bone("leftElbow", "leftShoulder"), bone("leftWrist", "leftElbow")];
    const [ra, rw] = [bone("rightElbow", "rightShoulder"), bone("rightWrist", "rightElbow")];
    // 両手の間：右の手首から左の手首まで
    const apart = sub(f.leftWrist, f.rightWrist);
    if (shown?.[i]) [apart[0], apart[1]] = [shown[i]![0] * arm, shown[i]![1] * arm];
    if (faced) {
      const flat = Math.hypot(apart[0], apart[1]);
      // 前後のずれを足すのは、両手が近いときだけ。離れていくにつれて、なくす
      const near = 1 - Math.min(1, Math.max(0, (flat / arm - NEAR[0]) / (NEAR[1] - NEAR[0])));
      apart[2] = Math.sign(apart[2]) * Math.max(0, Math.abs(apart[2]) - DEPTH_SLACK * arm) - DIAGONAL * flat * near;
    }
    const hands = inChest(apart);
    return {
      x: dot(hip, left) / leg,
      z: dot(hip, front) / leg,
      down: sink?.[i] !== undefined ? sink[i]! - (low[i]! - Math.min(floor.left, floor.right)) / leg : (stand + Math.min(floor.left, floor.right) - hipY[i]!) / leg,
      yaw: hipYaw - a,
      pitch: Math.atan2(dot(trunk, hipFront), trunk[1]),
      roll: Math.atan2(dot(trunk, hipLeft), trunk[1]),
      twist: wrap(Math.atan2(-across[2], across[0]) - hipYaw),
      headPitch: Math.atan2(head[2], head[1]),
      headRoll: Math.atan2(head[0], head[1]),
      leftFootZ: dot(lf, front) / leg,
      leftFootX: dot(lf, left) / leg,
      leftFootY: (f.leftAnkle[1] - floor.left) / leg,
      rightFootZ: dot(rf, front) / leg,
      rightFootX: dot(rf, left) / leg,
      rightFootY: (f.rightAnkle[1] - floor.right) / leg,
      leftArmX: la[0], leftArmY: la[1], leftArmZ: la[2], leftForeX: lw[0], leftForeY: lw[1], leftForeZ: lw[2],
      rightArmX: ra[0], rightArmY: ra[1], rightArmZ: ra[2], rightForeX: rw[0], rightForeY: rw[1], rightForeZ: rw[2],
      leftThighX: lt[0], leftThighY: lt[1], leftThighZ: lt[2], leftShinX: ls[0], leftShinY: ls[1], leftShinZ: ls[2],
      rightThighX: rt[0], rightThighY: rt[1], rightThighZ: rt[2], rightShinX: rs[0], rightShinY: rs[1], rightShinZ: rs[2],
      hipTilt: Math.atan2(f.leftHip[1] - f.rightHip[1], Math.hypot(f.leftHip[0] - f.rightHip[0], f.leftHip[2] - f.rightHip[2])),
      handsX: hands[0] / arm, handsY: hands[1] / arm, handsZ: hands[2] / arm,
      leftHeel: heels?.[i]?.[0] ?? 0, rightHeel: heels?.[i]?.[1] ?? 0,
      // つま先の向きが読めなかった踊りは、腰と同じ向き（あとで、この 2 つは捨てる）
      leftToe: toes?.[i] ? wrap(toes[i]![0] - a) : hipYaw - a, rightToe: toes?.[i] ? wrap(toes[i]![1] - a) : hipYaw - a,
    };
  });
  // ふだんの形（まん中の値）からのずれにする。体つきや、カメラの傾きのくせも消える
  const centered: Channel[] = ["x", "z", "pitch", "roll", "headPitch", "headRoll", "leftFootZ", "leftFootX", "rightFootZ", "rightFootX"];
  for (const c of centered) {
    const usual = median(raw.map((p) => p[c]));
    for (const p of raw) p[c] -= usual;
  }
  // 細かいふるえを消す
  for (const c of NAMES) average(raw.map((p) => p[c]!), Math.round(fps * 0.025)).forEach((v, i) => (raw[i]![c] = v));
  // 低いほうの足は、床につけたままにする。左右の足の高さを別々にならすと、乗る足が入れかわる所で、両足が少し浮く。
  // 浮くと、踊るときに「跳んでいる」とみなされて腰が止まり、ついているはずの足がすべる。跳んだ高さ（両足が離れたぶん）は残す
  const base = Math.min(floor.left, floor.right);
  const leap = average(low.map((y) => (y - base) / leg), Math.round(fps * 0.025));
  raw.forEach((p, i) => {
    const over = Math.min(p.leftFootY, p.rightFootY) - Math.max(0, leap[i]!);
    if (over > 0) [p.leftFootY, p.rightFootY] = [p.leftFootY - over, p.rightFootY - over];
  });
  return raw;
}

/** 表情を替える区切り（拍）と、区切りの中で、目を細めて笑い始める拍。終わりの大きな笑顔の長さ（拍） */
const PHRASE = 8;
const SMILE_FROM = 2;
const LAUGH = 3;

/**
 * 踊りの表情を、動きの大きさから決める：ふだんは口を開けた笑顔。腕がよく動く区切り（8 拍）は、少し踊ってから目を細めて笑う。終わりは、大きく笑う。
 * 動画の顔は小さくて読めないので、踊る人がよくする替え方にする。替えるのは、8 拍に 1〜2 回まで（次々に替わると、落ち着かない）
 */
export function facesOf(frames: readonly (readonly number[])[]): DanceFace[] {
  const beats = frames.length / PER_BEAT;
  const arms = [CHANNELS.indexOf("leftArmX"), CHANNELS.indexOf("rightForeZ")] as const;
  const moved = Array.from({ length: Math.floor(beats / PHRASE) }, (_, p) => {
    let sum = 0;
    for (let k = p * PHRASE * PER_BEAT + 1; k < (p + 1) * PHRASE * PER_BEAT; k++) for (let c = arms[0]; c <= arms[1]; c++) sum += Math.abs(frames[k]![c]! - frames[k - 1]![c]!);
    return sum;
  });
  const usual = median(moved);
  const open: DanceFace = { at: 0, expression: "", mouth: { vowel: "i", level: 2 } };
  const faces: DanceFace[] = [open];
  moved.forEach((m, p) => {
    // はじめの区切りは、ふだんの顔から始める。動きが同じくらいの踊りは、1 つおきに笑う
    const smile = moved.length > 1 && p > 0 && (m > usual || (m === usual && p % 2 === 1));
    if (p > 0 && faces.at(-1)!.expression !== "") faces.push({ ...open, at: p * PHRASE });
    if (smile) faces.push({ at: p * PHRASE + SMILE_FROM, expression: "happy", mouth: { vowel: "e", level: 2 } });
  });
  if (beats >= PHRASE * 2) faces.push({ at: beats - LAUGH, expression: "laugh" });
  return faces;
}

/** 手拍子の見分け方と形（長さは腕の長さ = 1、時間は拍） */
const CLAP = {
  /** 両手の間がこれより近く、その前にこれだけ開いていたら、手を打った */
  close: 0.25,
  open: 0.08,
  /** 続けて打つ間隔のいちばん短いもの */
  apart: 0.4,
  /** 打つ前に開く大きさの下限と上限。読み取りでは小さく出るので、見て分かる大きさにする */
  least: 0.55,
  most: 0.8,
} as const;

/** 両手の間の長さの並び（1 拍を PER_BEAT に区切ったもの）から、手を打った区切りを探す：開いてから、閉じきったところ */
export function findClaps(gap: readonly number[]): number[] {
  const found: number[] = [];
  let from = 0;
  for (let k = 1; k < gap.length; k++) {
    const g = gap[k]!;
    if (g >= CLAP.close || g > gap[k - 1]! || g > (gap[k + 1] ?? g)) continue;
    if (k - (found.at(-1) ?? -Infinity) < CLAP.apart * PER_BEAT) continue;
    // 前に打ってから（なければ 1 拍半前から）、いちばん開いたところ
    const peak = Math.max(...gap.slice(Math.max(from, k - Math.round(1.5 * PER_BEAT)), k));
    if (peak - g < CLAP.open) continue;
    found.push(k);
    from = k;
  }
  return found;
}

/** 続けて打つ手拍子の見分け方（長さは腕の長さ = 1、時間は拍） */
const TRAIN = {
  /** 両手の間が、前後半拍のまん中の値でこれより近いままの所を、手拍子を続けている所の候補にする */
  near: 0.55,
  /** 候補の長さの下限と、その中で、打つ場所に合っている手拍子が、いくつ見つかっていればよいか */
  beats: 3,
  found: 2,
  /** 打つ所と、そのまん中との、間の差の下限 */
  contrast: 0.05,
  /** 打つ間隔の候補（拍） */
  every: [1, 2],
  /** 短い間隔の合い方が、長い間隔のこの割合より上なら、短いほうにする */
  rather: 0.4,
} as const;

/**
 * 手拍子を続けている所では、打つたびに拍に合わせて並べ直す。found は、1 つずつ見つけた手拍子（findClaps）。
 * 動画の読み取りでは、速い手拍子の半分ほどを見落とし、時刻も前後にずれる。人は同じ間隔で打つので、
 * 両手が近いままの所で、同じ間隔の並びがいちばんよく合う場所を探して、そこに並べる
 */
export function clapTrains(gap: readonly number[], found: readonly number[]): number[] {
  const half = PER_BEAT / 2;
  const near = gap.map((_, k) => median(gap.slice(Math.max(0, k - half), k + half + 1)) < TRAIN.near);
  const out = [...found];
  for (let from = 0; from < gap.length; from++) {
    if (!near[from]) continue;
    let to = from;
    while (near[to + 1]) to++;
    const span = [from, to] as const;
    from = to;
    if (span[1] - span[0] < TRAIN.beats * PER_BEAT) continue;
    const closest = (k: number) => Math.min(gap[k - 1] ?? Infinity, gap[k]!, gap[k + 1] ?? Infinity);
    type Fit = { score: number; teeth: number[] };
    let best = null as Fit | null;
    for (const beats of TRAIN.every) {
      const every = beats * PER_BEAT;
      let now = null as Fit | null;
      // はじめに打つ前には、開く間が要る
      for (let first = span[0] + every / 2; first < span[0] + every * 1.5; first++) {
        const teeth: number[] = [];
        for (let k = first; k <= span[1]; k += every) teeth.push(k);
        if (teeth.length < TRAIN.beats) continue;
        const between = teeth.slice(0, -1).map((k) => gap[k + every / 2]!);
        const score = between.reduce((a, b) => a + b, 0) / between.length - teeth.reduce((a, k) => a + (closest(k) + gap[k]!) / 2, 0) / teeth.length;
        if (!now || score > now.score) now = { score, teeth };
      }
      // 短い間隔でも同じくらい合うなら、短いほう（1 拍おきの手拍子は、2 拍おきの並びにもよく合う）
      if (now && (!best || now.score > best.score / TRAIN.rather)) best = now;
    }
    if (!best || best.score < TRAIN.contrast) continue;
    const { teeth } = best;
    if (found.filter((k) => teeth.some((t) => Math.abs(t - k) <= 1)).length < TRAIN.found) continue;
    const kept = out.filter((k) => k < span[0] || k > span[1]);
    out.length = 0;
    out.push(...kept, ...teeth);
  }
  return out.sort((a, b) => a - b);
}

/** 開いて打つまでの、間の大きさ（0〜1）。u は、開き始め（0）から打つ（1）まで。3 分の 2 かけてゆっくり開き、残りで速く打つ */
const swing = (u: number) => (u < 0.65 ? Math.sin((u / 0.65) * (Math.PI / 2)) ** 1.2 : Math.cos(((u - 0.65) / 0.35) * (Math.PI / 2)) ** 0.8);

/**
 * 手拍子のところの「両手の間」を、ゆっくり開いて速く打つ形に直す。rows の at・at+1・at+2 番めが、両手の間（handsX・Y・Z）。
 * 手を打った区切りを返す
 */
export function shapeClaps(rows: number[][], at: number): number[] {
  const read = (k: number): Vec => [rows[k]![at]!, rows[k]![at + 1]!, rows[k]![at + 2]!];
  const write = (k: number, v: Vec) => v.forEach((x, a) => (rows[k]![at + a] = Math.round(x * 1000) / 1000));
  const gap = rows.map((_, k) => size(read(k)));
  const strikes = clapTrains(gap, findClaps(gap));
  strikes.forEach((k, i) => {
    const from = Math.max(strikes[i - 1] ?? 0, k - PER_BEAT, 0);
    // 開く大きさと向き：打つ前に、いちばん開いたところ
    let top = k;
    for (let j = from + 1; j < k; j++) if (gap[j]! > gap[top]!) top = j;
    const open = Math.min(CLAP.most, Math.max(CLAP.least, gap[top]!));
    const way = unit(gap[top]! > 0.08 ? read(top) : [1, 0.2, -DIAGONAL]);
    let before = gap[from]!;
    for (let j = from + 1; j <= k; j++) {
      const u = (j - from) / (k - from);
      // 読んだ動きのほうが開いていれば、そのまま（広げた腕から打ちに来る）。開ききるまでは、いちど開いた手を閉じない（こすり合わせて見える）
      const want = j === k ? HANDS_TOUCH : Math.max(open * swing(u), u < 0.65 ? Math.min(before, open) : 0);
      if (j === k || gap[j]! < want) {
        write(j, way.map((x) => x * want) as Vec);
        gap[j] = want;
      }
      before = gap[j]!;
    }
    // 打ったあとは、ゆっくり開く
    [0.25, 0.5].forEach((part, m) => {
      const j = k + 1 + m;
      if (j >= rows.length || gap[j]! <= open * part) return;
      write(j, read(j).map((x) => (x * open * part) / gap[j]!) as Vec);
      gap[j] = open * part;
    });
  });
  return strikes;
}

/** 踊りとして覚える長さの候補（拍） */
const LENGTHS = [64, 48, 32, 24, 16, 8].filter((n) => n <= MAX_BEATS && n >= MIN_BEATS);
/** 終わりをはじめにつなぐ長さ（拍） */
const SEAM = 1;

/** 踊りを覚える。beat は、拍が分かっているとき（音から推定した・使う人がテンポを入れた）に渡す。なければ動きから推定する */
export function learnDance(skeleton: Skeleton, beat: Beat = beatOfMotion(skeleton)): Learned {
  const { fps, frames } = skeleton;
  if (frames.length < fps * 4) throw new Error("踊りが短すぎます。8 拍（5 秒くらい）より長いものを選んでください");
  const period = 60 / beat.bpm;
  const poses = toChannels(skeleton, period);
  const total = Math.floor(((frames.length - 1) / fps - beat.first) / period);
  // 曲の一部をちょうど切り取った動画（8 拍の倍数に、あと 1 拍ほど足りない）は、終わりの形を伸ばして、はじめから全部を覚える
  const length = LENGTHS.find((n) => n <= total + 1);
  if (!length) throw new Error("踊りが短すぎます。8 拍（5 秒くらい）より長いものを選んでください");
  /** はじめの拍から数えた、s 区切りめの形 */
  const at = (s: number): number[] => {
    const t = (beat.first + (s / PER_BEAT) * period) * fps;
    const i = Math.min(poses.length - 1, Math.floor(t));
    const j = Math.min(poses.length - 1, i + 1);
    return NAMES.map((c) => poses[i]![c]! + (poses[j]![c]! - poses[i]![c]!) * (t - i));
  };
  const all = Array.from({ length: Math.max(total, length) * PER_BEAT + 1 }, (_, s) => at(s));
  const apart = (a: number[], b: number[]) => a.reduce((sum, v, k) => sum + (v - b[k]!) ** 2, 0);
  // 終わりとはじめの形が近く、よく動いている区間を選ぶ
  let start = length + SEAM <= total ? SEAM : 0;
  let best = Infinity;
  for (let s = SEAM; s + length <= total; s++) {
    const from = s * PER_BEAT;
    const to = (s + length) * PER_BEAT;
    let seam = 0;
    for (let k = -PER_BEAT * SEAM; k <= 0; k++) seam += apart(all[from + k]!, all[to + k]!) / (PER_BEAT * SEAM + 1);
    let moved = 0;
    for (let k = from; k < to; k++) moved += Math.sqrt(apart(all[k]!, all[k + 1]!));
    const score = seam - (moved / length) * 0.5;
    if (score < best) [best, start] = [score, s];
  }
  const out: number[][] = [];
  for (let k = 0; k < length * PER_BEAT; k++) {
    const now = all[start * PER_BEAT + k]!;
    const u = (k - (length - SEAM) * PER_BEAT) / (SEAM * PER_BEAT);
    const w = u <= 0 ? 0 : u * u * (3 - 2 * u);
    const lead = w > 0 ? all[Math.max(0, start * PER_BEAT + k - length * PER_BEAT)]! : now;
    out.push(now.map((v, c) => Math.round(Math.min(2, Math.max(-2, v + (lead[c]! - v) * w)) * 1000) / 1000));
  }
  shapeClaps(out, NAMES.indexOf("handsX"));
  // かかとが読めなかった踊りは、拍に合わせて上下させる
  if (!skeleton.heels) for (const side of ["leftHeel", "rightHeel"] as const) out.forEach((row, k) => (row[NAMES.indexOf(side)] = Math.round(heelBob(k / PER_BEAT) * 1000) / 1000));
  // つま先の向きが読めなかった踊りには、入れない（腰と同じ向きになる）
  if (!skeleton.toes) for (const row of out) row.length = NAMES.length - TOE_CHANNELS.length;
  // 肩幅と腕の長さの比。両手を合わせる所を、体つきの違うモデルでも合わせるのに使う
  const across = median(frames.map((f) => size(sub(f.leftShoulder, f.rightShoulder)) / 2));
  const arm = median(frames.map((f) => (size(sub(f.leftElbow, f.leftShoulder)) + size(sub(f.leftWrist, f.leftElbow)) + size(sub(f.rightElbow, f.rightShoulder)) + size(sub(f.rightWrist, f.rightElbow))) / 2));
  const shoulder = arm > 0 ? Math.round(Math.min(0.7, Math.max(0.15, across / arm)) * 1000) / 1000 : undefined;
  return { bpm: Math.round(beat.bpm * 10) / 10, beats: length, ...(shoulder ? { shoulder } : {}), frames: out, faces: facesOf(out), from: beat.first + start * period };
}
