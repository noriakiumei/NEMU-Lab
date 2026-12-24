import { CHANNELS, type Channel, type DancePose, LEG_CHANNELS, MAX_BEATS, MIN_BEATS, PER_BEAT } from "./dance";

// 人の踊りの記録（関節の場所の並び）から、踊りを覚える。
// 1. 体の部分ごとの動きの値（dance.ts の CHANNELS）に直す。体の大きさ・立っている場所・向いている方角は、ここで消える
// 2. 動きの強弱から、テンポと拍の位置を推定する（人は、拍で動きを止め、拍と拍のあいだで大きく動くことが多い）
// 3. 拍で区切り、くり返しても継ぎ目が目立たない区間を選んで、終わりをはじめにつなぐ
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
}

export interface Learned {
  bpm: number;
  beats: number;
  /** 踊った人の、体の真ん中から肩までの長さ（肩から手首まで = 1） */
  shoulder?: number;
  frames: number[][];
}

/** 覚える値の並び：体・足・腕と、脚の向き */
const NAMES = [...CHANNELS, ...LEG_CHANNELS] as const;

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
export function toChannels({ fps, frames, faced }: Skeleton, beat: number): DancePose[] {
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
  const stand = rank(hipY, 0.95);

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
    return {
      x: dot(hip, left) / leg,
      z: dot(hip, front) / leg,
      down: (stand - hipY[i]!) / leg,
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
  return raw;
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
  // 肩幅と腕の長さの比。両手を合わせる所を、体つきの違うモデルでも合わせるのに使う
  const across = median(frames.map((f) => size(sub(f.leftShoulder, f.rightShoulder)) / 2));
  const arm = median(frames.map((f) => (size(sub(f.leftElbow, f.leftShoulder)) + size(sub(f.leftWrist, f.leftElbow)) + size(sub(f.rightElbow, f.rightShoulder)) + size(sub(f.rightWrist, f.rightElbow))) / 2));
  const shoulder = arm > 0 ? Math.round(Math.min(0.7, Math.max(0.15, across / arm)) * 1000) / 1000 : undefined;
  return { bpm: Math.round(beat.bpm * 10) / 10, beats: length, ...(shoulder ? { shoulder } : {}), frames: out };
}
