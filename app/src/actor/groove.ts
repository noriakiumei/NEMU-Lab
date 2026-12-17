import type { Groove } from "../character";
import type { Music } from "../backend";
import { clamp } from "../stage";

// 曲に合わせて体を揺らす（`groove`。#204）の時間割。曲を聞いているか・テンポ・拍の位置は Rust（src-tauri/src/music/）が送ってくる。
// ここで決めるのは「いつ乗るか・どう乗るか・どれだけ乗るか」だけ。見せ方（骨の角度）はキャラの体に任せる。
//
// - 曲が鳴り始めたら、必ず乗る：一瞬「お？」と気づいてから、まず頭でうなずき、ひざ、左右の揺れの順に加わる
// - そのあとは、乗ったり休んだりをくり返す。乗り方（うなずくだけ・左右に揺れる・全身で・体を横にゆったり揺らす）も毎回変える。
//   ゆっくりの曲（BPM 低め）では、体を横にゆったり揺らす乗り方が多くなる
//   サビのように盛り上がると乗りやすく、静かになると休みやすい
// - 乗り始めは拍の少し前から（タメ）、やめるときは揺れが少しずつ小さくなって収まる（フォロースルー）
// - 拍に合わせられないとき（テンポが分からない・拍がはっきりしない）は、うなずきとひざを控えめにして、体を横にゆったり揺らす
// 時間の単位は、書いていなければ秒。拍は、体を揺らすテンポでの拍の数

/**
 * 体を揺らすテンポの範囲（BPM）。速い曲は半分の速さ、遅い曲は倍の速さで揺れる（人もそうする）。
 * 150 くらいの曲（future bass など）は、半分にせず毎拍ちゃんとノる
 */
const TEMPO_MAX = 165;
const TEMPO_MIN = 56;
/** これより遅い曲は、ゆっくりの曲とみなす（曲そのもののテンポで。半分の速さで揺れる速い曲は、ゆっくりではない） */
const SLOW_BPM = 96;
/** テンポが分からないときのテンポ */
const FREE_BPM = 92;
/** これより拍がはっきりしていれば、拍に合わせる */
const LOCK = 0.15;
/** 拍の位置を、送られてきた拍へ寄せる速さ。急に寄せると動きがかくっとするので、少しずつ */
const PULL = 2.5;
/** テンポを、送られてきたテンポへ寄せる速さ */
const TEMPO_FOLLOW = 2;
/** 送られてこなくなったら、曲が止まったとみなすまで（アプリの中の不具合で止まったときのため） */
const STALE = 1.5;
/** 体の動きが音より遅れて見えないよう、少し先の拍を見る（拍の数） */
const AHEAD = 0.04;
/** 鳴り始めに気づく長さ */
const NOTICE: [number, number] = [0.5, 0.8];
/** 鳴り始めに必ず乗る長さ（拍） */
const INTRO_BEATS: [number, number] = [16, 28];
/** 乗る長さ（拍）と、休む長さ */
const GROOVE_BEATS: [number, number] = [12, 40];
const REST: [number, number] = [3.5, 14];
/** 盛り上がっている・静かとみなす大きさ（ここ十数秒の平均の何倍か） */
const HYPE = 1.15;
const CALM = 0.8;
/** 盛り上がったときに休みをやめる・静かなときに乗るのをやめる、1 秒あたりの見込み */
const HYPE_CHANCE = 0.35;
const CALM_CHANCE = 0.12;
/** 休みのうち、かすかにうなずき続ける割合 */
const FAINT_CHANCE = 0.4;
/** 乗り始め・やめるときに、大きさが変わる速さ（1 拍あたり）。ほかの動きが始まったときは、すぐやめる */
const EASE_IN = 0.9;
const EASE_OUT = 0.55;
const EASE_AWAY = 6;

type Phase = "off" | "notice" | "intro" | "groove" | "rest";

/** 乗り方。うなずき・ひざ・左右の揺れ・横にゆったり揺れる度合い（0〜1）と、目を細めるか */
interface Style {
  nod: number;
  bounce: number;
  sway: number;
  drift: number;
  bliss: boolean;
}

