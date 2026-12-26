import type { SongFeel } from "../backend";
import { clamp } from "../stage";

// 曲のいまの盛り上がりを、3 段階（0 静か・1 そこそこ・2 サビのように盛り上がっている）に分ける。
// 決まった時刻は使わず、この曲のここまでの静かなところ・盛り上がったところと比べるので、どの曲の区切り（A メロ・サビ・間奏・終わり）にも合わせられる（決定 067）。
//
// 見るのは 2 つ。どちらも、音楽を聞く大きさや、曲ごとの音の大きさのちがいには左右されない。
// - 大きさ：Rust から届く大きさ（Music.energy）は、ここ十数秒の平均の何倍か。長いサビでは平均のほうが追いつき、1 に戻ってしまう。
//   平均がどう動いたかは、届いた値から計算できる（平均の対数は、1 秒に (energy - 1) / 平均を取る長さ だけ動く）ので、
//   それを足し合わせて、曲の始めから比べられる大きさに戻す
// - 左右の広がり（Music.wide）：大きさをそろえて詰めた曲では、A メロとサビの大きさがほとんど変わらない。左右に振った伴奏・コーラスは、サビで増える
//
// 曲の始まりは、音が大きくても、まだ盛り上がっていないとみなす（本人の講評、2026-12-26）。

export type Level = 0 | 1 | 2;

/** Rust が平均を取る長さ（秒。src-tauri/src/music/beat.rs の AVERAGE_TIME と合わせる） */
const AVERAGE_TIME = 12;
/** 届く値の上限（beat.rs の energy）。ここに張りついているあいだは、本当の大きさが分からない */
const CAPPED = 2.95;
/** 無音に近いところの下限 */
const FLOOR = 0.05;
/** 一瞬の大きさのゆれをならす長さ（秒） */
const SETTLE = 0.8;
/** 何秒ごとに、曲の大きさを覚えるか。覚えておく数 */
const EVERY = 1;
const KEEP = 400;
/** 静かなところ・大きいところとみなす順位（小さいほうからの割合） */
const LOW = 0.1;
const HIGH = 0.9;
/** 静かなところと大きいところの差の半分は、これより小さいとみなさない（対数）。曲の様子がまだ分からない始めのうちは、大きめにする */
const SPREAD = 0.12;
const SPREAD_EARLY = 0.3;
const KNOWN_AFTER = 60;
/** 広がりのほうの、同じ下限 */
const WIDE_SPREAD = 0.2;
/** 広がりが分かる曲で、広がりをどれだけ重く見るか（残りが大きさ） */
const WIDE_SHARE = 0.7;
/** 広がりは、サビ・前奏のように広いところが曲の多くを占めるので、真ん中より少し下から盛り上がっているとみなす */
const WIDE_BIAS = 0.35;
/** 真ん中を 0、いつもの静かなところ・大きいところを ±1 として、段階に入るところと、出るところ。行ったり来たりしないよう差をつける */
const ENTER = 0.5;
const LEAVE = 0.2;
/** 段階が変わったら、これより短い時間では変えない（秒） */
const HOLD = 3;
/** 盛り上がるほうは、サビの頭に遅れないよう、早く変える（秒） */
const HOLD_UP = 1;
/** サビのあいだに一瞬静かになっても落ち着かないよう、これだけ続いてから下げる（秒） */
const CALM_AFTER = 3;
/** 曲の始まり：この長さ（秒）は 0、次の長さまでは 1 より上げない。はっきり盛り上がったら（ここまでの真ん中よりこれだけ上。対数）、早めに終える */
const OPENING = 12;
const OPENING_MILD = 30;
const OPENING_RISE = 0.45;
/** 曲の雰囲気で、段階を寄せる量。寄せすぎると、曲全体に雰囲気が付いた曲で、静かなところとサビが分かれなくなる */
const FEEL_BIAS: Record<SongFeel, number> = { bouncy: 0, gentle: -0.25, sad: -0.25, intense: 0.25, cool: 0 };

