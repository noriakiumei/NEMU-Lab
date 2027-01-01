import { invoke, isTauri } from "@tauri-apps/api/core";
import { type Dance, type DanceSound, parseSound } from "./dance";
import { type Beat, beatOfMotion, beatOfSound, learnDance, type Learned, type Skeleton } from "./learn";

/** 音から拍が読めたとみなす、はっきりさ */
const SOUND_SURE = 0.1;
/** 動きだけから読んだテンポを、そのまま信じてよいはっきりさ。合っていた区間は 0.3 以上、違ったときは 0.1 くらいだった（決定 052） */
const MOTION_SURE = 0.25;

/** サビの音の特徴に入れる、踊りの前と後ろの長さ（秒）。前が 3 秒より長く入っていれば、サビの頭から踊り出せる */
const SOUND_BEFORE = 4;
const SOUND_AFTER = 0.5;

/** 覚えたもの。sound は、動画の音から作ったサビの音の特徴（音のない動画・動きの記録にはない） */
export interface Found {
  learned: Learned;
  unsure: boolean;
  sound?: DanceSound;
  /** 音から読んだ拍の、はっきりさ（音がなければ、ない）。曲に合わせて動いている動画かを見分けるのに使う */
  soundSure?: number;
  /** 覚えるのに使った拍（踊りのファイルには入れない。点から解き直すときに、同じ拍を使う） */
  beat?: Beat;
}

/** 踊りのところの音を切り出す。start は、切り出した音のはじめから、踊りのはじめの拍までの秒数 */
export function cutSound(samples: Float32Array, rate: number, learned: Learned): { samples: Float32Array; start: number } {
  const first = Math.max(0, Math.round((learned.from - SOUND_BEFORE) * rate));
  const last = Math.min(samples.length, Math.round((learned.from + (learned.beats * 60) / learned.bpm + SOUND_AFTER) * rate));
  return { samples: samples.subarray(first, Math.max(first, last)), start: learned.from - first / rate };
}

/** 動画の音から、サビの音の特徴を作る（決定 058。計算は Rust の `dance_sound`。アプリの外では作らない） */
async function soundOf(samples: Float32Array, rate: number, learned: Learned): Promise<DanceSound | undefined> {
  if (!isTauri()) return undefined;
  const cut = cutSound(samples, rate, learned);
  try {
    return parseSound(await invoke("dance_sound", { samples: Array.from(cut.samples, (v) => Math.round(v * 1e4) / 1e4), start: cut.start })) ?? undefined;
  } catch (error) {
    console.error(error);
    return undefined;
  }
}

/** 踊りを読めるファイル（動画・動きの記録・MMD のモーション） */
export const DANCE_FILES = "video/mp4,video/webm,.bvh,.vmd";

/** ファイルから踊りを覚える。bpm は、使う人が入れたテンポ（なければ、音か動きから推定する）。unsure は、テンポがはっきり読めなかった */
export async function learnFile(file: File, bpm: number | undefined, progress: (done: number) => void, signal: AbortSignal): Promise<Found> {
  const byMotion = (skeleton: Skeleton) => {
    signal.throwIfAborted();
    const beat = beatOfMotion(skeleton, bpm);
    return { learned: learnDance(skeleton, beat), unsure: bpm === undefined && beat.sure < MOTION_SURE };
  };
  if (/\.bvh$/i.test(file.name)) {
    const { readBvh } = await import("./bvh");
    return byMotion(readBvh(await file.text()));
  }
  if (/\.vmd$/i.test(file.name)) {
    const { readVmd } = await import("./vmd");
    return byMotion(readVmd(await file.arrayBuffer()));
  }
  const [{ readVideoAlone }, { readSound }] = await Promise.all([import("./video-frame"), import("./video")]);
  const skeleton = await readVideoAlone(file, progress, signal);
  const sound = await readSound(file);
  signal.throwIfAborted();
  const found = await learnWithSound(skeleton, sound, bpm);
  signal.throwIfAborted();
  return found;
}

/** 関節の動きと、そのときの音（あれば）から覚える。拍は音から読み、読めなければ動きから読む。音があれば、サビの音の特徴も作る */
export async function learnWithSound(skeleton: Skeleton, sound: { rate: number; samples: Float32Array } | null, bpm?: number): Promise<Found> {
  const beat = sound && beatOfSound(sound.samples, sound.rate, bpm);
  let found: Found;
  if (beat && beat.sure >= SOUND_SURE) found = { learned: learnDance(skeleton, beat), unsure: false, beat };
  else {
    const byMotion = beatOfMotion(skeleton, bpm);
    found = { learned: learnDance(skeleton, byMotion), unsure: bpm === undefined && byMotion.sure < MOTION_SURE, beat: byMotion };
  }
  if (beat) found.soundSure = beat.sure;
  const print = sound && (await soundOf(sound.samples, sound.rate, found.learned));
  return print ? { ...found, sound: print } : found;
}

/** 覚えたものを、名前を付けた踊りにする。from は、使う人が書いた出どころ・利用条件 */
export function asDance(fileName: string, { learned, unsure, sound }: Found, from = ""): Dance {
  const name = fileName.replace(/\.[^.]*$/, "").slice(0, 60) || "踊り";
  const source = [fileName.slice(0, 120), from.trim().slice(0, 160)].filter(Boolean).join("・");
  const { bpm, beats, shoulder, frames, faces } = learned;
  return { version: 1, id: `dance-${Date.now().toString(36)}`, name, ...(unsure ? { unsure } : {}), ...(shoulder ? { shoulder } : {}), songs: [], bpm, beats, source, frames, ...(sound ? { sound } : {}), ...(faces?.length ? { faces } : {}) };
}
