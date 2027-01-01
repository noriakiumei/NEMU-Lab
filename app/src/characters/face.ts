import type { Motion } from "../character";
import { faceAt } from "../dance/dance";
import type { LipShape } from "../lip-sync";
import type { Emotion } from "../messages";
import type { Burst, Feeling } from "./feelings";
import { grooveFace } from "./groove-pose";
import { idleFace } from "./idle-pose";
import { patFace } from "./pat-pose";
import { thinkFace } from "./think-pose";

// 2D の顔のキャラ（NEMU.・ネルカ）が、いまどの表情をするかを決める。どの場面でどの顔かは、ここを見れば分かるようにする
// （待機・撫でられる・曲・考え中の顔は、それぞれの動きのファイルにある）。表情の絵を出すのは vrm.ts。
//
// 先に当てはまるものを使う：
//  1. 頭をぶつけた → 2. 撫でられている → 3. 目が回った → 4. 話している気持ち → 5. いましている動き → 6. 考えがまとまった →
//  7. 待機の動き → 8. 曲 → 9. 話のあとに残る気分 → 10. 夜ふけの眠そうな目

/**
 * 出したい顔。expression は NEMU. のモデルに足してある表情か VRM の決まった表情の名前、
 * fallback はその表情がないモデルで使う決まった表情（null なら、ふだんの顔のまま）、blush はほおを赤くする度合い（0〜1）
 */
export interface Face {
  expression: string;
  fallback: Emotion | null;
  blush?: number;
  /** 口だけを、リップシンクの口の絵に替える（踊りの表情）。声に合わせて口を動かしているあいだは、声を先にする */
  mouth?: LipShape;
}
const face = (expression: string, fallback: Emotion | null = null, blush = 0): Face => ({ expression, fallback, blush });

/** 話しているときの顔。ふつうの話は、目を開けて口もとだけ笑う（目は閉じないので、相手を見て話せる） */
export const FEELING_FACES: Record<Feeling, Face> = {
  neutral: face("cat"),
  joy: face("happy", "happy"),
  laugh: face("laugh", "happy"),
  surprise: face("surprised", "surprised"),
  sad: face("sad", "sad"),
  worry: face("sad", "sad"),
  shy: face("cat", "relaxed", 1),
  drowsy: face("sleepy", "relaxed"),
  pout: face("pout", "angry"),
  relief: face("relaxed", "relaxed"),
  cheer: face("happy", "happy"),
};

/** 気持ちがとくに強い文だけの、大げさな顔（feelings.ts の BURSTS）。曲に乗っているあいだは出さない */
const BURST_FACES: Record<Burst, Face> = {
  hyper: face("hyper", "happy"),
  heart: face("heart", "happy"),
  blank: face("blank", "surprised"),
};

/** 話のあとに残る気分の顔。長く出すので、目を閉じる顔は使わず、控えめにする。null は、ふだんの顔 */
const MOOD_FACES: Record<Feeling, Face | null> = {
  neutral: null,
  surprise: null,
  joy: face("cat"),
  laugh: face("cat"),
  relief: face("cat"),
  cheer: face("cat"),
  shy: face("cat", null, 0.6),
  sad: face("sad", "sad"),
  worry: face("sad", "sad"),
  pout: face("pout", "angry"),
  drowsy: face("sleepy"),
};

/** つかまれて、びっくりしている長さと、まだ離してもらえずに、ふくれるまで（秒） */
const GRAB_SURPRISE = 0.9;
const GRAB_SULK = 6;
/** 目が回るまでに回った量（ラジアン）、回った量が薄れる速さ（1 秒あたりの割合）、目を回している長さ（秒） */
const DIZZY_AT = 10;
const DIZZY_FADE = 0.5;
const DIZZY_TIME = 2.4;
/** つかんで左右に振り回されたとき、向きが 1 回変わるごとに、これだけ回ったことにする（ラジアン）。振ったとみなす速さ（ピクセル/秒） */
const SHAKE_TURN = 1.8;
const SHAKE_SPEED = 500;
/** 一瞬で終わる動き（はねる・着地など）の顔を残す長さ（秒）。ちらっと替わって戻るのを防ぐ */
const LINGER = 0.45;
/** 夜ふけ：この周期（秒）のうち、この割合だけ、まぶたが半分下がる */
const NIGHT_CYCLE = 26;
const NIGHT_SHARE = 0.4;

/** 夜ふけ（眠い時間）か。voice.rs の sleepiness_at で、いつもの気分のときに眠いとみなす時刻と同じ */
export function isLateNight(hour: number): boolean {
  return hour >= 23 || hour <= 6;
}

