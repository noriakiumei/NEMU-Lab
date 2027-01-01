import { clamp } from "../stage";

// 近くのマウスカーソルを見る（#274）。いつ・どれだけ見るかを決める（見せ方はキャラの体）。
// 目が先に動き、頭があとからついていく。カーソルが止まったままだと、だんだん興味をなくして正面に戻る。
// 距離は、体の真ん中から測った、体の高さの何倍か。時間は秒

/** この距離まで近づいたら、見始める */
const NEAR_IN = 0.5;
/** 見ているあいだは、この距離まで離れても見続ける（境目で見たり見なかったりしないように、見始めより遠くする） */
const NEAR_OUT = 0.65;
/** カーソルがこれより動いたら、動いたとみなす（CSS ピクセル） */
const MOVED = 1;
/** カーソルが止まってから、頭を正面のほうへ戻し始めるまで（目はまだカーソルを見ている） */
const BORED_HEAD = 5;
/** 頭を戻したあとも、少しだけカーソルのほうへ残す度合い */
const SIDE_GLANCE = 0.3;
/** カーソルが止まってから、目も正面に戻すまで */
const BORED_EYES = 12;
/** 目・頭を向ける速さと戻す速さ（大きいほど速い）。目は頭より速い */
const EYES_IN = 16;
const EYES_OUT = 6;
const HEAD_IN = 5.5;
const HEAD_OUT = 3.5;
/** 見る場所が、カーソルについていく速さ。カーソルを速く動かしても、頭がかくつかないように少し遅らせる */
const FOLLOW = 11;

// 顔のごく近く（顔の真正面）にカーソルが来たとき（指示書C）。距離は、顔の中心から測った、体の高さの何倍か
/** 顔の中心は、体の真ん中（update の center）からこれだけ上（体の高さの何倍か） */
const FACE_ABOVE = 0.28;
/** この距離まで近づいたら「顔の近く」に入る */
const CLOSE_IN = 0.12;
/** 顔の近くにいるあいだは、この距離まで離れるまで「顔の近く」のまま（入るより遠くして、境目で出入りを繰り返さない） */
const CLOSE_OUT = 0.2;
/** 顔の近くでは、見る向き（顔の中心の左右どちらか）を保つ。反対側にこの秒数とどまったら、はじめて向きを替える */
const SIDE_HOLD = 0.6;
/** 顔の近くでは、見る場所がカーソルについていく速さを落とす（細かく往復しても頭が揺れないように） */
const CLOSE_FOLLOW = 3;
/** 顔の近くに入ったときの反応（まばたき＋顎を引く）の長さと、まばたきの長さ */
const FLINCH_TIME = 0.9;
const FLINCH_BLINK = 0.22;
/** 反応したあと、顔の近くを出てからこれだけたつまでは、また入っても反応しない */
const FLINCH_REARM = 2;

/** 見る場所と、頭・目をそちらへ向ける度合い（0〜1） */
export interface Watch {
  x: number;
  y: number;
  weight: number;
  eyes: number;
  /** 顔の近くに入ったときの、まぶたを閉じる度合い（0〜1）。ふだんは 0 */
  blink: number;
  /** 顔の近くに入ったときの、顎を引く度合い（0〜1）。ふだんは 0 */
  tuck: number;
}

/** 顔の近くに入ったときの反応の、t 秒目のまばたきと顎を引く度合い（0〜1）。反応していなければ t は null */
export function flinchAt(t: number | null): { blink: number; tuck: number } {
  if (t === null || !(t >= 0) || t >= FLINCH_TIME) return { blink: 0, tuck: 0 };
  const blink = t < FLINCH_BLINK ? 1 - Math.abs(t / (FLINCH_BLINK / 2) - 1) : 0;
  // すっと引いて、ゆっくり戻す
  const up = 0.18;
  const tuck = t < up ? t / up : 0.5 + 0.5 * Math.cos(Math.PI * (t - up) / (FLINCH_TIME - up));
  return { blink, tuck };
}

/** 近くのカーソルを見る度合いの進み方 */
export class CursorWatch {
  private at: { x: number; y: number } | null = null;
  private last: { x: number; y: number } | null = null;
  private near = false;
  private still = 0;
  private head = 0;
  private eyes = 0;
  /** カーソルが顔の近くにあるか */
  private close = false;
  /** 顔の近くで見ている側（顔の中心より右なら 1、左なら -1） */
  private side: 1 | -1 = 1;
  /** カーソルが、見ている側の反対にとどまっている秒数 */
  private across = 0;
  /** 顔の近くに入ってからの反応の経過秒数。反応していなければ null */
  private flinch: number | null = null;
  /** このあいだ顔の近くに入ったときに、もう反応したか */
  private flinched = false;
  /** 顔の近くを出てからの秒数 */
  private away = Infinity;

