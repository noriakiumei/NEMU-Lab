import type { Pat, PatMood } from "../character";
import { clamp } from "../stage";
import { smooth } from "./curves";

// 頭を撫でられる（pat）の時間割。使う人がカーソルを NEMU. の頭の上で往復させると、撫でているとみなす。
// ここで決めるのは「いつ始まり、いつ終わるか」「どんな気分か」だけ。見せ方（顔・体・髪）はキャラの体に任せる。
// ボタンは押さない（押すと、つかむ・クリックになる）。頭の上をただ通りすぎただけでは始まらない。

/** 撫ではじめるまでに、頭の上で手を動かす長さ（頭の直径の何倍か）。頭をまっすぐ横切る長さ（1 倍）より長くする */
const START = 1.2;
/** 余韻のあいだに撫で直すときは、すぐ始める */
const START_AGAIN = 0.35;
/** 頭の上で動かした長さを忘れていく速さ（直径/秒） */
const FORGET = 0.35;
/** 撫でられているあいだ、頭とみなす範囲の倍率（頭がゆれても、手が外れたことにならないように） */
const KEEP = 1.45;
/** 手が頭から外れてから、撫で終わりとみなすまで（秒） */
const LEAVE = 0.22;
/** 手を頭の上で止めたまま、撫で終わりとみなすまで（秒） */
const REST = 2.2;
/** 触られて、びくっとする長さ（秒） */
const JOLT = 0.34;
/** 手が離れてから、撫でられている形がゆるむ速さになるまでの時間（秒） */
const LOOSEN = 0.15;
/** 手が離れたあとの余韻の長さ（秒）。これより短く撫でただけなら、余韻は出さない */
const AFTER = 2.6;
const AFTER_MIN = 0.7;
/** 余韻が終わってからこの時間（秒）のうちに撫で直したら、続きとみなす（びくっとしない。とろけ具合も続きから） */
const AGAIN = 3;
/** これより長く（秒）撫でたあとに手が離れたら、もっと、と手を見上げる */
const LONG = 4.5;
/** とろけはじめるまでの時間と、とろけきるまでの時間（秒） */
const MELT_FROM = 2.8;
const MELT_TIME = 4.5;
/** わしゃわしゃとみなす手の速さ（直径/秒）：ここから始まり、ここでいっぱい */
const RUFFLE_FROM = 5;
const RUFFLE_FULL = 8.5;
/** ふつうに撫でる手の速さ（直径/秒）。Pat.stroke が 1 になる速さ */
const STROKE = 2.5;

/** 撫でられているあいだに起きたこと。ハートやセリフを出すのに使う（main.ts） */
export type PatEvent =
  /** 撫ではじめた */
  | { type: "start" }
  /** 手が1回往復した（片道ぶん）。(x, y) は手の場所（CSS ピクセル） */
  | { type: "stroke"; x: number; y: number; mood: PatMood }
  /** 気分が変わった */
  | { type: "mood"; mood: PatMood }
  /** 手が離れた。after は余韻の気分（短すぎて余韻がない・ほかの動きに割りこまれたときは null） */
  | { type: "end"; after: "more" | "shy" | null };

export class PatClock {
  onEvent?: (event: PatEvent) => void;

  private pat: Pat | null = null;
  /** 手が頭にのっている */
  private on = false;
  private last: { x: number; y: number } | null = null;
  /** 頭の上で動かした長さ（直径の何倍か。忘れていく） */
  private energy = 0;
  private away = 0;
  private still = 0;
  /** 手の速さ（直径/秒）。speed は向きなしでゆっくりならしたもの、vx は横向きの速さ */
  private speed = 0;
  private vx = 0;
  private swayV = 0;
  private meltT = 0;
  private jolt = false;
  private tickled = false;
  /** もういい、と思っている（touch.ts）。とろけず、余韻も出さない。次に撫ではじめるまで */
  private fed = false;
  /** いまの片道で動かした長さと向き、ハートを出してから動かした長さ */
  private strokeDir = 0;
  private strokeLen = 0;
  private travel = 0;
  /** 余韻を始めてからの時間（秒。-1 は余韻なし） */
  private afterT = -1;
  private time = 0;
  private endedAt = -Infinity;

  /** 手が頭にのっているか */
  get active(): boolean {
    return this.on;
  }

  /** いまの様子（余韻もふくむ）。撫でられていなければ null */
  get motion(): Pat | null {
    return this.pat;
  }

  /** 撫でられるのは、もういい（false なら、元に戻す） */
  enough(on = true) {
    this.fed = on;
    if (on) this.afterT = -1;
  }

  /** ほかの動きが始まった。すぐやめる（余韻も出さない） */
  stop() {
    if (!this.pat) return;
    const was = this.on;
    this.on = false;
    this.pat = null;
    this.afterT = -1;
    this.energy = 0;
    this.endedAt = this.time;
    if (was) this.onEvent?.({ type: "end", after: null });
  }