/** いましている動きの顔。linger は、動きが終わっても少し残すもの */
function motionFace(m: Motion, heldFor: number): (Face & { linger?: boolean }) | null {
  if (m.held > 0.5) {
    if (heldFor < GRAB_SURPRISE) return FEELING_FACES.surprise;
    return heldFor > GRAB_SULK ? FEELING_FACES.pout : null;
  }
  const leap = m.leap;
  if (leap) {
    // つま先立ちと、床をけるところで力む。届かなければ、ふくれる。届いて着地したら、ほっとする
    if (leap.phase === "tiptoe" && leap.pop > 0.4) return face("squeeze", "happy");
    if (leap.phase === "giveup") return FEELING_FACES.pout;
    if (leap.phase === "push" || (leap.phase === "air" && leap.k < 0.6)) return face("squeeze", "happy");
    if (leap.phase === "land") return { ...FEELING_FACES.relief, linger: true };
    return null;
  }
  const low = m.low;
  if (low) {
    if (low.drop?.phase === "air") return FEELING_FACES.surprise;
    if (low.drop?.phase === "land") return { ...FEELING_FACES.relief, linger: true };
    // 腹ばいで、届かない手をぱたぱたさせる
    return low.flutter > 0.3 ? face("squeeze", "happy") : null;
  }
  // クリックされて、はねた
  if (m.hop > 0.01) return { ...FEELING_FACES.joy, linger: true };
  if (m.jump?.phase === "air" || m.floating > 0.5) return face("cat");
  // 鳴り始めに「お？」、表情のない踊りは目を輝かせる、片耳を押さえて聞き入る
  if (m.groove && m.groove.notice > 0.4) return FEELING_FACES.surprise;
  // 踊りに表情が付いていれば、そのとおりに。踊りから半分抜けたら、ふだんの顔へ戻す
  const dance = m.groove?.dance;
  const own = dance && !dance.stay && dance.k > 0.5 ? faceAt(dance.dance, dance.at) : null;
  if (own) return { ...face(own.expression), mouth: own.mouth };
  if (dance && !dance.stay && !dance.dance.faces && dance.k > 0.85) return face("sparkle");
  if (Math.abs(m.headphones?.press ?? 0) > 0.5) return FEELING_FACES.relief;
  return null;
}

/** 半目の絵を使う表情（NEMU. のモデルでは、どれも同じ目の絵）と、目を閉じているとみなす度合い（vrm.ts と同じ。これより小さいと半目になる） */
const HALF_EYES = ["relaxed", "sleepy", "drowsy"];
const SHUT = 0.6;

/** 毎フレーム、出す顔を選ぶ。つかまれてからの時間や、目が回った具合を覚えておく。1 つの体に 1 つ */
export class FaceClock {
  private heldFor = 0;
  private whirl = 0;
  private dizzy = 0;
  private lastSpin: number | null = null;
  private lastShake = 0;
  private kept: Face | null = null;
  private keptFor = 0;

  /** 出す顔。null なら、ふだんの顔（目を閉じる度合いは closed で別に渡す） */
  update(m: Motion): { face: Face | null; closed: number } {
    const now = this.choose(m);
    // 曲に乗っているあいだは、半目（ジト目に見える）にしない。覚えた踊りの表情・話している気持ちの顔・撫でられている顔はそのまま
    const dance = m.groove?.dance;
    if (!m.groove || (dance && !dance.stay && dance.k > 0.5) || m.feeling || m.emotion !== "neutral" || m.pat) return now;
    const half = now.face !== null && HALF_EYES.includes(now.face.expression);
    return { face: half ? face("cat") : now.face, closed: now.closed < SHUT ? 0 : now.closed };
  }

  private choose(m: Motion): { face: Face | null; closed: number } {
    this.updateDizzy(m);
    this.heldFor = m.held > 0.5 ? this.heldFor + m.dt : 0;
    const doing = motionFace(m, this.heldFor);
    if (doing?.linger) {
      this.kept = doing;
      this.keptFor = LINGER;
    } else if (doing || (this.keptFor -= m.dt) <= 0) this.kept = null;

    if ((m.headBump?.pain ?? 0) > 0.32) return { face: face("teary", "sad"), closed: 0 };
    const pat = patFace(m);
    if (pat) return { face: { expression: pat.expression, fallback: pat.fallback as Emotion, blush: pat.blush }, closed: 0 };
    if (this.dizzy > 0) return { face: face("dizzy", "sad"), closed: 0 };
    if (m.feeling && m.burst && !m.groove) return { face: BURST_FACES[m.burst], closed: 0 };
    if (m.feeling) return { face: FEELING_FACES[m.feeling], closed: 0 };
    if (m.emotion !== "neutral") return { face: face(m.emotion, m.emotion), closed: 0 };
    if (doing || this.kept) return { face: doing ?? this.kept, closed: 0 };
    const think = thinkFace(m);
    if (think) return { face: face(think.expression, think.fallback as Emotion), closed: 0 };
    const idle = idleFace(m);
    if (idle.expression) return { face: face(idle.expression), closed: idle.closed };
    const groove = grooveFace(m);
    if (groove) return { face: face(groove.expression, groove.fallback), closed: Math.max(idle.closed, groove.closed) };
    if (idle.closed > 0) return { face: null, closed: idle.closed };
    const mood = m.mood ? MOOD_FACES[m.mood] : null;
    if (mood) return { face: mood, closed: 0 };
    const nodding = m.lateNight && !m.think && m.time % NIGHT_CYCLE > NIGHT_CYCLE * (1 - NIGHT_SHARE);
    return { face: nodding ? face("sleepy") : null, closed: 0 };
  }

  private updateDizzy(m: Motion) {
    // 向きを数え直した（正面へ戻すとき、近いほうから回るように 1 周分を引く）フレームは、回ったことにしない
    const turned = Math.abs(m.spin - (this.lastSpin ?? m.spin));
    this.lastSpin = m.spin;
    if (turned < Math.PI) this.whirl += turned;
    const speed = m.dt > 0 ? m.moved / m.dt : 0;
    if (m.held <= 0.5) this.lastShake = 0;
    else if (Math.abs(speed) > SHAKE_SPEED) {
      const way = Math.sign(speed);
      if (this.lastShake && way !== this.lastShake) this.whirl += SHAKE_TURN;
      this.lastShake = way;
    }
    this.whirl *= Math.exp(-DIZZY_FADE * m.dt);
    this.dizzy = Math.max(0, this.dizzy - m.dt);
    if (this.whirl > DIZZY_AT) {
      this.whirl = 0;
      this.dizzy = DIZZY_TIME;
    }
  }
}
