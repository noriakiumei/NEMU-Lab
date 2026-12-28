// 気づいて、反応を選ぶ（決定 098）の、体の側。何に気づいて、どう反応するかは Rust（src-tauri/src/will/heed.rs）が選び、
// ここは「いつ聞くか・いつ見せるか・いつやめるか」だけを決める。
//
// - 続いていることは 1 件。始まったときに聞き、続いているあいだは、Rust が言った長さがたってから選び直す
// - 打っている・話している・つかまれているあいだは、新しい反応を始めない。空くまで待って、まだ続いていれば聞く
// - 曲に乗るかは、強さ（ride）だけを渡す。会話の中で決めたこと・曲に決めた踊りがあれば、そちらが勝つ（actor/groove.ts）
// - 設定で「前のまま」にした種類は、聞かずに、前の決まりで動く（曲は必ず乗る・ほかは何もしない）

import type { IdleAct } from "./character";
import type { Emotion } from "./messages";
import type { Ride } from "./actor/groove";

/** 設定（localStorage）。"before" なら前のまま。ほかは、ネムが決める */
export const HEED_MUSIC_KEY = "nemu.heed.music";
export const HEED_SOUND_KEY = "nemu.heed.sound";
export const HEED_TOUCH_KEY = "nemu.heed.touch";
export const HEED_BEFORE = "before";
export const heeds = (value: string | null) => value !== HEED_BEFORE;

/** heed.rs の What・React・Seen・Answer と同じ */
export type HeedWhat = "music" | "talk" | "other" | "call" | "pat" | "click" | "spin" | "carry";
export type HeedReact =
  | "ignore" | "eyes" | "later" | "pass" | "glance" | "listen" | "tilt" | "faint" | "groove" | "say" | "startle" | "smile" | "annoyed" | "away" | "nap" | "near" | "usual" | "mute" | "enough";
export interface HeedSeen {
  what: HeedWhat;
  sudden: boolean;
  calm: boolean | null;
  now: HeedReact | null;
}
export interface HeedAnswer {
  react: HeedReact;
  words: string | null;
  /** まだ続いていたら、これだけたってから、また選ぶ（秒） */
  again: number;
}
/** 何があったかの手がかり */
export interface HeedHints {
  sudden?: boolean;
  calm?: boolean | null;
}

/** 体に頼むこと */
export interface HeedStage {
  /** 新しい反応を始めてよい（打っていない・話していない・つかまれていない・家にいない） */
  readonly ready: boolean;
  /** 待機の動き・歩くことを始めてよい */
  readonly free: boolean;
  /** 使う人が打っている（打ち終えてすぐも） */
  readonly typing: boolean;
  /** この種類は、ネムが決めるか（設定） */
  decides(what: HeedWhat): boolean;
  /** 曲にどれだけ乗ってよいか。null は、前のまま（必ず乗る） */
  ride(how: Ride | null): void;
  /** まわりのほうを、目だけで・顔も向けて、少し見る */
  look(head: boolean, seconds: number): void;
  act(act: IdleAct): void;
  face(emotion: Emotion): void;
  say(words: string): void;
  leave(): void;
  /** いましている反応（見る・待機の動き・歩く）を、途中でやめる */
  halt(): void;
}

/** 知らんぷりしてから、ちらっと見るまで（秒） */
const LATER: readonly [number, number] = [5, 14];
/** 止められたあと、続いていることを選び直すまで（秒） */
const AFTER_STOP = 60;
/** 選べなかったときに、また聞くまで（秒） */
const RETRY = 20;

interface Item {
  hints: HeedHints;
  now: HeedReact | null;
  /** 次に聞くまで（秒） */
  wait: number;
}

/** 待機の動きで見せる反応 */
const ACTS = { listen: "gazeUp", tilt: "crossLookUp", startle: "startle", nap: "doze" } as const;

const rideOf = (react: HeedReact): Ride => (react === "groove" || react === "say" ? "full" : react === "faint" || react === "smile" ? "faint" : "still");

export class Heeder {
  private readonly items = new Map<HeedWhat, Item>();
  /** 聞いている途中の番号。変わったら、前の答えは使わない */
  private token = 0;
  private asking = false;
  /** 曲に乗る強さ（打っているあいだは、これより小さくする）と、最後に体へ渡したもの */
  private want: Ride | null = null;
  private sent: Ride | null = null;
  /** 知らんぷりの残り（秒） */
  private later = 0;

  constructor(
    private readonly choose: (seen: HeedSeen) => Promise<HeedAnswer | null>,
    readonly stage: HeedStage,
    private readonly random: () => number = Math.random,
  ) {}

  /** `what` が始まった（曲なら、別の曲になったときも）。続いているあいだに呼び直すと、別の 1 件になる */
  begin(what: HeedWhat, hints: HeedHints = {}) {
    if (!this.stage.decides(what)) return;
    this.items.set(what, { hints, now: null, wait: 0 });
    // 通話が始まったら、乗っていた曲も、すぐ選び直す（それまでは小さく）
    const music = this.items.get("music");
    if (what === "call" && music) music.wait = 0;
    // 選ぶまでは乗らない。前の曲から乗っていれば、打っているあいだは小さく続ける
    if (what === "music") this.setRide(this.stage.typing && this.want !== null && this.want !== "still" ? "faint" : "still");
  }