  /**
   * 1 コマ進める。cursor はカーソル、head は頭の真ん中と半径（どちらもウィンドウの左上からの CSS ピクセル）、
   * feet は足もと（hand を足もとから測るため）、meter は 1 メートルの CSS ピクセル。allowed が false のあいだは始めない
   */
  update(
    dt: number,
    cursor: { x: number; y: number } | null,
    head: { x: number; y: number; r: number },
    feet: { x: number; y: number },
    meter: number,
    allowed: boolean,
  ): Pat | null {
    this.time += dt;
    const c = cursor;
    const prev = this.last;
    this.last = c ? { x: c.x, y: c.y } : null;
    const d = head.r * 2;
    const mx = c && prev ? c.x - prev.x : 0;
    const moved = c && prev ? Math.hypot(mx, c.y - prev.y) : 0;
    const inHead = c !== null && Math.hypot(c.x - head.x, c.y - head.y) <= head.r * (this.on ? KEEP : 1);

    const v = dt > 0 && inHead ? moved / d / dt : 0;
    this.speed += (v - this.speed) * Math.min(1, dt * 3);
    this.vx += ((dt > 0 && inHead ? mx / d / dt : 0) - this.vx) * Math.min(1, dt * 10);

    if (!this.on) {
      this.energy = Math.max(0, this.energy - FORGET * dt);
      if (inHead) this.energy += moved / d;
      const need = this.afterT >= 0 ? START_AGAIN : START;
      if (allowed && inHead && this.energy >= need) this.begin();
    } else {
      this.away = inHead ? 0 : this.away + dt;
      this.still = moved > 0.5 ? 0 : this.still + dt;
      if (this.away > LEAVE || this.still > REST) this.end();
    }

    const p = this.pat;
    if (!p) return null;
    // 手が離れた瞬間に、体がぱっと起き上がらないよう、ゆるみはじめはゆっくり
    const loosen = 6 * smooth((this.time - this.endedAt) / LOOSEN);
    p.k += ((this.on ? 1 : 0) - p.k) * Math.min(1, dt * (this.on ? 9 : loosen));
    // 手の場所へ、ばねで少し遅れてついていく（行きすぎて戻るので、頭がゆれて見える）
    const to = this.on && c ? clamp((c.x - head.x) / head.r, -1, 1) : 0;
    this.swayV += (130 * (to - p.sway) - 13 * this.swayV) * dt;
    p.sway = clamp(p.sway + this.swayV * dt, -1.4, 1.4);
    p.stroke = clamp(this.vx / STROKE, -1.6, 1.6);
    const ruffle = this.on ? smooth((this.speed - RUFFLE_FROM) / (RUFFLE_FULL - RUFFLE_FROM)) : 0;
    p.ruffle += (ruffle - p.ruffle) * Math.min(1, dt * 5);
    p.hand = this.on && c ? { dx: (c.x - feet.x) / meter, above: (feet.y - c.y) / meter } : null;

    let mood = p.mood;
    if (this.on) {
      p.t += dt;
      // わしゃわしゃされているあいだは、とろけない（少し戻る）
      this.meltT = Math.max(0, this.meltT + dt * (this.fed ? -2 : 1 - 2.5 * p.ruffle));
      this.tickled = p.ruffle > (this.tickled ? 0.25 : 0.55);
      this.countStrokes(c, mx, moved / d);
    }
    p.melt = smooth((this.meltT - MELT_FROM) / MELT_TIME);
    if (this.on) {
      mood =
        this.jolt && p.t < JOLT
          ? "startled"
          : this.fed
            ? "enough"
            : this.tickled
              ? "tickled"
              : p.melt > 0.85
                ? "sleepy"
                : p.melt > 0.3
                  ? "melty"
                  : "smile";
    } else if (this.afterT >= 0) {
      this.afterT += dt;
      p.after = smooth(Math.min(this.afterT / 0.35, (AFTER - this.afterT) / 0.5));
      if (this.afterT >= AFTER) {
        this.afterT = -1;
        this.endedAt = this.time;
      }
    }
    if (this.on || this.afterT < 0) p.after += (0 - p.after) * Math.min(1, dt * 8);
    if (mood !== p.mood) {
      p.mood = mood;
      this.onEvent?.({ type: "mood", mood });
    }
    if (!this.on && this.afterT < 0 && p.k < 0.01 && p.after < 0.01) this.pat = null;
    return this.pat;
  }

  private begin() {
    // 少し前まで撫でられていたら、続きとみなす
    const again = this.pat !== null || this.time - this.endedAt < AGAIN;
    this.on = true;
    this.fed = false;
    this.energy = 0;
    this.away = this.still = 0;
    this.afterT = -1;
    this.strokeDir = this.strokeLen = this.travel = 0;
    this.jolt = !again;
    if (!again) this.meltT = 0;
    this.pat ??= { k: 0, t: 0, sway: 0, stroke: 0, ruffle: 0, melt: 0, mood: "smile", after: 0, hand: null };
    if (!again) this.pat.t = 0;
    this.pat.mood = this.jolt ? "startled" : "smile";
    this.onEvent?.({ type: "start" });
    this.onEvent?.({ type: "mood", mood: this.pat.mood });
  }

  private end() {
    const p = this.pat;
    this.on = false;
    this.tickled = false;
    this.endedAt = this.time;
    if (!p) return;
    let after: "more" | "shy" | null = null;
    if (p.t >= AFTER_MIN && !this.fed) {
      after = p.t >= LONG || p.melt > 0.3 ? "more" : "shy";
      this.afterT = 0;
      p.mood = after;
    }
    this.onEvent?.({ type: "end", after });
    if (after) this.onEvent?.({ type: "mood", mood: after });
  }

  /** 手の往復を数える。向きが変わるたび（同じ向きに動かしつづけているときは、直径ぶん動くたび）に stroke を知らせる */
  private countStrokes(c: { x: number; y: number } | null, mx: number, moved: number) {
    const p = this.pat;
    if (!c || !p) return;
    this.travel += moved;
    const dir = Math.abs(mx) > 0.5 ? Math.sign(mx) : 0;
    let stroke = false;
    if (dir !== 0 && dir !== this.strokeDir) {
      stroke = this.strokeLen > 0.25;
      this.strokeDir = dir;
      this.strokeLen = 0;
    }
    this.strokeLen += moved;
    if (this.travel > 1.1) stroke = true;
    if (!stroke) return;
    this.travel = 0;
    this.onEvent?.({ type: "stroke", x: c.x, y: c.y, mood: p.mood });
  }
}
