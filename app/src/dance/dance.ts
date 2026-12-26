// 踊りの形（決定 052）。人の踊りから覚えた動きを、拍で区切った「体の部分ごとの動きの値」で持つ。
// 骨の角度や、動画・動きの記録そのものは持たない。ネムの体への当てはめは characters/dance-pose.ts、覚え方は learn.ts。
//
// 1 つの踊りは JSON 1 つ（ドキュメント\NEMU\dances\<id>.json）。アプリのコードを足さずに、踊りを増やせる。

import type { LipShape } from "../lip-sync";

/** 1 拍をいくつに区切って覚えるか */
export const PER_BEAT = 8;

/**
 * 値の並び。長さは脚の長さ = 1、角度はラジアン。左右は、踊る人（ネム）の体の左右。どれも、その場に立っている形からのずれ
 * - x・z：腰が体の左へ・前へ動いた長さ、down：腰が下がった長さ（跳ぶとマイナス）
 * - yaw：腰の向き（プラスで体の左へ）、pitch・roll：上半身が前へ・体の左へ傾く角度、twist：腰から見た胸の向き
 * - headPitch・headRoll：胸から見た頭の、前へ・体の左への傾き
 * - 〜FootZ・X・Y：足が前へ・体の左へ・上へ動いた長さ
 * - 〜Arm・〜Fore の X・Y・Z：胸から見た、上腕・前腕の向き（X は体の左、Y は上、Z は前。長さ 1）
 * - 〜Thigh・〜Shin の X・Y・Z（LEG_CHANNELS。ない踊りもある）：腰から見た、もも・すねの向き。あれば、足の場所の代わりにこれで脚を作る
 * - handsX・Y・Z（MORE_CHANNELS。ない踊りもある）：胸から見た、右の手首から左の手首までの向きと長さ（腕の長さ = 1）。手拍子・手を合わせる所で、両手をひと組として動かすのに使う
 * - 〜Heel：かかとを上げている角度（つま先は下がる）
 * - 〜Toe（TOE_CHANNELS。ない踊りもある）：つま先の向き（プラスで体の左へ）。なければ、つま先は腰と同じ向き
 */
export const CHANNELS = [
  "x", "z", "down", "yaw", "pitch", "roll", "twist", "headPitch", "headRoll",
  "leftFootZ", "leftFootX", "leftFootY", "rightFootZ", "rightFootX", "rightFootY",
  "leftArmX", "leftArmY", "leftArmZ", "leftForeX", "leftForeY", "leftForeZ",
  "rightArmX", "rightArmY", "rightArmZ", "rightForeX", "rightForeY", "rightForeZ",
] as const;
export type Channel = (typeof CHANNELS)[number];
/** 脚の向き。ひざを曲げて上げる・横へけり上げるなど、足の場所だけでは決まらない形を覚える。hipTilt は、腰の左右の傾き（ラジアン。左の腰が上がるとプラス）。入っている踊りは、1 コマが 40 個 */
export const LEG_CHANNELS = [
  "leftThighX", "leftThighY", "leftThighZ", "leftShinX", "leftShinY", "leftShinZ",
  "rightThighX", "rightThighY", "rightThighZ", "rightShinX", "rightShinY", "rightShinZ",
  "hipTilt",
] as const;
export type LegChannel = (typeof LEG_CHANNELS)[number];
/** 両手の間と、かかと。手拍子（手と手が当たる）と、つま先立ち・踏み切りの足首の動きを覚える */
export const MORE_CHANNELS = ["handsX", "handsY", "handsZ", "leftHeel", "rightHeel"] as const;
export type MoreChannel = (typeof MORE_CHANNELS)[number];
/** つま先の向き。腰の向きとは別に覚える（人の足先は、腰を回しても床についたまま動かない。左右で開き方も違う）。動画から覚えた踊りだけ */
export const TOE_CHANNELS = ["leftToe", "rightToe"] as const;
export type ToeChannel = (typeof TOE_CHANNELS)[number];
export type DancePose = Record<Channel, number> & Partial<Record<LegChannel | MoreChannel | ToeChannel, number>>;
/** 1 区切りの値の名前（並びの順） */
export const NAMES: readonly (Channel | LegChannel | MoreChannel | ToeChannel)[] = [...CHANNELS, ...LEG_CHANNELS, ...MORE_CHANNELS, ...TOE_CHANNELS];
/** 1 区切りの値の数：体・足・腕だけ、脚の向きも、両手の間とかかとも、つま先の向きも */
const WIDTHS: readonly number[] = [CHANNELS.length, CHANNELS.length + LEG_CHANNELS.length, NAMES.length - TOE_CHANNELS.length, NAMES.length];
/** かかとの値がない踊りで、拍に合わせてかかとを上げる角度（ラジアン）。拍でいちばん下がり、拍と拍のあいだでいちばん上がる */
const HEEL_BOB = 0.2;
export const heelBob = (beat: number) => HEEL_BOB * (0.5 - 0.5 * Math.cos(2 * Math.PI * beat));
/** 手を打ったときの「両手の間」（腕の長さ = 1）。向きを残すために、0 にはしない */
export const HANDS_TOUCH = 0.02;
/** 踊った人の、体の真ん中から肩までの長さ（腕の長さ = 1）。書いていない踊りは、この目安を使う */
export const SHOULDER = 0.36;

