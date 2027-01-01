// ネムが会話の中で、踊る・曲に乗る・やめる・断るを自分で決めたときの、体の側（決定 093）。
// 何をするかは頭脳が道具で決め（src-tauri/src/will/body.rs）、ここは「いつ始めるか・何が先か」だけを決める。拍合わせ・動き・曲の終わりは actor/groove.ts に任せる。
//
// 強い順：使う人の「やめて」 → 会話の中で決めたこと（その曲が終わるまで） → 使う人が曲に決めた踊り（決定 054） → 意思の踊り（will.ts） → 自動で曲に乗る動き
// - 踊りは、返事を言い終えてから始める。やめるのは、すぐ
// - 踊りを覚えていない曲では、踊らずに曲に乗る。曲がなければ、覚えている踊りを少し踊る

import type { SongChoice } from "./actor/groove";
import type { HumWhy } from "./hum";

/** 頭脳が選べること（src-tauri/src/will/body.rs の What と同じ） */
export type DanceWhat = "dance" | "groove" | "stop" | "decline" | "hum";
/** 体の答え（body.rs の Answer と同じ）。頭脳には、body.rs がことばにして返す */
export type DanceAnswer = "danceSong" | "danceAlone" | "grooveInstead" | "groove" | "stopped" | "declined" | "noMusic" | "noDance" | "held" | "hum" | "humOff" | "noHumVoice" | "humMusic" | "humEnough";
/** 体が何をしているか（body.rs の Doing と同じ） */
export type Doing = "dance" | "danceAlone" | "groove" | "hum" | "walk" | "nap" | "phone" | "sit" | "stand" | "held";
/** 頭脳に渡す体の様子（body.rs の Body と同じ） */
export interface BodyNow {
  doing: Doing;
  /** 話を聞くために止まっている（doing は、止まる前にしていたこと） */
  paused: boolean;
  music: boolean;
  /** 何回めに聞く曲か */
  round: number | null;
  /** 流れている曲に、覚えている踊りがあるか */
  songDance: boolean;
  dances: number;
  /** 口ずさめるか（設定・声・曲） */
  canHum: boolean;
  choice: SongChoice | null;
  /** 踊ると決めて、返事を言い終えるのを待っている */
  pending: boolean;
}

/** 体に頼むこと */
export interface DanceStage {
  /** 曲が流れているか・何回めに聞く曲か・その曲の踊りを覚えているか */
  readonly music: boolean;
  readonly round: number | undefined;
  readonly songDance: boolean;
  /** 覚えている踊りの数 */
  readonly dances: number;
  /** その曲をどうするか */
  readonly song: SongChoice | null;
  chooseSong(what: SongChoice | null): void;
  readonly doing: Doing;
  /** 話している（吹き出しか声が出ている） */
  readonly talking: boolean;
  /** 曲なしで踊る・それをやめる。始められなければ、alone は false を返す */
  alone(): boolean;
  readonly dancingAlone: boolean;
  endAlone(): void;
  /** 短い鼻歌を口ずさむ（hum.ts）。humWhy は、口ずさめないわけ */
  readonly humWhy: HumWhy | null;
  readonly humming: boolean;
  /** 今日は、自分からはもう口ずさまないか */
  readonly humEnough: boolean;
  /** own なら、頼まれずに自分から */
  hum(own: boolean): boolean;
  endHum(): void;
}

/** 話し終えてから動き出すまで（秒） */
const AFTER = 1.2;
/** 返事を待つのは、長くてここまで（秒）。返事が来なければ、踊らずに終わる */
const REPLY_LIMIT = 180;
/** やめてと言われたら、これだけのあいだ、意思でも踊らない（秒。途中で止まったことの続きをしたくなる長さ＝will/core.rs の RESUME_FOR と同じ） */
const HUSH_STOP = 120 * 60;
/** 自分で断ったら、これだけのあいだ、意思でも踊らない（秒） */
const HUSH_DECLINE = 30 * 60;
/** 動き始められないとき（つかまれたなど）に待つ長さ（秒） */
const START_LIMIT = 20;

export class DanceChoice {
  /** これから踊る：返事を言い終えるのを待っている */
  private pending: { hum: boolean; own: boolean; music: boolean; round: number | undefined; quiet: number; waited: number } | null = null;
  /** 返事を待っている残り（秒） */
  private reply = 0;
  private hush = 0;
  /** 話しかけられる前にしていたこと */
  private before: Doing | null = null;