  /** 続いている途中で、様子が変わった（曲の雰囲気など）。1 件のまま */
  change(what: HeedWhat, hints: HeedHints) {
    const item = this.items.get(what);
    if (item) Object.assign(item.hints, hints);
  }

  end(what: HeedWhat) {
    this.items.delete(what);
  }

  /** 使う人に止められた：見せている反応と、曲に乗るのをやめる */
  stop() {
    this.token++;
    this.asking = false;
    this.later = 0;
    this.stage.halt();
    if (this.want !== null) this.setRide("still");
    // 続いていることは、しばらくしてから選び直す（止められた反応は、Rust が選ばない）
    for (const item of this.items.values()) {
      item.now = "ignore";
      item.wait = Math.max(item.wait, AFTER_STOP);
    }
  }

  /** 設定が変わった・キャラが替わった・家に戻った：前のままにする種類を手放す */
  settings() {
    for (const what of this.items.keys()) if (!this.stage.decides(what)) this.items.delete(what);
    if (!this.stage.decides("music")) this.setRide(null);
  }

  tick(dt: number) {
    if (this.want !== null) this.pushRide();
    if (!this.stage.ready) return;
    if (this.later > 0 && (this.later -= dt) <= 0) this.stage.look(true, 1.4);
    for (const [what, item] of this.items) {
      item.wait -= dt;
      if (item.wait <= 0 && !this.asking) void this.ask(what, item);
    }
  }

  private async ask(what: HeedWhat, item: Item) {
    this.asking = true;
    const token = ++this.token;
    const { sudden = false, calm = null } = item.hints;
    const answer = await this.choose({ what, sudden: sudden && item.now === null, calm, now: item.now }).catch((error) => {
      console.error("反応を選べなかった", error);
      return null;
    });
    if (token !== this.token) return;
    this.asking = false;
    // 聞いているあいだに、終わった・別の 1 件になった
    if (this.items.get(what) !== item) return;
    if (!answer) {
      item.wait = RETRY;
      if (what === "music") this.setRide(null);
      return;
    }
    // 聞いているあいだに、打ち始めた・話し始めた：見せずに、空いてから聞き直す
    if (!this.stage.ready) {
      item.wait = 0;
      return;
    }
    const again = item.now === answer.react;
    item.now = answer.react;
    item.wait = answer.again;
    if (what === "music") this.setRide(rideOf(answer.react));
    if (!again) this.show(answer);
  }

  private show({ react, words }: HeedAnswer) {
    const { stage } = this;
    switch (react) {
      case "ignore":
      case "pass":
      case "faint":
      case "groove":
      // 黙ってそばにいる：何もしないことで見せる
      case "near":
      // 触られたときだけのもの（touch.ts が見せる）
      case "usual":
      case "mute":
      case "enough":
        return;
      case "later":
        this.later = LATER[0] + this.random() * (LATER[1] - LATER[0]);
        return;
      case "eyes":
        return stage.look(false, 0.9);
      case "glance":
        return stage.look(true, 1.6);
      case "smile":
        return stage.face("happy");
      case "say":
        if (words) stage.say(words);
        return;
      case "annoyed":
        return stage.face("angry");
      case "away":
        if (stage.free) stage.leave();
        return;
      default:
        if (stage.free) stage.act(ACTS[react]);
    }
  }

  private setRide(how: Ride | null) {
    this.want = how;
    this.pushRide();
  }

  private pushRide() {
    const how = this.want === "full" && (this.stage.typing || this.items.has("call")) ? "faint" : this.want;
    if (how === this.sent) return;
    this.sent = how;
    this.stage.ride(how);
  }
}

/** 届いた曲の様子（backend.ts の Music のうち、ここで見るもの） */
export interface HeedSong {
  playing: boolean;
  song: number;
  round?: number;
  feel?: string | null;
}

/** 曲と通話の知らせから、始まった・終わったを見分けて、Heeder に渡す */
export class HeedEars {
  /** いま 1 件としている曲（最後に begin したときのもの）。流れていなければ null */
  private song: { song: number; round: number | undefined } | null = null;
  private calling = false;

  constructor(private readonly heed: Pick<Heeder, "begin" | "change" | "end">) {}

  /** 曲名は遅れて届くので、round（何回めに聞く曲か）だけが、あとから変わることがある。体が乗り始める前に呼ぶ */
  music({ playing, song, round, feel }: HeedSong) {
    if (!playing) {
      if (this.song) this.heed.end("music");
      this.song = null;
      return;
    }
    const calm = feel ? feel === "gentle" || feel === "sad" : null;
    const was = this.song;
    if (was && (round === undefined ? song === was.song : round === was.round)) return this.heed.change("music", { calm });
    this.song = { song, round };
    this.heed.begin("music", { calm });
  }

  call(on: boolean) {
    if (on === this.calling) return;
    this.calling = on;
    if (on) this.heed.begin("call");
    else this.heed.end("call");
  }

  /** 設定・キャラが変わった：この種類は、いま続いているものにも、また気づく */
  again(what: "music" | "call") {
    this.heed.end(what);
    if (what === "music") this.song = null;
    else this.calling = false;
  }
}

/** ブラウザだけで開いたとき（npm run dev）の代わり：曲には乗り、触られたらいつもの返し、ほかはちらっと見る */
export async function mockHeed({ what }: HeedSeen): Promise<HeedAnswer> {
  return { react: what === "music" ? "groove" : what === "pat" || what === "click" ? "usual" : "glance", words: null, again: 150 };
}
