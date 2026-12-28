// ネムの意思（決定 073）。何をしたいかは Rust（src-tauri/src/will/）が決め、ここは、体が空いているときに聞いて、
// つぶやいて、今ある動きで見せて、し終えたか・途中で止まったかを知らせる。
// 指示・会話・作業・つかむ・家に戻るなどが来たら、すぐやめる（stop）。やめたことは、あとで続きをしたくなることがある。

import type { IdleAct } from "./character";
import type { Scene } from "./actor/scene";

/** 設定（localStorage）。off・low・mid・high */
export const WILL_KEY = "nemu.will";
/** 設定画面の「意思を試す」が、意思の種類を書く（storage のイベントで届く） */
export const WILL_TRY_KEY = "nemu.will.try";
/** チャットの入力欄に打つたびに、チャットの画面が時刻を書く（中身は書かない） */
export const CHAT_TYPING_KEY = "nemu.chat.typing";
export type WillLevel = "off" | "low" | "mid" | "high";
export const WILL_DEFAULT: WillLevel = "low";

export function readWillLevel(value: string | null): WillLevel {
  return value === "off" || value === "low" || value === "mid" || value === "high" ? value : WILL_DEFAULT;
}

/** 体での見せ方（src-tauri/src/will/kinds.rs の Act と同じ） */
export type WillAct = { do: "idle"; with: IdleAct } | { do: "walk" | "sit" | "stand" | "dance" | "hum" | "call" | "notYet" };
export type Will = { id: number; words: string; say: boolean; act: WillAct };
export type Senses = { scene: Scene; sitting: boolean; canSit: boolean; standUp: boolean; walk: boolean; dance: boolean; hum: boolean; pace: Exclude<WillLevel, "off"> };

/** どう終わったか。never は、始められなかった（眺めるものがないなど） */
export type WillEnd = "done" | "stopped" | "never";

/** 意思を決めるところ（Tauri では Rust のコマンド） */
export interface WillMind {
  think(senses: Senses, kind?: string): Promise<Will | null>;
  finished(id: number, how: WillEnd): void;
  cared(much: number, talk: boolean): void;
}

/** 意思を見せるために、体とまわりに頼むこと */
export interface WillStage {
  /** 体が空いていて、自分から動いてよい */
  readonly free: boolean;
  /** つぶやいたあと、動き出す直前に見直す：打ち始めた・話し始めた・曲が鳴り始めたなどなら false */
  readonly ready: boolean;
  /** していることを、いますぐやめるとき（つかまれた・家に戻った・踊っている途中で使う人が打ち始めたなど） */
  readonly blocked: boolean;
  /** 本物の曲が流れているか。曲があるときは、意思の踊り（曲なし）をやめて、曲に合わせるのに譲る */
  readonly music: boolean;
  readonly senses: Omit<Senses, "pace">;
  say(words: string): void;
  idle(act: IdleAct): void;
  /** いましている待機の動き */
  readonly idling: IdleAct | null;
  /** 居眠りから起きる */
  wake(): void;
  walk(): void;
  readonly walking: boolean;
  /** 最後の散歩を、おしまいまでしたか */
  readonly walked: boolean;
  endWalk(): void;
  seat(on: boolean): void;
  dance(): void;
  readonly dancing: boolean;
  endDance(): void;
  /** 短い鼻歌を口ずさむ（hum.ts） */
  hum(): void;
  readonly humming: boolean;
  endHum(): void;
}

/** 考える間隔（秒） */
const THINK_EVERY = 5;
/** つぶやいてから動き出すまで（秒）。先に気持ちが見えてから動く */
const BEFORE = 0.8;
/** 始まるのを待つ長さ（秒） */
const START_WAIT = 15;
/** これより早く終わった待機の動きは、途中で切れたとみなす（秒） */
const CUT = 2;
/** 居眠りは終わりがないので、これだけ眠ったら起きる（秒） */
const NAP = 120;
/** 立ち上がるのを待つ長さ（秒） */
const STAND_UP = 2;
/** かまわれたことを知らせる間隔（秒） */
const CARE_GAP = 3;

type Doing = { will: Will; t: number; started: boolean; shown: number };

export class WillRunner {
  private wait = THINK_EVERY;
  private asking = false;
  private token = 0;
  private doing: Doing | null = null;
  private sinceCare = Infinity;

  constructor(
    private readonly mind: WillMind,
    private readonly stage: WillStage,
    private readonly level: () => WillLevel,
  ) {}

  /** いま、意思で動いているか */
  get active(): boolean {
    return this.doing !== null;
  }

  /** 指示・会話などが来た：していることをやめる */
  stop() {
    this.token++; // 聞いている途中の答えも、使わない
    this.asking = false;
    const doing = this.doing;
    if (!doing) return;
    this.doing = null;
    if (doing.started && doing.will.act.do === "dance") this.stage.endDance();
    if (doing.started && doing.will.act.do === "hum") this.stage.endHum();
    if (doing.started && doing.will.act.do === "walk") this.stage.endWalk();
    this.mind.finished(doing.will.id, "stopped");
  }