/** 値の範囲。外から来たファイルの値が大きすぎても、体が壊れないようにする */
const LIMIT = 2;
/** 1 つの踊りの長さ（拍）。8 拍の倍数。上限は、1 曲まるごとの踊り（速い曲で 5 分ほど）が入る長さ */
export const MIN_BEATS = 8;
export const MAX_BEATS = 1024;

/** 曲のどこで踊るか。フルは始まりから終わりまで、サビだけは盛り上がったところ、一部だけはところどころ。ほかのところは「曲にノル」 */
export type DancePart = "full" | "hype" | "some";

export interface DanceSong {
  title: string;
  artist: string;
  /** ネムが自分で選んだ（使う人が選んだのではない） */
  own?: true;
  /** 踊るところ。書いていなければフル */
  part?: Exclude<DancePart, "full">;
  /** サビの始まり（曲の何秒目か）。書いていなければ、音の大きさでサビを見分ける */
  at?: number[];
  /** サビごとの踊り方。1 番めのサビから順に、upper は上半身だけ、full は全身。足りない分は、終わりのものを続ける。書いていなければ、どのサビも全身。サビの場所（at か、踊りの sound）が分かる曲だけで効く */
  each?: ChorusStyle[];
}
export type ChorusStyle = "upper" | "full";

/**
 * サビの音の特徴（決定 058。src-tauri/src/music/print.rs の Sound と同じ形）。踊りを覚えた動画の音を、1 秒に 20 回、16 の高さの帯の強さにしたもの。
 * 流れている曲と照らし合わせて、サビのどこかを聞き分けるのに使う。音には戻せない
 */
export interface DanceSound {
  version: 1;
  /** 並びのはじめから、踊りのはじめの拍までの秒数 */
  start: number;
  /** コマごとの、帯の強さ（整数 16 個）。無音のコマは空 */
  frames: number[][];
}
const SOUND_BANDS = 16;
/** 置いておけるコマの数（3 秒〜6 分。src-tauri/src/music/print.rs の MAX_FRAMES と合わせる） */
const SOUND_FRAMES = [60, 7240] as const;

/** サビの音の特徴として読めるものだけを返す（中身は Rust が作り、Rust が使う。ここでは、形だけを見る） */
export function parseSound(raw: unknown): DanceSound | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Partial<DanceSound>;
  if (s.version !== 1 || typeof s.start !== "number" || !Number.isFinite(s.start) || !Array.isArray(s.frames)) return null;
  if (s.frames.length < SOUND_FRAMES[0] || s.frames.length > SOUND_FRAMES[1]) return null;
  const whole = (v: unknown) => Number.isInteger(v) && Math.abs(v as number) <= 127;
  if (!s.frames.every((f) => Array.isArray(f) && (f.length === 0 || f.length === SOUND_BANDS) && f.every(whole))) return null;
  return { version: 1, start: s.start, frames: s.frames };
}

