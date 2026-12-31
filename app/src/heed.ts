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
export const HEED_WORK_KEY = "nemu.heed.work";
export const HEED_BEFORE = "before";
/** 結果を覚えて、次に使うか。"off" なら、覚えず、使わない */
export const HEED_LEARN_KEY = "nemu.heed.learn";
export const learns = (value: string | null) => value !== "off";
export const heeds = (value: string | null) => value !== HEED_BEFORE;

/** heed.rs の What・React・Seen・Answer と同じ */
export type HeedWhat = "music" | "talk" | "other" | "call" | "pat" | "click" | "spin" | "carry" | "window" | "task" | "back" | "typed" | "hour" | "voice" | "routine";
export type HeedReact =
  | "ignore" | "eyes" | "later" | "pass" | "glance" | "listen" | "nod" | "tilt" | "faint" | "groove" | "say" | "startle" | "smile" | "annoyed" | "away" | "nap" | "near" | "usual" | "mute" | "enough";
export interface HeedSeen {
  what: HeedWhat;
  sudden: boolean;
  calm: boolean | null;
  now: HeedReact | null;
}
/** 答えを `ms` ミリ秒まで待つ。遅れて届いた答えは `late` に渡し、使わない */
export function within(answer: Promise<HeedAnswer | null>, ms: number, late: (answer: HeedAnswer) => void): Promise<HeedAnswer | null> {
  let over = false;
  void answer.then((a) => over && a && late(a));
  return Promise.race([answer, new Promise<null>((done) => setTimeout(() => ((over = true), done(null)), ms))]);
}

export interface HeedAnswer {
  /** 覚えた結果の番号。見せられなかったら、これで知らせる（missed） */
  id?: number | null;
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
  look(head: boolean, seconds: number): boolean;
  /** 声を出さずに、1 回うなずく。体がほかのことをしていて、できなければ false */
  nod(): boolean;
  act(act: IdleAct): void;
  face(emotion: Emotion): void;
  say(words: string): void;
  leave(): void;
  /** いましている反応（見る・待機の動き・歩く）を、途中でやめる */
  halt(): void;
  /** 選んだ反応を、見せられなかった */
  missed(answer: HeedAnswer): void;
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
  /** 1 回だけのこと：これだけ（秒）待っても空かなければ、やめる。usual は、前からある反応 */
  once?: { left: number; usual?: () => void };
}
/** 知らせは、これだけ待って選べなければ、いつもの反応にする（ミリ秒） */
const SLOW = 600;

/** 待機の動きで見せる反応 */
const ACTS = { listen: "gazeUp", tilt: "crossLookUp", startle: "startle", nap: "doze" } as const;

const rideOf = (react: HeedReact): Ride => (react === "groove" || react === "say" ? "full" : react === "faint" || react === "smile" ? "faint" : "still");

export class Heeder {
  private readonly items = new Map<HeedWhat, Item>();
  /** 聞いている途中の番号。変わったら、前の答えは使わない */
  private token = 0;
  private asking = false;
  /** 止められた回数 */
  private stops = 0;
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

  /** 1 回だけのことがあった。空くのを `keep` 秒まで待って、1 回だけ選ぶ */
  once(what: HeedWhat, keep: number, usual?: () => void) {
    if (!this.stage.decides(what)) return usual?.();
    this.items.set(what, { hints: {}, now: null, wait: 0, once: { left: keep, usual } });
  }