/** この曲のここまでと比べて、いまがどこか */
class Scale {
  now: number | null = null;
  middle = 0;
  private half = SPREAD_EARLY;
  private heard: number[] = [];

  constructor(private readonly spread: number) {}

  hear(value: number, dt: number) {
    this.now = this.now === null ? value : this.now + (value - this.now) * Math.min(1, dt / SETTLE);
  }

  remember() {
    if (this.now === null) return;
    this.heard.push(this.now);
    if (this.heard.length > KEEP) this.heard.shift();
    const sorted = [...this.heard].sort((a, b) => a - b);
    const rank = (k: number) => sorted[Math.round(k * (sorted.length - 1))]!;
    this.middle = (rank(LOW) + rank(HIGH)) / 2;
    const least = SPREAD_EARLY + (this.spread - SPREAD_EARLY) * clamp((this.heard.length * EVERY) / KNOWN_AFTER, 0, 1);
    this.half = Math.max(least, (rank(HIGH) - rank(LOW)) / 2);
  }

  /** 真ん中が 0、いつもの静かなところ・大きいところが ±1 */
  get at(): number {
    return this.heard.length > 0 && this.now !== null ? (this.now - this.middle) / this.half : 0;
  }

  /** ここまでの真ん中より、どれだけ大きいか（対数） */
  get rise(): number {
    return this.heard.length > 0 && this.now !== null ? this.now - this.middle : 0;
  }
}

export class SongLevel {
  level: Level = 0;
  /** 平均の大きさ（対数。曲の始めを 0 とする） */
  private average = 0;
  private loud = new Scale(SPREAD);
  private wide = new Scale(WIDE_SPREAD);
  private next = EVERY;
  /** 鳴り始めてから・段階が変わってから・段階を下げたいと思い始めてからの長さ（秒） */
  private time = 0;
  private since = 0;
  private lower = 0;
  private opening = true;

  /** 曲が鳴り始めた。again は、同じ曲が途中で止まって、また鳴り始めたとき（曲の始まりを過ぎていれば、広がりはそのまま比べ、控えめに戻さない） */
  start(again = false) {
    const midway = again && !this.opening;
    this.level = midway ? 1 : 0;
    this.average = 0;
    this.loud = new Scale(SPREAD);
    if (!midway) this.wide = new Scale(WIDE_SPREAD);
    this.next = EVERY;
    this.time = this.since = this.lower = 0;
    this.opening = !midway;
  }

  update(dt: number, energy: number, feel: SongFeel | null, wide: number | null = null): Level {
    this.time += dt;
    this.since += dt;
    this.average += ((energy - 1) * dt) / AVERAGE_TIME;
    if (energy < CAPPED) {
      this.loud.hear(this.average + Math.log(Math.max(FLOOR, energy)), dt);
      if (wide !== null) this.wide.hear(wide, dt);
      this.next -= dt;
      if (this.next <= 0) {
        this.next = EVERY;
        this.loud.remember();
        if (wide !== null) this.wide.remember();
      }
    }
    const mixed = (of: (s: Scale) => number) => (wide === null ? of(this.loud) : of(this.loud) * (1 - WIDE_SHARE) + of(this.wide) * WIDE_SHARE);
    const at = mixed((s) => s.at) + (wide === null ? 0 : WIDE_BIAS * WIDE_SHARE) + (feel ? FEEL_BIAS[feel] : 0);
    let next: Level = at > (this.level === 2 ? LEAVE : ENTER) ? 2 : at < (this.level === 0 ? -LEAVE : -ENTER) ? 0 : 1;
    if (this.opening && (this.time > OPENING_MILD || (this.time > OPENING && mixed((s) => s.rise) > OPENING_RISE))) this.opening = false;
    if (this.opening) next = this.time < OPENING ? 0 : next === 2 ? 1 : next;
    this.lower = next < this.level ? this.lower + dt : 0;
    if (next !== this.level && this.since >= (next > this.level ? HOLD_UP : HOLD) && (this.level < 2 || next > this.level || this.lower >= CALM_AFTER)) {
      this.level = next;
      this.since = 0;
      this.lower = 0;
    }
    return this.level;
  }
}
