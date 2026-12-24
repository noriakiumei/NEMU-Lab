import type { Dance } from "./dance";
import { beatOfMotion, beatOfSound, learnDance, type Learned, type Skeleton } from "./learn";

/** 音から拍が読めたとみなす、はっきりさ */
const SOUND_SURE = 0.1;
/** 動きだけから読んだテンポを、そのまま信じてよいはっきりさ。合っていた区間は 0.3 以上、違ったときは 0.1 くらいだった（決定 052） */
const MOTION_SURE = 0.25;

/** 踊りを読めるファイル（動画・動きの記録・MMD のモーション） */
export const DANCE_FILES = "video/mp4,video/webm,.bvh,.vmd";

/** ファイルから踊りを覚える。bpm は、使う人が入れたテンポ（なければ、音か動きから推定する）。unsure は、テンポがはっきり読めなかった */
export async function learnFile(file: File, bpm: number | undefined, progress: (done: number) => void, signal: AbortSignal): Promise<{ learned: Learned; unsure: boolean }> {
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
  const beat = sound && beatOfSound(sound.samples, sound.rate, bpm);
  return beat && beat.sure >= SOUND_SURE ? { learned: learnDance(skeleton, beat), unsure: false } : byMotion(skeleton);
}

/** 覚えたものを、名前を付けた踊りにする。from は、使う人が書いた出どころ・利用条件 */
export function asDance(fileName: string, { learned, unsure }: { learned: Learned; unsure: boolean }, from = ""): Dance {
  const name = fileName.replace(/\.[^.]*$/, "").slice(0, 60) || "踊り";
  const source = [fileName.slice(0, 120), from.trim().slice(0, 160)].filter(Boolean).join("・");
  return { version: 1, id: `dance-${Date.now().toString(36)}`, name, ...(unsure ? { unsure } : {}), songs: [], source, ...learned };
}