  /** 知らせ：すぐに選ぶ。選べなければ `usual` */
  async news(what: HeedWhat, usual: () => void) {
    if (!this.stage.decides(what)) return usual();
    const { stops } = this;
    const answer = await within(this.choose({ what, sudden: false, calm: null, now: null }).catch(() => null), SLOW, (a) => this.stage.missed(a));
    if (stops !== this.stops) return answer ? this.stage.missed(answer) : undefined;
    if (answer && answer.react !== "usual") this.show(answer);
    // 打っている・通話中は、選べなくても、体は動かさない
    else if (!answer && (this.stage.typing || this.items.has("call"))) this.stage.look(true, 1.6);
    else usual();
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
    this.stops++;
    this.asking = false;
    this.later = 0;
    this.stage.halt();
    if (this.want !== null) this.setRide("still");
    // 続いていることは、しばらくしてから選び直す（止められた反応は、Rust が選ばない）
    for (const [what, item] of this.items) {
      if (item.once) this.items.delete(what);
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
    for (const [what, { once }] of this.items) if (once && (once.left -= dt) <= 0) this.items.delete(what);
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
    if (token === this.token) this.asking = false;
    // 聞いているあいだに、止められた・終わった・別の 1 件になった
    if (token !== this.token || this.items.get(what) !== item) return answer ? this.stage.missed(answer) : undefined;
    if (!answer) {
      item.wait = RETRY;
      if (item.once) this.items.delete(what);
      item.once?.usual?.();
      if (what === "music") this.setRide(null);
      return;
    }
    // 聞いているあいだに、打ち始めた・話し始めた：見せずに、空いてから聞き直す
    if (!this.stage.ready) {
      this.stage.missed(answer);
      item.wait = 0;
      return;
    }
    const again = item.now === answer.react;
    item.now = answer.react;
    item.wait = answer.again;
    if (what === "music") this.setRide(rideOf(answer.react));
    if (item.once) this.items.delete(what);
    if (item.once && answer.react === "usual") item.once.usual?.();
    else if (!again) this.show(answer);
  }

  private show(answer: HeedAnswer) {
    const { react, words } = answer;
    const { stage } = this;
    switch (react) {
      case "ignore":
      case "pass":
      case "faint":
      case "groove":
      // 黙ってそばにいる：何もしないことで見せる
      case "near":
      // 前からある反応（呼んだところが見せる）と、触られたときだけのもの（touch.ts が見せる）
      case "usual":
      case "mute":
      case "enough":
        return;
      case "later":
        this.later = LATER[0] + this.random() * (LATER[1] - LATER[0]);
        return;
      case "eyes":
        return stage.look(false, 0.9) ? undefined : stage.missed(answer);
      case "glance":
        return stage.look(true, 1.6) ? undefined : stage.missed(answer);
      case "nod":
        return stage.nod() ? undefined : stage.missed(answer);
      case "smile":
        return stage.face("happy");
      case "say":
        if (words) stage.say(words);
        return;
      case "annoyed":
        return stage.face("angry");
      case "away":
        return stage.free ? stage.leave() : stage.missed(answer);
      default:
        return stage.free ? stage.act(ACTS[react]) : stage.missed(answer);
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

/** まわりの音の札（notice.rs の Shown のうち、ここで見るもの） */
export interface HeedSound {
  what: string;
  sure: string;
  from: string;
  seconds: number;
  going: boolean;
  cues: { sudden: boolean };
}
/** 同じ種類の音がこれだけ（秒）のうちに戻ったら、続きとみる（動画の途中で、曲と話し声が入れかわるので） */
const SAME_SOUND = 60;

/** 曲・まわりの音・通話の知らせから、始まった・終わったを見分けて、Heeder に渡す */
export class HeedEars {
  /** いま 1 件としている曲（最後に begin したときのもの）。流れていなければ null */
  private song: { song: number; round: number | undefined } | null = null;
  private calling = false;
  /** いま鳴っている音と、前にその種類の音が終わったとき（秒） */
  private sound: "talk" | "other" | null = null;
  private readonly ended = new Map<"talk" | "other", number>();
  private last: readonly HeedSound[] = [];

  constructor(
    private readonly heed: Pick<Heeder, "begin" | "change" | "end">,
    private readonly now: () => number = () => performance.now() / 1000,
  ) {}

  /** 曲・動画などが鳴っている・通話している。通話中と、見分けられないときの札は unknown なので、それも入れる */
  get sounding(): boolean {
    return this.calling || this.song !== null || this.last.some((s) => s.going && s.from === "pc" && s.what !== "other");
  }

  /**
   * PC から出ている話し声・ほかの音。「はっきり」だけを使う（「たぶん」の話し声は、曲や雑音の取りちがえが多い。決定 097）。
   * ほかの音は、いまの札では「はっきり」にならないので、まだ始まらない。曲は `music` で聞く。札が付くまで 6 秒ほどかかるので、急に鳴ったことには、もう驚かない
   */
  sounds(all: readonly HeedSound[]) {
    this.last = all;
    const going = all.find((s) => s.going && s.from === "pc" && s.sure === "clear" && (s.what === "talk" || s.what === "other"));
    const what = (going?.what ?? null) as "talk" | "other" | null;
    if (what === this.sound) return;
    if (this.sound) {
      this.ended.set(this.sound, this.now());
      this.heed.end(this.sound);
    }
    this.sound = what;
    if (what && this.now() - (this.ended.get(what) ?? -Infinity) > SAME_SOUND) this.heed.begin(what);
  }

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
    if (what === "music") {
      this.song = null;
      return;
    }
    this.calling = false;
    if (this.sound) this.heed.end(this.sound);
    this.sound = null;
    this.ended.clear();
    this.sounds(this.last);
  }
}

/** 何もしていないのがこれだけ（秒）続いてから使い始めたら、戻ってきたとみる */
const AWAY = 10 * 60;
/** あいだがこれより短ければ（秒）、続けて打っているとみる。これより長く（秒）続いたら、終わりに気づく */
const TYPING_GAP = 30;
const TYPED = 3 * 60;
/** 区切りとみる時刻（heed.rs の hour_lines と同じ） */
export const HOURS: readonly number[] = [0, 12, 15, 18];
/** 気づいてから、空くのを待つ長さ（秒） */
const KEEP = { back: 20, typed: 20, hour: 60, window: 8 } as const;
/** ウィンドウに気づくのは、前から、これだけ（秒）たってから（題名が変わり続けるページがあるので） */
const WINDOW_GAP = 60;
/** 見ていなかった時間がこれより長ければ（秒。スリープなど）、時刻の変わり目には気づかない */
const SKIP = 120;

/** 使う人の作業のようす（どのアプリか・何を打ったかは見ない）と時刻から、気づくことを見分ける。時刻はすべて秒 */
export class HeedWork {
  private used: number | null = null;
  private typing: { from: number; to: number; on: boolean } | null = null;
  private hour: number | null = null;
  private ticked = -Infinity;
  private window = -Infinity;

  constructor(
    private readonly heed: Pick<Heeder, "once">,
    /** 曲・動画などが鳴っているか。見ている・聞いているだけなら、離れていない */
    private readonly sounding: () => boolean,
  ) {}

  /** マウス・キーボードを使った */
  use(now: number) {
    const away = this.used !== null && now - this.used >= AWAY;
    this.used = now;
    if (away) this.heed.once("back", KEEP.back);
  }

  type(on: boolean, now: number) {
    this.use(now);
    if (on) this.typing ??= { from: now, to: now, on };
    if (this.typing) Object.assign(this.typing, { to: now, on });
  }

  /** 使う人がいる（離れているあいだは、だれも見ていないので、選ばない） */
  private here(now: number): boolean {
    return this.used !== null && now - this.used < AWAY;
  }

  /** 新しいウィンドウ・ページが開いた。`see` は、前からの反応（そちらを見る） */
  opened(now: number, see: () => void) {
    if (!this.here(now) || now - this.window < WINDOW_GAP) return;
    this.window = now;
    this.heed.once("window", KEEP.window, see);
  }

  tick(now: number, hour: number) {
    this.used ??= now;
    const { typing } = this;
    if (this.sounding() || typing?.on) this.used = now;
    if (typing && !typing.on && now - typing.to >= TYPING_GAP) {
      this.typing = null;
      if (typing.to - typing.from >= TYPED) this.heed.once("typed", KEEP.typed);
    }
    if (this.hour !== null && hour !== this.hour && HOURS.includes(hour) && now - this.ticked < SKIP && this.here(now)) this.heed.once("hour", KEEP.hour);
    this.hour = hour;
    this.ticked = now;
  }
}

/** ブラウザだけで開いたとき（npm run dev）の代わり：曲には乗り、触られたらいつもの返し、ほかはちらっと見る */
export async function mockHeed({ what }: HeedSeen): Promise<HeedAnswer> {
  return { react: what === "music" ? "groove" : what === "pat" || what === "click" || what === "window" || what === "task" ? "usual" : "glance", words: null, again: 150 };
}
