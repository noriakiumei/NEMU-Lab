// ネムが口ずさむ短い鼻歌（決定 094）。前もって作り、本人が聞いて選んだ録音だけを鳴らす。その場では作らない。
// 音は声のワーカーが鳴らす（src-tauri/voice/presets.json の "voices" のある行）。口の動き・音量・使う人が話したら止めるのは、ふだんの声と同じ。
import { canHumVoice, voiceOn, voicePattern, sayHum, stopHum } from "./voice";

/** 口ずさむか（"off" なら、頼まれても口ずさまない）。設定の「見た目」の「ネムの意思」 */
export const HUM_KEY = "nemu.hum";
export const readHumOn = (value: string | null) => value !== "off";

/** 吹き出しに出すことばと、録音の長さ（秒）。ことばは presets.json と同じ */
export const HUMS: readonly { text: string; seconds: number }[] = [
  { text: "ふーん、ふんふーん、ふーん……♪", seconds: 5.4 },
  { text: "ふーん……ふんふーん……♪", seconds: 5.4 },
  { text: "ふふーん、ふーん……ふん♪", seconds: 5.4 },
  { text: "ふんふんふーん、ふんふんふーん♪", seconds: 5.4 },
  { text: "ふんふふーん、ふんふふーん♪", seconds: 5.4 },
  { text: "ふーんふふーん、ふんふんふーん……ふーん♪", seconds: 15.1 },
];
/** 鼻歌の録音がある声（どちらも同じ人の声） */
export const HUM_VOICES: readonly string[] = ["voice2", "voice3"];
/** 自分から口ずさむのは、前に口ずさんでから、これだけたってから（秒） */
export const HUM_GAP = 90 * 60;
/** 自分から口ずさむのは、1 日にこの回数まで。1 回は、この長さまで（秒） */
export const HUM_A_DAY = 3;
export const HUM_ALONE = 10;
/** 自分からは口ずさまない夜。声を小さくする夜（voice.ts の isNight。7 時まで）より、朝は 1 時間長い（will/body.rs の night と同じ） */
export const humNight = (hour = new Date().getHours()) => hour >= 22 || hour < 8;
/** 口ずさんだ記録：日付・その日に自分から口ずさんだ数・最後の時刻（ミリ秒）。アプリを開き直しても続ける */
export const HUM_PAST_KEY = "nemu.hum.past";
interface Past {
  day: string;
  times: number;
  at: number;
}
function readPast(value: string | null): Past {
  try {
    const past = JSON.parse(value ?? "") as Partial<Past> | null;
    if (typeof past?.day === "string" && Number.isFinite(past.times) && Number.isFinite(past.at)) return past as Past;
  } catch {
    // 記録がない・壊れている
  }
  return { day: "", times: 0, at: -Infinity };
}
/** 頼んでから音が出るまで待つ長さ（秒）。出なければ、やめる */
const SOUND_WAIT = 4;

/** 口ずさめないわけ（dance-choice.ts の DanceAnswer の一部） */
export type HumWhy = "humOff" | "noHumVoice" | "humMusic";

export interface HumStage {
  /** 設定で、口ずさんでよいことになっているか */
  readonly on: boolean;
  readonly music: boolean;
  /** この PC から、ネムの声のほかに何も鳴っていないか（Rust の music/mod.rs の quiet） */
  readonly quiet: boolean;
  /** 声が鳴っているか */
  readonly sounding: boolean;
  /** 吹き出しを出す・消す */
  show(text: string, seconds: number): void;
  hide(text: string): void;
}

export class Hum {
  private now: { text: string; seconds: number; t: number; heard: boolean } | null = null;
  private last = "";

  constructor(
    private readonly stage: HumStage,
    private readonly voice = { ready: () => voiceOn() && canHumVoice() && HUM_VOICES.includes(voicePattern()), night: () => humNight(), say: sayHum, stop: stopHum },
    private readonly past = { read: () => localStorage.getItem(HUM_PAST_KEY), write: (value: string) => localStorage.setItem(HUM_PAST_KEY, value), now: () => new Date() },
  ) {}

  get active(): boolean {
    return this.now !== null;
  }

  /** いま口ずさめないわけ。口ずさめるなら null */
  get why(): HumWhy | null {
    if (!this.stage.on) return "humOff";
    if (!this.voice.ready()) return "noHumVoice";
    return this.stage.music ? "humMusic" : null;
  }

  /** 今日は、自分からはもう口ずさまないか */
  get enough(): boolean {
    const past = readPast(this.past.read());
    return past.day === this.past.now().toDateString() && past.times >= HUM_A_DAY;
  }

  /** 自分から口ずさんでよいか。夜（22 時〜8 時）・口ずさんだばかり・今日はもう 3 回したときは、しない */
  get mayStart(): boolean {
    if (this.why !== null || this.active || this.voice.night() || !this.stage.quiet || this.enough) return false;
    const since = this.past.now().getTime() - readPast(this.past.read()).at;
    // 時計を戻したら、前の時刻は使わない
    return since < 0 || since >= HUM_GAP * 1000;
  }

  /** 口ずさむ。own なら、頼まれずに自分から（短いものだけにし、1 日の数に入れる） */
  start(own = false): boolean {
    if (this.why !== null || this.active || (own && !this.stage.quiet)) return false;
    const others = HUMS.filter((hum) => hum.text !== this.last && (!own || hum.seconds <= HUM_ALONE));
    const hum = others[Math.floor(Math.random() * others.length)]!;
    this.last = hum.text;
    const now = this.past.now();
    const past = readPast(this.past.read());
    const day = now.toDateString();
    this.past.write(JSON.stringify({ day, times: (past.day === day ? past.times : 0) + (own ? 1 : 0), at: now.getTime() }));
    this.now = { ...hum, t: 0, heard: false };
    this.stage.show(hum.text, hum.seconds);
    this.voice.say(hum.text);
    return true;
  }

  stop() {
    const { now } = this;
    if (!now) return;
    this.now = null;
    this.voice.stop();
    this.stage.hide(now.text);
  }

  tick(dt: number) {
    const { now } = this;
    if (!now) return;
    now.t += dt;
    if (this.stage.sounding) now.heard = true;
    // 途中で曲が鳴り始めた・設定でオフにした
    if (this.why !== null || (!now.heard && now.t > SOUND_WAIT) || now.t > now.seconds + SOUND_WAIT) this.stop();
    else if (now.heard && !this.stage.sounding) this.now = null;
  }
}