  /** 近くで動いているカーソルに気を取られているか（このあいだは、きょろきょろしない） */
  get attending(): boolean {
    return this.near && this.still < BORED_HEAD;
  }

  /**
   * 1コマ進める。cursor はカーソルの位置（ウィンドウの外なら null）、center は体の真ん中、height は体の高さ（どれも CSS ピクセル）。
   * allowed は、いま見てよいか（ほかの動きをしているあいだは見ない）。見ていなければ null を返す
   */
  update(
    dt: number,
    cursor: { x: number; y: number } | null,
    center: { x: number; y: number },
    height: number,
    allowed: boolean,
  ): Watch | null {
    // 位置や高さが壊れた値（NaN・0）なら、カーソルがないのと同じに扱う（見る向きが NaN にならないように）
    if (!(dt >= 0)) dt = 0;
    if (cursor && !(Number.isFinite(cursor.x) && Number.isFinite(cursor.y) && Number.isFinite(center.x) &&
      Number.isFinite(center.y) && height > 0)) cursor = null;
    const face = { x: center.x, y: center.y - height * FACE_ABOVE };
    if (cursor) {
      const distance = Math.hypot(cursor.x - center.x, cursor.y - center.y) / height;
      this.near = distance < (this.near ? NEAR_OUT : NEAR_IN);
      const moved = this.last ? Math.hypot(cursor.x - this.last.x, cursor.y - this.last.y) : 0;
      this.still = moved > MOVED ? 0 : this.still + dt;
      this.last = { x: cursor.x, y: cursor.y };
      const fromFace = Math.hypot(cursor.x - face.x, cursor.y - face.y) / height;
      const wasClose = this.close;
      this.close = fromFace < (this.close ? CLOSE_OUT : CLOSE_IN);
      if (this.close && !wasClose) {
        // 入ったときの側を覚える。ちょうど真ん中なら、いま見ている場所の側（なければ右）
        const dx = cursor.x - face.x;
        const ref = dx !== 0 ? dx : this.at ? this.at.x - face.x : 1;
        this.side = ref < 0 ? -1 : 1;
        this.across = 0;
      }
    } else {
      this.near = false;
      this.last = null;
      this.close = false;
    }
    const looking = this.near && allowed && cursor !== null;
    if (this.close) {
      this.away = 0;
      // 反対側にしばらくとどまったときだけ、見る側を替える（顔の中心を細かく往復しても、毎コマ向きを替えない）
      const dx = cursor ? cursor.x - face.x : 0;
      this.across = dx * this.side < 0 ? this.across + dt : 0;
      if (this.across >= SIDE_HOLD) {
        this.side = this.side === 1 ? -1 : 1;
        this.across = 0;
      }
    } else {
      this.away += dt;
      if (this.away >= FLINCH_REARM) this.flinched = false;
    }
    // 顔の近くに入って、見ているなら、一度だけ反応する（とどまっているあいだは繰り返さない）
    if (this.close && looking && !this.flinched) {
      this.flinched = true;
      this.flinch = 0;
    } else if (this.flinch !== null) {
      this.flinch += dt;
      if (this.flinch >= FLINCH_TIME) this.flinch = null;
    }
    const wantEyes = looking && this.still < BORED_EYES ? 1 : 0;
    const wantHead = !looking || this.still >= BORED_EYES ? 0 : this.still < BORED_HEAD ? 1 : SIDE_GLANCE;
    this.eyes += (wantEyes - this.eyes) * clamp(dt * (wantEyes > this.eyes ? EYES_IN : EYES_OUT), 0, 1);
    this.head += (wantHead - this.head) * clamp(dt * (wantHead > this.head ? HEAD_IN : HEAD_OUT), 0, 1);
    if (looking && cursor) {
      // 顔の近くでは、見る場所を顔の中心の、覚えた側に留める。ついていくのもゆっくりにする
      const x = this.close ? (this.side > 0 ? Math.max(cursor.x, face.x) : Math.min(cursor.x, face.x)) : cursor.x;
      // 見始めは、いまのカーソルの場所から。見ているあいだは、少し遅れてついていく
      if (!this.at) this.at = { x, y: cursor.y };
      const k = clamp(dt * (this.close ? CLOSE_FOLLOW : FOLLOW), 0, 1);
      this.at.x += (x - this.at.x) * k;
      this.at.y += (cursor.y - this.at.y) * k;
    }
    if (!this.at) return null;
    if (!looking && this.head < 0.004 && this.eyes < 0.004 && this.flinch === null) {
      this.at = null;
      this.head = 0;
      this.eyes = 0;
      return null;
    }
    const { blink, tuck } = flinchAt(this.flinch);
    return { x: this.at.x, y: this.at.y, weight: this.head, eyes: this.eyes, blink, tuck };
  }
}
