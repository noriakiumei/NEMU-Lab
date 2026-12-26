import { chance } from "./human-beat";
import { addRotation, type Pose } from "./motion";

// 生きている体が、何もしていないあいだも続けている動き：呼吸・まばたき・目の小さな動き・くり返すしぐさの打ち方。
//
// 機械の動きに見えるわけは、決まった周期の波（Math.sin）をそのままくり返すこと。人の動きは、
// - 1 回ごとに、長さと大きさが少し違う（呼吸・まばたき・つま先のトントン）
// - 行きと帰りの速さが違う（吸うより吐くほうが長く、吐ききって一息つく。まぶたは速く閉じて、ゆっくり開く）
// - いっしょに動くところも、少しずつ遅れてついてくる（胸 → 肩 → 頭）
// 呼吸と目の動きは時刻だけから決まる（乱数を持たない）ので、コマの間隔が変わっても、時刻が飛んでも、体は飛ばない。

/** 呼吸 1 回の、ふつうの長さ（秒）。人が静かに立っているときの、1 分に 16 回ほど */
export const BREATH_TIME = 3.7;
/** 呼吸の割り振り：吸い終わり・吐き終わり（1 回を 1 として）。残りは、次に吸うまでの間 */
const BREATH_IN = 0.4;
const BREATH_OUT = 0.88;
/** 肩と頭が、胸に遅れる時間（秒） */
const SHOULDER_LAG = 0.14;
const HEAD_LAG = 0.22;

/** 0〜1 を、動き始めと止まる前がゆっくりになるように曲げる */
function smooth(t: number): number {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
}

/** 時刻 time の呼吸（-1 で吐ききったところ、最大 1 で吸いきったところ）。長さも深さも 1 回ごとに少し違う */
export function breathAt(time: number): number {
  // 進む速さをゆっくり変えて、1 回の長さを 3〜5 秒でばらつかせる（足す波は小さいので、戻ることはない）
  const phase = time / BREATH_TIME + 0.13 * Math.sin(time * 0.23) + 0.06 * Math.sin(time * 0.61 + 1);
  const n = Math.floor(phase);
  const u = phase - n;
  const depth = 0.86 + 0.14 * chance(n, 21);
  const air = u < BREATH_IN ? smooth(u / BREATH_IN) : 1 - smooth((u - BREATH_IN) / (BREATH_OUT - BREATH_IN));
  return 2 * depth * air - 1;
}

/**
 * 呼吸を、ポーズに w（0〜1。マイナスで打ち消す）だけ足す。胸がふくらむと背すじが少し起き、肩が遅れて上がり、頭は水平のまま残る。
 * 胸の骨がない体（chest が false）は、胸の分を背骨で見せる
 */
export function poseBreath(pose: Pose, time: number, w: number, chest: boolean) {
  const b = breathAt(time) * w;
  const rise = breathAt(time - SHOULDER_LAG) * w;
  addRotation(pose, chest ? "chest" : "spine", -b * (chest ? 0.025 : 0.018), 0, 0);
  addRotation(pose, "head", breathAt(time - HEAD_LAG) * w * 0.012, 0, 0);
  addRotation(pose, "rightShoulder", 0, 0, -rise * 0.03);
  addRotation(pose, "leftShoulder", 0, 0, rise * 0.03);
}

/**
 * くり返すゆれ（-1〜1）。rate はふつうの速さ（ラジアン/秒）。速さも大きさもゆっくり変わるので、同じ波にならない。
 * salt を替えると、別の体の部分のゆれになる。遅れてついてくる部分には、少し前の時刻を渡す
 */
export function swayAt(time: number, rate: number, salt = 0): number {
  const t = time * rate;
  const phase = t + 0.9 * Math.sin(t * 0.17 + salt) + 0.5 * Math.sin(t * 0.071 + 2 * salt);
  return (0.8 + 0.2 * Math.sin(t * 0.23 + 3 * salt)) * Math.sin(phase);
}

/** こっくりの、ふつうの間隔（秒）と、ゆっくり落ちていく割合（残りで、はっと戻る） */
const NOD_TIME = 3.1;
const NOD_FALL = 0.72;

/** うとうとして、こっくりする深さ（0〜1）。ゆっくり落ちて、はっと戻る。間隔も深さも 1 回ごとに違う */
export function nodOffAt(time: number): number {
  const phase = time / NOD_TIME + 0.12 * Math.sin(time * 0.37) + 0.05 * Math.sin(time * 0.83 + 1);
  const n = Math.floor(phase);
  const u = phase - n;
  const deep = 0.8 + 0.2 * chance(n, 27);
  return deep * (u < NOD_FALL ? smooth(u / NOD_FALL) : 1 - smooth((u - NOD_FALL) / (1 - NOD_FALL)));
}

