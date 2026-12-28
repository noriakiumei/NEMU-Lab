// 触られたこと（なでる・クリック・回す・運ぶ）への反応（決定 098）。体が動くこと（なでられる・はねる・回る・置かれる）は、いつも前のまま起きる。
// ここで変わるのは、そのあとの返し（ことば・顔・離れること）だけ。何を返すかは Rust（src-tauri/src/will/heed.rs）が、続いた回数・気分・眠さで選ぶ。
//
// - 「前のまま」の設定・選べなかったときは、前からある返しにする
// - なでられ続けているあいだは、Rust が言った長さがたってから選び直す（途中から「もういい」になることがある）
// - 回された・運ばれたは、体が落ち着いてから返す。落ち着かなければ、何もしない

import type { Emotion } from "./messages";
import { within, type HeedAnswer, type HeedReact, type HeedSeen } from "./heed";

export type TouchWhat = "pat" | "click" | "spin" | "carry";

export interface TouchStage {
  /** 触られたことへの返しを、ネムが決めるか（設定・キャラ・デスクトップにいるか） */
  readonly decides: boolean;
  /** 新しい反応を始めてよい（回された・運ばれたあと） */
  readonly ready: boolean;
  /** 待機の動き・歩くことを始めてよい */
  readonly free: boolean;
  /** 使う人が通話しているか（前に調べた答えを、すぐ返す） */
  calling(): Promise<boolean>;
  face(emotion: Emotion): void;
  /** ことばを言う。`over` なら、出ている吹き出しに替えて言う。言えなければ false */
  say(words: string, over: boolean): boolean;
  /** 触った人のほうを、少し見る。`head` なら顔も */
  look(head: boolean): boolean;
  tilt(): void;
  leave(): void;
  /** なでられている顔・余韻を、もういい、という形にする（false なら、元に戻す） */
  enough(on: boolean): void;
  /** 選んだ返しを、見せられなかった */
  missed(answer: HeedAnswer): void;
}

/** 回された・運ばれたあと、返すまで待つ長さと、それより遅れたらやめる長さ（秒） */
const SETTLE = 0.9;
const GIVE_UP = 5;
/** 離れると決めて手が離れてから、歩けるようになるのを待つ長さ（秒） */
const LEAVE_IN = 5;
/** クリックは、これだけ待って選べなければ、いつもの返しにする（ミリ秒） */
const SLOW = 600;
/** なでられている途中で止められたあと、選び直すまで（秒） */
const AFTER_STOP = 60;

export class Touch {
  /** なでられているあいだの、いまの返しと、選び直すまで（秒）。なでられていなければ null */
  private pat: { react: HeedReact | null; wait: number; asking: boolean } | null = null;
  /** いちばん最後の、なでられたときの返し（手が離れたあとの余韻のセリフにも使う） */
  private last: HeedReact | null = null;
  private pending: { what: "spin" | "carry"; t: number } | null = null;
  private leaving: { left: number; answer: HeedAnswer } | null = null;
  private token = 0;
  /** 選ぶ前・選べなかったときに、声を出してよいかを見る */
  private call = false;

  constructor(
    private readonly choose: (seen: HeedSeen) => Promise<HeedAnswer | null>,
    private readonly stage: TouchStage,
    private readonly slow = SLOW,
  ) {}

  /** なでられたときの、いつものセリフを言ってよいか */
  get chatty(): boolean {
    return !this.stage.decides || (this.last === null ? !this.call : this.last === "usual");
  }

  /** `real` は、使う人の手か（「動きを見る」の見本なら false：いつもの返しにして、回数にも数えない） */
  patBegan(real = true) {
    this.last = null;
    this.pending = null;
    this.stay();
    this.call = false;
    this.pat = real ? { react: null, wait: 0, asking: false } : null;
    if (real && this.stage.decides) void this.checkCall();
    this.tick(0);
  }

  patEnded() {
    this.pat = null;
  }

