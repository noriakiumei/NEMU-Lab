import { invoke, isTauri } from "@tauri-apps/api/core";
import { asDance, learnWithSound } from "./learn-file";
import type { Shot } from "./video";

// 見て覚える（決定 062）：使う人が再生している踊りの動画を、横で見て覚える。
// いつ・どのウィンドウを見るかは src-tauri/src/dances/watch.rs が決める。ここは、もらった画像から人の動きを読んで、踊りにする。
// 画像と音は、読み終えたら手放す（ファイルには置かない）。

/** 見始めてよいかを聞く間隔（ミリ秒）と、画像をもらう間隔（ミリ秒） */
const LOOK = 4000;
const EVERY = 55;
/** はじめのこの秒数で、人が映っているかを確かめる。確かめる枚数と、人がいたとみなす枚数 */
const PROBE_AFTER = 5;
const PROBE_SHOTS = 6;
const PROBE_FOUND = 3;
/** 音の細かさ（Hz。src-tauri の RATE と同じ） */
const RATE = 16000;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** 並びから、間をそろえて `count` 個選ぶ */
export function spread<T>(items: readonly T[], count: number): T[] {
  if (items.length <= count) return [...items];
  return Array.from({ length: count }, (_, i) => items[Math.floor(((i + 0.5) * items.length) / count)]!);
}

async function nextShot(): Promise<Shot | null> {
  try {
    const bytes = await invoke<ArrayBuffer>("dance_watch_frame");
    return { at: new DataView(bytes).getFloat64(0, true), image: new Blob([bytes.slice(8)], { type: "image/jpeg" }) };
  } catch {
    // 曲が替わった・止まった・ウィンドウが見えなくなった・長さの上限まで見た
    return null;
  }
}

/** 1 曲ぶん見て、踊りを作る。覚えられなければ null */
async function watchOne() {
  const [{ readShotsAlone }, { seenSkeleton }] = await Promise.all([import("./video-frame"), import("./video")]);
  const shots: Shot[] = [];
  // 人が映っていない動画（歌だけの動画など）を、終わりまで撮り続けない。確かめているあいだも、撮るのは止めない
  let probe: Promise<void> | null = null;
  let nobody = false;
  for (;;) {
    const began = performance.now();
    const shot = await nextShot();
    if (!shot || nobody) break;
    shots.push(shot);
    if (!probe && shot.at >= PROBE_AFTER) {
      probe = readShotsAlone(spread(shots, PROBE_SHOTS)).then(
        (found) => void (nobody = found.filter(Boolean).length < PROBE_FOUND),
        () => void (nobody = true),
      );
    }
    await sleep(Math.max(0, EVERY - (performance.now() - began)));
  }
  await probe;
  if (!probe || nobody) return null;
  const found = await readShotsAlone(shots);
  const seen = seenSkeleton(shots.map((s) => s.at), found);
  shots.length = 0;
  if (!seen) return null;
  const bytes = await invoke<ArrayBuffer>("dance_watch_sound", { from: seen.from, to: seen.to });
  const samples = new Float32Array(bytes);
  const sound = samples.some((v) => Math.abs(v) > 0.01) ? { rate: RATE, samples } : null;
  const learned = await learnWithSound(seen.skeleton, sound);
  // 音の特徴がなければ、曲のどこで踊るかが分からないので、覚えない
  if (!learned.sound) return null;
  const dance = asDance(`見て覚えた踊り ${new Date().toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`, learned, "再生していた動画を見て覚えた");
  return { ...dance, id: `watch-${Date.now().toString(36)}` };
}

export async function watchDances() {
  if (!isTauri()) return;
  for (;;) {
    await sleep(LOOK);
    try {
      if (!(await invoke<boolean>("dance_watch_start"))) continue;
      let dance = null;
      try {
        dance = await watchOne();
      } catch (error) {
        console.error("見て覚えられなかった", error);
      }
      await invoke("dance_watch_done", { dance });
    } catch (error) {
      console.error(error);
    }
  }
}