  /** 使う人にかまってもらった（撫でる・クリック・チャット）。`talk` は、チャットか */
  cared(much: number, talk = false) {
    if (this.sinceCare < CARE_GAP) return;
    this.sinceCare = 0;
    this.mind.cared(much, talk);
  }

  /** 確かめるため：待たずに、この種類の意思を出す */
  try(kind: string) {
    this.stop();
    void this.ask(kind);
  }

  tick(dt: number) {
    this.sinceCare += dt;
    if (this.doing) {
      if (this.stage.blocked || ((this.doing.will.act.do === "dance" || this.doing.will.act.do === "hum") && this.stage.music)) this.stop();
      else this.step(this.doing, dt);
      return;
    }
    this.wait -= dt;
    if (this.wait > 0) return;
    this.wait = THINK_EVERY;
    if (this.level() !== "off" && this.stage.free) void this.ask();
  }

  private async ask(kind?: string) {
    if (this.asking && !kind) return;
    this.asking = true;
    const token = ++this.token;
    const level = this.level();
    const will = await this.mind.think({ ...this.stage.senses, pace: level === "off" ? "low" : level }, kind).catch((error) => {
      console.error("意思を決められなかった", error);
      return null;
    });
    if (token === this.token) this.asking = false;
    if (!will) return;
    // 聞いているあいだに指示が来た・ふさがった
    if (token !== this.token || (!kind && !this.stage.free)) {
      if (will.act.do !== "notYet") this.mind.finished(will.id, "stopped");
      return;
    }
    if (will.say) this.stage.say(will.words);
    if (will.act.do !== "notYet") this.doing = { will, t: will.say ? -BEFORE : 0, started: false, shown: 0 };
  }

  private step(doing: Doing, dt: number) {
    doing.t += dt;
    if (doing.t < 0) return;
    const { act } = doing.will;
    if (!doing.started) {
      if (!this.stage.ready) {
        this.stop();
        return;
      }
      // 歩く・踊るのに座っていたら、先に立つ（ふだんは、立っているときしか思わない。「意思を試す」のとき）
      if ((act.do === "walk" || act.do === "dance") && this.stage.senses.sitting) {
        this.stage.seat(false);
        doing.t = -STAND_UP;
        return;
      }
      doing.started = true;
      this.start(act);
      return;
    }
    if (act.do === "sit" || act.do === "stand" || act.do === "call") {
      if (doing.t > 2) this.finish(doing, "done");
      return;
    }
    const on = act.do === "idle" ? this.stage.idling === act.with : act.do === "walk" ? this.stage.walking : act.do === "hum" ? this.stage.humming : this.stage.dancing;
    if (on) doing.shown += dt;
    if (doing.shown === 0) {
      if (doing.t > START_WAIT) this.finish(doing, "never");
    } else if (on) {
      if (act.do !== "idle" || doing.shown < NAP) return;
      this.stage.wake();
      this.finish(doing, "done");
    } else {
      const whole = act.do === "walk" ? this.stage.walked : act.do === "dance" || doing.shown >= CUT;
      this.finish(doing, whole ? "done" : "stopped");
    }
  }

  private start(act: WillAct) {
    switch (act.do) {
      case "idle":
        return this.stage.idle(act.with);
      case "walk":
        return this.stage.walk();
      case "sit":
      case "stand":
        return this.stage.seat(act.do === "sit");
      case "dance":
        return this.stage.dance();
      case "hum":
        return this.stage.hum();
    }
  }

  private finish(doing: Doing, how: WillEnd) {
    if (this.doing !== doing) return;
    this.doing = null;
    this.mind.finished(doing.will.id, how);
  }
}

/** ブラウザだけで開いたとき（npm run dev）：自分からは何もせず、「意思を試す」で頼んだものだけ、見本を返す */
export function mockWillMind(): WillMind {
  let id = 0;
  const samples: Record<string, Omit<Will, "id" | "say">> = {
    stretch: { words: "よし、のびる", act: { do: "idle", with: "stretch" } },
    walk: { words: "あれ気になる。見てくる", act: { do: "walk" } },
    sit: { words: "座ろうかな", act: { do: "sit" } },
    hum: { words: "なんか、口ずさみたい", act: { do: "hum" } },
    dance: { words: "なんか踊りたい", act: { do: "dance" } },
    nap: { words: "寝る。5 分だけ", act: { do: "idle", with: "doze" } },
    eat: { words: "おなかすいた。Uber 頼みたい", act: { do: "notYet" } },
  };
  return {
    think: async (_, kind) => (kind && samples[kind] ? { id: ++id, say: true, ...samples[kind] } : null),
    finished: () => {},
    cared: () => {},
  };
}