  /** クリックされた。`usual` は、いつもの返し */
  async clicked(usual: () => void) {
    if (!this.stage.decides) return usual();
    const token = ++this.token;
    const [answer] = await Promise.all([this.ask("click", null, this.slow), this.checkCall()]);
    // 待っているあいだに、ほかの指示・セリフが来た、いなくなった
    if (token !== this.token || !this.stage.decides) return answer ? this.stage.missed(answer) : undefined;
    if (answer && answer.react !== "usual") this.show(answer, true);
    else if (!answer && this.call) this.stage.look(true);
    else usual();
  }

  /** 回された・運ばれて置かれた */
  moved(what: "spin" | "carry") {
    if (this.stage.decides) this.pending = { what, t: 0 };
  }

  /** ほかの指示が来た・いなくなった：待っている返しを取り消す */
  cancel() {
    this.token++;
    this.pending = null;
    this.stay();
  }

  /** 離れるのを、やめる */
  private stay() {
    if (this.leaving) this.stage.missed(this.leaving.answer);
    this.leaving = null;
  }

  /** 使う人に止められた・設定が変わった：なでられている途中なら、あとは黙っている */
  stop() {
    this.cancel();
    if (this.pat) this.pat = { react: "mute", wait: AFTER_STOP, asking: false };
    this.last = "mute";
  }

  /** 設定が変わった */
  settings() {
    this.stop();
    this.stage.enough(false);
  }

  tick(dt: number) {
    const { pat, pending } = this;
    if (pat && this.stage.decides && !pat.asking && (pat.wait -= dt) <= 0) void this.askPat(pat);
    if (pending) {
      pending.t += dt;
      if (pending.t > GIVE_UP) this.pending = null;
      else if (pending.t >= SETTLE && this.stage.ready) {
        this.pending = null;
        void this.askMoved(pending.what);
      }
    }
    if (this.leaving && !this.pat) {
      this.leaving.left -= dt;
      if (this.stage.free) {
        this.leaving = null;
        this.stage.leave();
      } else if (this.leaving.left <= 0) this.stay();
    }
  }

  private async checkCall() {
    this.call = await Promise.race([this.stage.calling().catch(() => false), new Promise<boolean>((done) => setTimeout(done, this.slow, false))]);
  }

  private async askPat(pat: NonNullable<Touch["pat"]>) {
    pat.asking = true;
    const answer = await this.ask("pat", pat.react);
    pat.asking = false;
    pat.wait = answer?.again ?? 20;
    // 聞いているあいだに、手が離れた・なで直された・止められた
    if (!answer) return;
    if (this.pat !== pat || !this.stage.decides) return this.stage.missed(answer);
    const again = pat.react === answer.react;
    pat.react = this.last = answer.react;
    if (!again && answer.react !== "usual") this.show(answer, false);
  }

  private async askMoved(what: "spin" | "carry") {
    const token = ++this.token;
    const answer = await this.ask(what, null);
    if (!answer) return;
    if (token === this.token && this.stage.ready) this.show(answer, false);
    else this.stage.missed(answer);
  }

  private async ask(what: TouchWhat, now: HeedReact | null, slow?: number): Promise<HeedAnswer | null> {
    const answer = this.choose({ what, sudden: false, calm: null, now }).catch((error) => {
      console.error("反応を選べなかった", error);
      return null;
    });
    if (slow === undefined) return answer;
    return within(answer, slow, (a) => this.stage.missed(a));
  }

  private show(answer: HeedAnswer, over: boolean) {
    const { react, words } = answer;
    const { stage } = this;
    switch (react) {
      case "smile":
        return stage.face("happy");
      case "eyes":
        return stage.look(false) ? undefined : stage.missed(answer);
      case "glance":
        return stage.look(true) ? undefined : stage.missed(answer);
      case "tilt":
        return stage.free ? stage.tilt() : stage.missed(answer);
      case "enough":
        stage.enough(true);
        if (words && !stage.say(words, over)) stage.missed(answer);
        return;
      case "annoyed":
        stage.enough(true);
        return stage.face("angry");
      case "away":
        stage.enough(true);
        this.leaving = { left: LEAVE_IN, answer };
        return;
      default:
    }
  }
}