/** 目を向ける場所を替える間隔（秒）と、動かす大きさ（目が向ききる角度を 1 として） */
const GLANCE_TIME = 1.7;
const GLANCE = { x: 0.24, y: 0.12 };

/**
 * ぼんやり立っているあいだの、目の小さな動き（x は画面の右、y は上がプラス）。人の目は、ひとところを見ていても止まらず、
 * 1〜2 秒ごとに、見る場所をぱっと替える。ときどき（4 回に 1 回ほど）は、まん中へ戻る。
 * 場所は段で変わる。なめらかに追いかけるのは、使う側（humanoid.ts の EYE_RATE）
 */
export function glanceAt(time: number): { x: number; y: number } {
  const n = Math.floor(time / GLANCE_TIME + 0.3 * Math.sin(time * 0.71));
  if (chance(n, 33) > 0.3) return { x: 0, y: 0 };
  return { x: GLANCE.x * chance(n, 31), y: GLANCE.y * chance(n, 32) };
}

/**
 * 足でくり返し打つしぐさ（つま先トントン）の、足先が上がっている度合い（0〜1）。1 秒に rate 回。
 * 上げるより、下ろすほうが速い。1 回ごとに高さが違い、ときどき 1 回休む。salt は、その回のずれの種類
 */
export function tapping(t: number, rate: number, salt: number): number {
  if (t <= 0) return 0;
  const phase = t * rate + 0.16 * (Math.sin(t * 1.9 + salt) - Math.sin(salt));
  const n = Math.floor(phase);
  const u = phase - n;
  if (chance(n, salt) > 0.45) return 0;
  const height = 0.82 + 0.18 * chance(n, salt + 1);
  // 上げはじめと着くところを、ひざの角度で見てもなめらかにする（ひざの角度は、上げた高さの平方根くらいで変わる）
  return height * (u < 0.6 ? smooth(u / 0.6) ** 1.5 : (1 - ((u - 0.6) / 0.4) ** 2) ** 2.5);
}

/** まばたき：閉じる・閉じている・開くのにかける時間（秒） */
const BLINK = { close: 0.07, shut: 0.04, open: 0.15 };
const BLINK_ALL = BLINK.close + BLINK.shut + BLINK.open;
/** 続けて 2 回まばたきする割合と、1 回めの始まりから 2 回めまでの時間（秒） */
const TWICE = { chance: 0.14, gap: 0.36 };
/** 顔を大きく振り向けるとき（この速さを超えたとき。ラジアン/秒）に、まばたきする割合。人は、見る場所を大きく替えるときによくまばたきする */
const TURN = { speed: 2, settle: 0.6, chance: 0.6, after: 0.8 };

/** まばたきの時計。間隔は 1〜9 秒でばらつく（短いことが多く、たまに長くあく） */
export class Blinker {
  private from = 2;
  private twice = false;
  private last = -10;
  private yaw: number | null = null;
  private turning = false;

  constructor(private readonly random: () => number) {}

  /** 時刻 time の、まぶたが閉じている度合い（0〜1）。yaw は顔の向き（ラジアン）。省くと、振り向きに合わせない */
  update(time: number, dt: number, yaw?: number): number {
    if (yaw === undefined || dt <= 0) this.yaw = null;
    else {
      const speed = this.yaw === null ? 0 : Math.abs(yaw - this.yaw) / dt;
      this.yaw = yaw;
      if (speed > TURN.speed && !this.turning) {
        this.turning = true;
        if (time < this.from && time - this.last > TURN.after && this.random() < TURN.chance) this.from = time;
      } else if (speed < TURN.settle) this.turning = false;
    }
    const t = time - this.from;
    if (t <= 0) return 0;
    if (t < BLINK.close) return smooth(t / BLINK.close);
    if (t < BLINK.close + BLINK.shut) return 1;
    if (t < BLINK_ALL) return 1 - smooth((t - BLINK.close - BLINK.shut) / BLINK.open);
    this.last = time;
    this.twice = !this.twice && this.random() < TWICE.chance;
    this.from = time + (this.twice ? TWICE.gap - BLINK_ALL : 1 + Math.min(8, -2.8 * Math.log(1 - 0.999 * this.random())));
    return 0;
  }
}
