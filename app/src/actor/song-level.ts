import type { SongFeel } from "../backend";
import { clamp } from "../stage";

// 曲のいまの盛り上がりを、3 段階（0 静か・1 そこそこ・2 サビのように盛り上がっている）に分ける。
//
// Rust から届く大きさ（Music.energy）は、ここ十数秒の平均の何倍か。長いサビでは平均のほうが追いつき、1 に戻ってしまう。
// 平均がどう動いたかは、届いた値から計算できる（平均の対数は、1 秒に (energy - 1) / 平均を取る長さ だけ動く）ので、
// それを足し合わせて、曲の始めから比べられる大きさに戻す。そのうえで、この曲のここまでの静かなところ・大きいところと比べる。
// 音楽を聞く大きさや、曲ごとの音の大きさのちがいには左右されない。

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
/** 真ん中を 0、いつもの静かなところ・大きいところを ±1 として、段階に入るところと、出るところ。行ったり来たりしないよう差をつける */
const ENTER = 0.5;
const LEAVE = 0.2;
/** 段階が変わったら、これより短い時間では変えない（秒） */
const HOLD = 3;
/** 曲の雰囲気で、段階を寄せる量。寄せすぎると、曲全体に雰囲気が付いた曲で、静かなところとサビが分かれなくなる */
const FEEL_BIAS: Record<SongFeel, number> = { bouncy: 0, gentle: -0.25, sad: -0.25, intense: 0.25, cool: 0 };

export class SongLevel {
  level: Level = 1;
  /** 平均の大きさ（対数。曲の始めを 0 とする）と、いまの大きさ */
  private average = 0;
  private now: number | null = null;
  private heard: number[] = [];
  private next = EVERY;
  private since = 0;
  private middle = 0;
  private half = SPREAD_EARLY;

  /** 曲が鳴り始めた */
  start() {
    this.level = 1;
    this.average = 0;
    this.now = null;
    this.heard = [];
    this.next = EVERY;
    this.since = 0;
  }

  update(dt: number, energy: number, feel: SongFeel | null): Level {
    this.since += dt;
    this.average += ((energy - 1) * dt) / AVERAGE_TIME;
    if (energy < CAPPED) {
      const loud = this.average + Math.log(Math.max(FLOOR, energy));
      this.now = this.now === null ? loud : this.now + (loud - this.now) * Math.min(1, dt / SETTLE);
      this.next -= dt;
      if (this.next <= 0) this.remember(this.now);
    }
    const at = (this.heard.length > 0 && this.now !== null ? (this.now - this.middle) / this.half : 0) + (feel ? FEEL_BIAS[feel] : 0);
    const next: Level = at > (this.level === 2 ? LEAVE : ENTER) ? 2 : at < (this.level === 0 ? -LEAVE : -ENTER) ? 0 : 1;
    if (next !== this.level && this.since >= HOLD) {
      this.level = next;
      this.since = 0;
    }
    return this.level;
  }

  private remember(loud: number) {
    this.next = EVERY;
    this.heard.push(loud);
    if (this.heard.length > KEEP) this.heard.shift();
    const sorted = [...this.heard].sort((a, b) => a - b);
    const rank = (k: number) => sorted[Math.round(k * (sorted.length - 1))]!;
    this.middle = (rank(LOW) + rank(HIGH)) / 2;
    const least = SPREAD_EARLY + (SPREAD - SPREAD_EARLY) * clamp((this.heard.length * EVERY) / KNOWN_AFTER, 0, 1);
    this.half = Math.max(least, (rank(HIGH) - rank(LOW)) / 2);
  }
}