/** 乗り方の候補と、選ばれやすさ（ふつうの曲・ゆっくりの曲） */
const STYLES: [Style, number, number][] = [
  [{ nod: 1, bounce: 0.25, sway: 0.15, drift: 0, bliss: false }, 3, 1], // うなずくだけ
  [{ nod: 0.55, bounce: 0.35, sway: 1, drift: 0, bliss: false }, 3, 0.5], // 左右に揺れる
  [{ nod: 0.85, bounce: 1, sway: 0.6, drift: 0, bliss: false }, 2, 0], // 全身で
  [{ nod: 0.7, bounce: 0.5, sway: 0.9, drift: 0, bliss: true }, 2, 0.5], // 目を細めて、拍で揺れる
  [{ nod: 0.35, bounce: 0.1, sway: 0, drift: 1, bliss: false }, 1, 4], // 体を横にゆったり揺らす
  [{ nod: 0.25, bounce: 0, sway: 0, drift: 1, bliss: true }, 1, 3], // 目を細めて、横にゆったり
];
const INTRO: Style = { nod: 0.9, bounce: 0.75, sway: 0.7, drift: 0, bliss: false };
/** ゆっくりの曲の鳴り始めと、テンポがまだ分からないとき */
const INTRO_SLOW: Style = { nod: 0.4, bounce: 0.15, sway: 0, drift: 1, bliss: false };
const FAINT: Style = { nod: 0.25, bounce: 0, sway: 0, drift: 0, bliss: false };
const STILL: Style = { nod: 0, bounce: 0, sway: 0, drift: 0, bliss: false };

const between = ([a, b]: [number, number]) => a + Math.random() * (b - a);
const smooth = (x: number) => {
  const u = clamp(x, 0, 1);
  return u * u * (3 - 2 * u);
};
/** 差を、-period/2〜period/2 にする */
const wrap = (d: number, period: number) => d - period * Math.round(d / period);

export class GrooveClock {
  /** 曲が鳴り始めた（待機の動きをやめるのに使う） */
  onSongStart?: () => void;

  private music: Music | null = null;
  private heardAt = 0;
  private song = 0;
  private phase: Phase = "off";
  /** いまの段階の残り（notice・rest は秒、intro・groove は拍） */
  private left = 0;
  /** intro・groove を始めてからの拍 */
  private into = 0;
  /** 拍の始まりを待ってから乗り始める */
  private waitBeat = false;
  private style: Style = STILL;
  private time = 0;
  private beat = 0;
  private tempo = FREE_BPM;
  private energy = 1;
  private nod = 0;
  private bounce = 0;
  private sway = 0;
  private drift = 0;
  private bliss = 0;
  private noticeT = -1;

  /** 曲が流れていて、乗るつもりでいる（ほかの動きが終わるのを待っているときも） */
  get wants(): boolean {
    return this.phase === "notice" || this.phase === "intro" || this.phase === "groove";
  }

  /** いま体が揺れているか */
  get moving(): boolean {
    return Math.max(this.nod, this.bounce, this.sway, this.drift) > 0.02 || this.noticeT >= 0;
  }

  /** ゆっくりの曲か。テンポが分からないあいだは、体を揺らすテンポで見る */
  private get slow(): boolean {
    const m = this.music;
    return (m && m.bpm > 0 ? m.bpm : this.tempo) < SLOW_BPM;
  }

  /** 体を揺らすテンポ（BPM） */
  get bpm(): number {
    return this.tempo;
  }

  /** Rust から届いた曲の様子 */
  setMusic(music: Music) {
    if (music.playing && music.song !== this.song) {
      this.song = music.song;
      this.startSong();
    }
    if (!music.playing) this.stopSong();
    this.music = music;
    this.heardAt = this.time;
  }

  private startSong() {
    this.phase = "notice";
    this.left = between(NOTICE);
    this.noticeT = 0;
    this.onSongStart?.();
  }

  private stopSong() {
    this.phase = "off";
    this.music = null;
  }

