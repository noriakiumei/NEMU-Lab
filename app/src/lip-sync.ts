// リップシンク：しゃべっている声に合わせて、デスクトップのキャラの口を動かす。
// 口の形は、声のワーカー（src-tauri/voice/lip_sync.py）が、鳴らす音そのものとセリフの文字から作って、鳴らし始めに送ってくる。
// ここは、それを鳴っている場所に合わせて読み、そのフレームで出す口の絵（母音と開き）を 1 つ選ぶ。docs/voice.md の「リップシンク」

/** 口の形の母音 */
export type LipVowel = "a" | "i" | "u" | "e" | "o";
/** そのフレームで出す口：母音と開き（1 = 小さく開く、2 = 大きく開く）。n は、しゃべっている途中で口を閉じたところ（ん・っ・息つぎ） */
export type LipShape = { vowel: LipVowel; level: 1 | 2 } | { vowel: "n"; level: 0 };

/** ワーカーが送る口の形：fps ごとに [開き, a, i, u, e, o]（どれも 0〜100） */
export interface LipTrack {
  fps: number;
  frames: number[][];
}

/** 声のワーカーの知らせ：鳴らし始め（だれの声か・口の形）、鳴っている場所（秒）、止まった（null） */
export type LipReport = { lip: (LipTrack & { speaker: "nemu" | "nelka" }) | null } | { lipAt: number };

/** その声で、デスクトップにいるキャラの口を動かすか。ネルカの声はネルカだけ、ネムの声はネルカ以外（ほかのキャラはネムの声で話す） */
export function lipSpeakerFits(speaker: string, character: string) {
  return speaker === "nelka" ? character === "nelka" : character !== "nelka";
}

const VOWELS: LipVowel[] = ["a", "i", "u", "e", "o"];
/** 開きがこれより小さいと、口を閉じる（0〜1） */
const CLOSE_BELOW = 0.16;
/** 開きがこれより大きいと、大きく開いた絵にする */
const WIDE_ABOVE = 0.55;
/** 開き・母音を替えるときの遊び。しきい値のまわりで、絵が行ったり来たりしないように */
const MARGIN = 0.06;
/** 母音を替えるのは、新しい母音が、いまの母音よりこれだけ確かなときだけ */
const VOWEL_MARGIN = 0.12;
/** 1 つの絵を出しておく、いちばん短い時間（秒）。これより速く替えると、ちらついて見える */
const HOLD = 0.05;
/** 鳴っている場所の知らせ（lipAt）とずれていたら、これより大きいときだけ合わせ直す（秒） */
const RESYNC = 0.04;
/** 終わりの知らせが来なくても、最後のフレームからこれだけたったら止める（秒） */
const AFTER_END = 0.3;

/** そのフレームの口を選ぶ。prev は、いま出している口（しきい値の遊びに使う） */
export function pickShape(frame: number[], prev: LipShape | null): LipShape {
  const open = (frame[0] ?? 0) / 100;
  const prevLevel = prev?.level ?? 0;
  const close = prevLevel > 0 ? CLOSE_BELOW - MARGIN : CLOSE_BELOW + MARGIN;
  if (open < close) return { vowel: "n", level: 0 };
  const wide = prevLevel === 2 ? WIDE_ABOVE - MARGIN : WIDE_ABOVE + MARGIN;
  const level: 1 | 2 = open >= wide ? 2 : 1;
  const weights = VOWELS.map((_, i) => frame[i + 1] ?? 0);
  let best = 0;
  for (let i = 1; i < VOWELS.length; i++) if (weights[i] > weights[best]) best = i;
  let vowel = VOWELS[best];
  if (prev && prev.vowel !== "n" && prev.vowel !== vowel) {
    const kept = weights[VOWELS.indexOf(prev.vowel)];
    if (weights[best] - kept < VOWEL_MARGIN * 100) vowel = prev.vowel;
  }
  return { vowel, level };
}

function same(a: LipShape | null, b: LipShape | null) {
  return a === b || (!!a && !!b && a.vowel === b.vowel && a.level === b.level);
}

/** 1 人のキャラの口。声が鳴り始めたら start、鳴っている場所が来たら sync、止まったら stop。毎フレーム update で口を選ぶ */
export class LipSync {
  private track: LipTrack | null = null;
  /** 鳴り始めからの時間（秒） */
  private at = 0;
  private shape: LipShape | null = null;
  /** いまの口を出してからの時間（秒） */
  private held = 0;

  /** 口を動かしているあいだ */
  get active() {
    return this.track !== null;
  }

  start(track: LipTrack) {
    if (!(track.fps > 0) || !Array.isArray(track.frames) || track.frames.length === 0) return;
    this.track = track;
    this.at = 0;
    this.held = HOLD;
  }

  /** ワーカーが知らせた、鳴っている場所（秒）。大きくずれていたら合わせる */
  sync(at: number) {
    if (this.track && Number.isFinite(at) && Math.abs(at - this.at) > RESYNC) this.at = at;
  }

  stop() {
    this.track = null;
    this.shape = null;
  }

  /** dt 秒進めて、いま出す口を返す。しゃべっていなければ null（表情の口のまま） */
  update(dt: number): LipShape | null {
    const track = this.track;
    if (!track) return null;
    this.at += dt;
    this.held += dt;
    const index = Math.floor(this.at * track.fps);
    if (index >= track.frames.length) {
      if (this.at > track.frames.length / track.fps + AFTER_END) this.stop();
      // 鳴り終わりの知らせを待つあいだは、口を閉じておく
      return this.track ? (this.shape = { vowel: "n", level: 0 }) : null;
    }
    const next = pickShape(track.frames[Math.max(0, index)], this.shape);
    // 閉じるのはすぐ。開く・形を替えるのは、前の絵を少し見せてから
    if (!same(next, this.shape) && (this.held >= HOLD || next.vowel === "n" || !this.shape)) {
      this.shape = next;
      this.held = 0;
    }
    return this.shape;
  }
}
