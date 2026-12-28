// ネムが口ずさむ短い鼻歌（決定 094）。前もって作り、本人が聞いて選んだ録音だけを鳴らす。その場では作らない。
// 音は声のワーカーが鳴らす（src-tauri/voice/presets.json の "voices" のある行）。口の動き・音量・使う人が話したら止めるのは、ふだんの声と同じ。
import { canHumVoice, isNight, voiceOn, voicePattern, sayHum, stopHum } from "./voice";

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
/** 頼んでから音が出るまで待つ長さ（秒）。出なければ、やめる */
const SOUND_WAIT = 4;

/** 口ずさめないわけ（dance-choice.ts の DanceAnswer の一部） */
export type HumWhy = "humOff" | "noHumVoice" | "humMusic";

export interface HumStage {
  /** 設定で、口ずさんでよいことになっているか */
  readonly on: boolean;
  readonly music: boolean;
  /** 声が鳴っているか */
  readonly sounding: boolean;
  /** 吹き出しを出す・消す */
  show(text: string, seconds: number): void;
  hide(text: string): void;
}

export class Hum {
  private now: { text: string; seconds: number; t: number; heard: boolean } | null = null;
  private last = "";
  private since = Infinity;

  constructor(
    private readonly stage: HumStage,
    private readonly voice = { ready: () => voiceOn() && canHumVoice() && HUM_VOICES.includes(voicePattern()), night: () => isNight(), say: sayHum, stop: stopHum },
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

  /** 自分から口ずさんでよいか。夜（22 時〜7 時）と、口ずさんだばかりのときは、しない */
  get mayStart(): boolean {
    return this.why === null && !this.active && this.since >= HUM_GAP && !this.voice.night();
  }

  start(): boolean {
    if (this.why !== null || this.active) return false;
    const others = HUMS.filter((hum) => hum.text !== this.last);
    const hum = others[Math.floor(Math.random() * others.length)]!;
    this.last = hum.text;
    this.since = 0;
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
    this.since += dt;
    const { now } = this;
    if (!now) return;
    now.t += dt;
    if (this.stage.sounding) now.heard = true;
    // 途中で曲が鳴り始めた・設定でオフにした
    if (this.why !== null || (!now.heard && now.t > SOUND_WAIT) || now.t > now.seconds + SOUND_WAIT) this.stop();
    else if (now.heard && !this.stage.sounding) this.now = null;
  }
}