/**
 * 骨ごとの動き（決定 059）。立体の動きを NEMU. の体に合わせて解いてあるもの。あれば、体つきの同じモデルでは frames の代わりにこれで踊る。
 * 長さは、つけ根から足首までの脚の長さ = 1
 */
export interface DanceTake {
  /** 合わせてある体つき（characters/dance-take.ts の sizeOf）。モデルがこれと違えば使わない */
  size: number[];
  bones: string[];
  /** 1 拍のコマ数（元の動きのコマのまま持つので、整数とは限らない）と、はじめのコマが踊りの何拍めか（踊りより少し前からあれば負） */
  perBeat: number;
  first: number;
  /** コマごとの形。終わりのコマのあとは、その形のまま。はじめの 3 つは、立っている形からの腰のずれ。あとは bones の順に、親の骨から見た回転（x・y・z・w）。どれも TAKE_UNIT 倍の整数 */
  frames: number[][];
}
export const TAKE_UNIT = 1e4;

/** 踊りの途中の表情。at 拍めから次の表情まで続く */
export interface DanceFace {
  at: number;
  /** モデルの表情の名前（characters/face.ts）。空なら、ふだんの目 */
  expression: string;
  /** 口だけを替えるときの、リップシンクの口。なければ、表情の口のまま */
  mouth?: LipShape;
}

export interface Dance {
  version: 1;
  /** ファイルの名前にもなる（英小文字・数字・ハイフン） */
  id: string;
  name: string;
  /** テンポがはっきり読めなかった（自分から曲に選ぶときには使わない） */
  unsure?: true;
  /** 踊るあいだの手の形。point は人差し指を立てる、grip は軽くにぎる。書いていなければ、手をひらく */
  hands?: "point" | "grip";
  /** 踊った人の、体の真ん中から肩までの長さ（肩から手首まで = 1）。両手を合わせる所を、体つきの違うネムでも合わせるのに使う */
  shoulder?: number;
  /** この曲が流れたら踊る。決めていない曲では踊らない */
  songs: DanceSong[];
  /** 踊りの元のテンポ（BPM）と長さ（拍） */
  bpm: number;
  beats: number;
  /** 何から覚えたか（ファイルの名前。はじめから入っているものは、出どころと利用条件も） */
  source: string;
  /** beats × PER_BEAT 個。それぞれ CHANNELS の並び（脚の向きもある踊りは、続けて LEG_CHANNELS） */
  frames: number[][];
  /** 動画から覚えた踊りの、サビの音の特徴。あれば、サビの始まりを書かなくても、音で聞き分けて踊り出す */
  sound?: DanceSound;
  /** 骨ごとの動き。ないとき・体つきの違うモデルでは、frames で踊る */
  take?: DanceTake;
  /** 上半身だけで踊るときの、骨ごとの動き（足は床につけたまま）。拍と表情は take と同じ */
  upper?: DanceTake;
  /** 表情。なければ、目を輝かせる */
  faces?: DanceFace[];
  /** 何本の動画を合わせて覚えたか（見て覚えた踊りだけ。dance/merge.ts）。なければ 1 本 */
  seen?: number;
}

const TAKE_BONES = 80;
const TAKE_PER_BEAT = [4, 64] as const;
/** はじめのコマの場所（拍）と、終わりのコマが踊りの終わりより何拍前までならよいか */
const TAKE_FIRST = [-4, 0] as const;
const TAKE_SHORT = 1;
const MAX_FACES = 400;