  constructor(private readonly stage: DanceStage) {}

  /** ネムの意思（will.ts）で踊ってよいか */
  get mayDance(): boolean {
    return this.hush <= 0 && this.pending === null;
  }

  /** 使う人が話しかけた：返事が来るまで、踊り始めない */
  spokenTo() {
    this.before ??= this.stage.doing;
    this.reply = REPLY_LIMIT;
    // 前の話で決めた踊りを、まだ始めていなければ、新しい話のあとまで待つ
    if (this.pending) this.pending.quiet = 0;
  }

  /** 返事が来た・返事をしないことにした */
  replied() {
    this.reply = 0;
    this.before = null;
  }

  /** 返事を止めた・失敗した：まだ始めていない踊りを取り消す。dancing なら（通話が始まった・使う人の気持ちが重い）、踊っている途中でもやめる */
  settle(dancing: boolean) {
    const { stage } = this;
    this.pending = null;
    if (!dancing) return this.replied();
    if (stage.dancingAlone) stage.endAlone();
    stage.endHum();
    if (stage.song === "dance") stage.chooseSong("groove");
  }

  choose(what: DanceWhat, own = false): DanceAnswer {
    const { stage } = this;
    if (what === "stop" || what === "decline") {
      this.pending = null;
      this.hush = Math.max(this.hush, what === "stop" ? HUSH_STOP : HUSH_DECLINE);
      if (stage.dancingAlone) stage.endAlone();
      if (what === "stop") stage.endHum();
      // 断るのは「踊らない」だけ。止まっているものを、また乗らせない
      if (stage.music && (what === "stop" || stage.song !== "still")) stage.chooseSong(what === "stop" ? "still" : "groove");
      return what === "stop" ? "stopped" : "declined";
    }
    if (stage.doing === "held") return "held";
    if (what === "hum") {
      if (stage.humWhy) return stage.humWhy;
      if (own && stage.humEnough) return "humEnough";
      this.pending = { hum: true, own, music: false, round: stage.round, quiet: 0, waited: 0 };
      return "hum";
    }
    if (what === "groove") {
      if (!stage.music) return "noMusic";
      this.pending = null;
      if (stage.dancingAlone) stage.endAlone();
      stage.chooseSong("groove");
      return "groove";
    }
    if (stage.music ? !stage.songDance : stage.dances === 0) {
      if (!stage.music) return "noDance";
      this.pending = null;
      stage.chooseSong("groove");
      return "grooveInstead";
    }
    this.hush = 0;
    this.pending = { hum: false, own: false, music: stage.music, round: stage.round, quiet: 0, waited: 0 };
    return stage.music ? "danceSong" : "danceAlone";
  }

  tick(dt: number) {
    const { stage, pending } = this;
    this.hush = Math.max(0, this.hush - dt);
    if (this.reply > 0) {
      this.reply -= dt;
      if (this.reply > 0) return;
      // 返事が来なかった
      this.pending = null;
      this.before = null;
      return;
    }
    if (!pending) return;
    if (stage.talking) {
      pending.quiet = 0;
      return;
    }
    pending.quiet += dt;
    if (pending.quiet < AFTER) return;
    if (pending.hum) {
      this.pending = null;
      stage.hum(pending.own);
      return;
    }
    if (pending.music) {
      this.pending = null;
      // 待っているあいだに、曲が終わった・替わったら、踊らない（決めたのは、あの曲のこと）
      if (stage.music && stage.round === pending.round) stage.chooseSong("dance");
      return;
    }
    // 曲なしで踊ろうとしていたら、曲が鳴り始めた：曲に譲る。踊りを覚えている曲なら、それを踊る
    if (stage.music) {
      this.pending = null;
      if (stage.songDance) stage.chooseSong("dance");
      return;
    }
    pending.waited += dt;
    if (stage.alone() || pending.waited > START_LIMIT) this.pending = null;
  }

  /** 頭脳に渡す体の様子 */
  now(): BodyNow {
    const { stage } = this;
    const paused = this.before !== null && this.before !== stage.doing;
    return { doing: paused ? this.before! : stage.doing, paused, music: stage.music, round: stage.round ?? null, songDance: stage.songDance, dances: stage.dances, canHum: stage.humWhy === null, choice: stage.song, pending: this.pending !== null };
  }
}