  /** 1 コマ進める。allowed は、いま揺れてよいか（ほかの動きをしているあいだは揺れない）。揺れていなければ null */
  update(dt: number, allowed: boolean): Groove | null {
    this.time += dt;
    const m = this.music;
    if (m && this.time - this.heardAt > STALE) this.stopSong();
    const locked = !!m && m.bpm > 0 && m.confidence >= LOCK;
    // テンポ：体を揺らすのに合う速さにそろえる（倍・半分）
    let scale = 1;
    if (locked) {
      scale = m.bpm > TEMPO_MAX ? 0.5 : m.bpm < TEMPO_MIN ? 2 : 1;
      this.tempo += (m.bpm * scale - this.tempo) * Math.min(1, dt * TEMPO_FOLLOW);
    }
    const beatBefore = this.beat;
    this.beat += (dt * this.tempo) / 60;
    if (locked) {
      // 送られてきた拍の位置（送られてから進んだ分も足す）に、少しずつ寄せる。半分の速さで揺れるときは、近いほうの拍にそろえる
      const heard = m.phase + ((this.time - this.heardAt) * m.bpm) / 60 + AHEAD / scale;
      const step = Math.min(scale, 1);
      this.beat += wrap(heard * scale - this.beat, step) * Math.min(1, dt * PULL);
    }
    if (m) this.energy += (m.energy - this.energy) * Math.min(1, dt);
    const beats = this.beat - beatBefore;
    const crossed = (at: number) => Math.floor(beatBefore - at) !== Math.floor(this.beat - at);

    switch (this.phase) {
      case "notice":
        this.left -= dt;
        if (this.left <= 0) this.begin("intro", INTRO, between(INTRO_BEATS));
        break;
      case "intro":
      case "groove":
        if (!this.waitBeat) {
          this.into += beats;
          this.left -= beats;
        }
        if (this.phase === "groove" && this.energy < CALM && Math.random() < dt * CALM_CHANCE) this.left = 0;
        if (this.left <= 0) this.rest();
        break;
      case "rest":
        this.left -= dt;
        if (this.energy > HYPE && Math.random() < dt * HYPE_CHANCE) this.left = 0;
        if (this.left <= 0) this.begin("groove", pick(this.slow), between(GROOVE_BEATS));
        break;
      case "off":
        break;
    }
    // 乗り始めは、拍の少し前（タメ）から
    if (this.waitBeat && crossed(-0.35)) this.waitBeat = false;

    // 鳴り始めの乗り方は、テンポが分かってから決める（分かるまでは、横にゆったり揺れる）
    if (this.phase === "intro") this.style = locked && !this.slow ? INTRO : INTRO_SLOW;
    const on = this.phase !== "off" && this.phase !== "notice" && !this.waitBeat && allowed;
    const s = on ? this.style : STILL;
    // 拍に合わせられないときは、うなずきとひざを控えめに
    const sure = locked ? 1 : 0.4;
    const loud = clamp(0.75 + 0.25 * this.energy, 0.7, 1.1);
    // 鳴り始めは、頭から入り、ひざ・左右の揺れがあとから加わる
    const layer = this.phase === "intro" ? this.into : Infinity;
    // 拍に合わせられないときは、拍で揺れる代わりに、横にゆったり揺れる
    const sway = locked ? s.sway : 0;
    const drift = locked ? s.drift : Math.max(s.drift, s.sway);
    const want = {
      nod: s.nod * loud * (locked ? 1 : 0.6),
      bounce: s.bounce * loud * sure * smooth((layer - 1.5) / 2),
      sway: sway * loud * smooth((layer - 3) / 3),
      drift: drift * loud * smooth((layer - 1) / 3),
    };
    const perBeat = (this.tempo / 60) * dt;
    const ease = (now: number, target: number, speed = 1) =>
      now +
      (target - now) *
        Math.min(1, target > now ? perBeat * EASE_IN * speed : allowed ? perBeat * EASE_OUT * speed : dt * EASE_AWAY);
    this.nod = ease(this.nod, want.nod);
    this.bounce = ease(this.bounce, want.bounce);
    this.sway = ease(this.sway, want.sway);
    // 横にゆったり揺れるのは、入りも収まりもゆっくり
    this.drift = ease(this.drift, want.drift, 0.6);
    this.bliss += ((on && s.bliss ? 1 : 0) - this.bliss) * Math.min(1, dt * 1.5);
    if (this.noticeT >= 0) {
      this.noticeT += dt;
      if (this.noticeT > 1.4 || !allowed) this.noticeT = -1;
    }
    const notice = this.noticeT >= 0 ? Math.sin(Math.PI * smooth(this.noticeT / 1.4)) : 0;
    if (!this.moving && this.bliss < 0.01) return null;
    return {
      beat: this.beat,
      nod: this.nod,
      bounce: this.bounce,
      sway: this.sway,
      drift: this.drift,
      notice,
      bliss: this.bliss,
      legs: 1,
    };
  }

  private begin(phase: "intro" | "groove", style: Style, beats: number) {
    this.phase = phase;
    this.style = style;
    this.left = beats;
    this.into = 0;
    this.waitBeat = true;
  }

  private rest() {
    this.phase = "rest";
    this.left = between(REST);
    this.style = Math.random() < FAINT_CHANCE ? FAINT : STILL;
    this.waitBeat = false;
  }
}

/** 次の乗り方を選ぶ。ゆっくりの曲では、横にゆったり揺れる乗り方が選ばれやすい */
function pick(slow: boolean): Style {
  const weight = (entry: (typeof STYLES)[number]) => (slow ? entry[2] : entry[1]);
  const total = STYLES.reduce((sum, e) => sum + weight(e), 0);
  let r = Math.random() * total;
  for (const e of STYLES) {
    r -= weight(e);
    if (r <= 0) return e[0];
  }
  return STYLES[0][0];
}