/** 骨ごとの動きを読む。形が合わなければ捨てる（踊りは frames で踊れる） */
export function parseTake(raw: unknown, beats: number): DanceTake | null {
  if (!raw || typeof raw !== "object") return null;
  const { size, bones, perBeat, first, frames } = raw as Partial<DanceTake>;
  if (!Array.isArray(size) || size.length === 0 || size.length > 20 || !size.every(Number.isFinite)) return null;
  if (!Array.isArray(bones) || !bones.includes("hips") || bones.length > TAKE_BONES || new Set(bones).size !== bones.length || !bones.every((b) => typeof b === "string")) return null;
  const within = (v: unknown, [min, max]: readonly [number, number]) => typeof v === "number" && v >= min && v <= max;
  if (!within(perBeat, TAKE_PER_BEAT) || !within(first, TAKE_FIRST)) return null;
  if (!Array.isArray(frames) || !within(first! + (frames.length - 1) / perBeat!, [beats - TAKE_SHORT, beats + TAKE_SHORT])) return null;
  const width = 3 + bones.length * 4;
  if (!frames.every((f) => Array.isArray(f) && f.length === width && f.every((v) => Number.isInteger(v) && Math.abs(v) <= TAKE_UNIT * LIMIT))) return null;
  // 長さが 0 に近い回転は、向きが決まらない
  if (!frames.every((f) => bones.every((_, b) => Math.hypot(...f.slice(3 + b * 4, 7 + b * 4)) > TAKE_UNIT / 2))) return null;
  return { size, bones, perBeat: perBeat!, first: first!, frames };
}

const isMouth = (v: unknown): v is LipShape => {
  const m = v as LipShape | null;
  return !!m && typeof m === "object" && (m.vowel === "n" ? m.level === 0 : ["a", "i", "u", "e", "o"].includes(m.vowel) && (m.level === 1 || m.level === 2));
};

/** 表情の並びを読む。読めないものだけを捨て、早い順に並べる */
export function parseFaces(raw: unknown, beats: number): DanceFace[] {
  return (Array.isArray(raw) ? raw : []).slice(0, MAX_FACES)
    .filter((f) => Number.isFinite(f?.at) && f.at >= 0 && f.at < beats && typeof f.expression === "string" && /^[A-Za-z]{0,20}$/.test(f.expression))
    .map((f): DanceFace => ({ at: f.at, expression: f.expression, ...(isMouth(f.mouth) ? { mouth: { vowel: f.mouth.vowel, level: f.mouth.level } as LipShape } : {}) }))
    .sort((a, b) => a.at - b.at);
}

/** 踊りの at 拍めの表情。踊りのはじめの拍より前は、はじめの表情。表情のない踊りは null */
export function faceAt(dance: Dance, at: number): DanceFace | null {
  const faces = dance.faces;
  if (!faces?.length) return null;
  const now = Math.max(0, at) % dance.beats;
  return faces.filter((f) => f.at <= now).at(-1) ?? faces[0]!;
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/** サビの始まりを読む。数でないものは捨て、早い順に並べる */
const starts = (v: unknown): number[] => (Array.isArray(v) ? v.filter((n) => Number.isFinite(n) && n >= 0).slice(0, 20).sort((a, b) => a - b) : []);

/** サビごとの踊り方を読む。読めないものが混じっていれば、全部捨てる（順番がずれないように） */
const eachOf = (v: unknown): Pick<DanceSong, "each"> => (Array.isArray(v) && v.length > 0 && v.length <= 20 && v.every((s) => s === "upper" || s === "full") ? { each: v } : {});

/** 「1:02、2:45」のように書いたサビの始まりを、秒にする。読めないものがあれば null */
export function readStarts(written: string): number[] | null {
  const words = written.normalize("NFKC").split(/[、,\s]+/).filter(Boolean);
  const found = words.map((w) => /^(?:(\d{1,3}):)?(\d{1,4}(?:\.\d+)?)$/.exec(w));
  return found.every((m) => m !== null) ? starts(found.map((m) => Number(m![1] ?? 0) * 60 + Number(m![2]))) : null;
}

/** 秒を「1:02」のように書く */
export const writeStarts = (at: readonly number[]): string =>
  at.map((s) => { const n = Math.round(s * 10) / 10; const rest = Math.round((n % 60) * 10) / 10; return `${Math.floor(n / 60)}:${rest < 10 ? "0" : ""}${rest}`; }).join("、");

/** 保存されたものを読む。踊りとして使えなければ null */
export function parseDance(raw: unknown): Dance | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Partial<Dance>;
  if (d.version !== 1 || typeof d.id !== "string" || !/^[a-z0-9-]{1,64}$/.test(d.id)) return null;
  const { beats, bpm, frames } = d;
  if (typeof beats !== "number" || !Number.isInteger(beats) || beats % 8 !== 0 || beats < MIN_BEATS || beats > MAX_BEATS) return null;
  if (typeof bpm !== "number" || !(bpm >= 30 && bpm <= 300)) return null;
  if (!Array.isArray(frames) || frames.length !== beats * PER_BEAT) return null;
  const width = Array.isArray(frames[0]) ? frames[0].length : 0;
  if (!WIDTHS.includes(width)) return null;
  for (const frame of frames) {
    if (!Array.isArray(frame) || frame.length !== width || !frame.every((v) => Number.isFinite(v) && Math.abs(v) <= LIMIT)) return null;
  }
  const sound = parseSound(d.sound);
  const take = parseTake(d.take, beats);
  const upper = parseTake(d.upper, beats);
  const faces = parseFaces(d.faces, beats);
  const songs = (Array.isArray(d.songs) ? d.songs : []).map((s) => ({ title: text(s?.title, 200), artist: text(s?.artist, 200), ...(s?.own === true ? { own: true as const } : {}), ...(s?.part === "hype" || s?.part === "some" ? { part: s.part } : {}), ...(starts(s?.at).length > 0 ? { at: starts(s?.at) } : {}), ...(eachOf(s?.each)) })).filter((s) => s.title);
  return { version: 1, id: d.id, name: text(d.name, 60) || d.id, ...(d.unsure === true ? { unsure: true as const } : {}), ...(d.hands === "point" || d.hands === "grip" ? { hands: d.hands } : {}), ...(typeof d.shoulder === "number" && d.shoulder >= 0.15 && d.shoulder <= 0.7 ? { shoulder: d.shoulder } : {}), songs, bpm, beats, source: text(d.source, 300), frames, ...(sound ? { sound } : {}), ...(take ? { take } : {}), ...(take && upper && String(upper.size) === String(take.size) ? { upper } : {}), ...(faces.length > 0 ? { faces } : {}), ...(Number.isInteger(d.seen) && d.seen! >= 2 && d.seen! <= 99 ? { seen: d.seen } : {}) };
}

/** 踊りの at 拍めの形。最後まで行ったら、はじめに戻って続ける */
export function danceAt(dance: Dance, at: number): DancePose {
  const n = dance.frames.length;
  const s = (((at * PER_BEAT) % n) + n) % n;
  const i = Math.floor(s) % n;
  const u = s - Math.floor(s);
  const [a, b, c, d] = [-1, 0, 1, 2].map((k) => dance.frames[(i + k + n) % n]!);
  const out = {} as DancePose;
  const width = b!.length;
  NAMES.forEach((name, k) => {
    if (k >= width) return;
    // となり合う 4 点を通る、なめらかな曲線（Catmull-Rom）
    const [p, q, r, t] = [a![k]!, b![k]!, c![k]!, d![k]!];
    // 両手の間は、まっすぐつなぐ（手を打った瞬間に、曲線が行きすぎて向きが裏返らないように）
    out[name] = name.startsWith("hands") ? q + (r - q) * u : q + 0.5 * u * (r - p + u * (2 * p - 5 * q + 4 * r - t + u * (3 * (q - r) + t - p)));
  });
  return out;
}

/** 曲のテンポ（体を揺らすテンポ）で踊るとき、1 拍に踊りを何拍進めるか。元の速さにいちばん近くなるように、半分・そのまま・倍から選ぶ */
export function danceRate(dance: Dance, tempo: number): number {
  const off = (rate: number) => Math.abs(Math.log2((tempo * rate) / dance.bpm)) + (rate === 1 ? 0 : 0.1);
  return [1, 0.5, 2].reduce((best, rate) => (off(rate) < off(best) ? rate : best));
}

/** はじめから入っている踊りと、覚えた踊りを合わせる。はじめからの踊りに名前や曲を付けて保存したものは、保存したほうを使う */
export function allDances(saved: readonly unknown[], first: readonly unknown[]): Dance[] {
  const own = saved.map(parseDance).filter((d) => d !== null);
  const base = first.map(parseDance).filter((d) => d !== null && !own.some((o) => o.id === d.id)) as Dance[];
  return [...base, ...own];
}
