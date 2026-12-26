import { invoke, isTauri } from "@tauri-apps/api/core";
import { type Dance, parseDance } from "./dance";
import { asDance, learnWithSound } from "./learn-file";
import { mergeDance } from "./merge";
import { packTake, parseNotes, resolveDance, SOLVER, type Take } from "./notes";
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
/** 音から読んだ拍が、これよりはっきりしていれば、曲に合わせた踊りとみなす。試した曲は 0.5、話し声に似せた音は 0.1 までだった */
export const BEAT_SURE = 0.2;
/** 音の細かさ（Hz。src-tauri の RATE と同じ） */
const RATE = 16000;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** 並びから、間をそろえて `count` 個選ぶ */
export function spread<T>(items: readonly T[], count: number): T[] {
  if (items.length <= count) return [...items];
  return Array.from({ length: count }, (_, i) => items[Math.floor(((i + 0.5) * items.length) / count)]!);
}

/** 画像をもらえなかった理由（src-tauri/src/dances/watch.rs と合わせる）：使う人が切った・ここまで・この 1 枚は撮れなかった */
type Stop = "off" | "end" | "skip";
/** 続けて撮れなかったら、あきらめる枚数 */
const MAX_SKIPS = 5;
/** 人の動きを読んでいるあいだ、使う人が切っていないかを確かめる間隔（ミリ秒） */
const ALIVE = 2000;

async function nextShot(): Promise<Shot | Stop> {
  try {
    const bytes = await invoke<ArrayBuffer>("dance_watch_frame");
    return { at: new DataView(bytes).getFloat64(0, true), image: new Blob([bytes.slice(8)], { type: "image/jpeg" }) };
  } catch (why) {
    return why === "off" || why === "skip" ? why : "end";
  }
}

/** 1 曲ぶん見て、踊りを作る。覚えられなければ dance は null。again は、また見てよい（すぐ止まった・撮れなかっただけ） */
async function watchOne(): Promise<{ dance: Dance | null; again: boolean; take?: Take }> {
  const [{ readShotsAlone }, { seenSkeleton }] = await Promise.all([import("./video-frame"), import("./video")]);
  const shots: Shot[] = [];
  // 使う人が「見て覚える」を切ったら、読んでいる途中でもやめて、撮った画像を手放す
  const off = new AbortController();
  const alive = setInterval(() => {
    invoke<boolean>("dance_watch_alive").then((on) => on || off.abort(), () => off.abort());
  }, ALIVE);
  try {
    // 人が映っていない動画（歌だけの動画など）を、終わりまで撮り続けない。確かめているあいだも、撮るのは止めない
    let probe: Promise<void> | null = null;
    let nobody = false;
    let skips = 0;
    while (!nobody && !off.signal.aborted) {
      const began = performance.now();
      const shot = await nextShot();
      if (shot === "off") return { dance: null, again: true };
      if (shot === "end" || (shot === "skip" && ++skips > MAX_SKIPS)) break;
      if (shot !== "skip") {
        skips = 0;
        shots.push(shot);
        if (!probe && shot.at >= PROBE_AFTER) {
          probe = readShotsAlone(spread(shots, PROBE_SHOTS), off.signal).then(
            (found) => void (nobody = found.filter(Boolean).length < PROBE_FOUND),
            () => void (nobody = true),
          );
        }
      }
      await sleep(Math.max(0, EVERY - (performance.now() - began)));
    }
    // 確かめる前に終わった（すぐ止めた・タブを替えた）なら、次にまた見る
    if (!probe) return { dance: null, again: true };
    await probe;
    off.signal.throwIfAborted();
    if (nobody) return { dance: null, again: false };
    // 音は、撮り終えたらすぐもらう（人の動きを読んでいるあいだに、古い音が流れていかないように）
    const whole = new Float32Array(await invoke<ArrayBuffer>("dance_watch_sound", { to: shots.at(-1)!.at }));
    const found = await readShotsAlone(shots, off.signal);
    const seen = seenSkeleton(shots.map((s) => s.at), found);
    if (!seen) return { dance: null, again: false };
    const samples = whole.subarray(Math.round(seen.from * RATE), Math.round(seen.to * RATE));
    const sound = samples.some((v) => Math.abs(v) > 0.01) ? { rate: RATE, samples } : null;
    const learned = await learnWithSound(seen.skeleton, sound);
    // 拍が音から読めない（曲に合わせた踊りではない。話している動画など）・音の特徴がない（曲のどこで踊るかが分からない）なら、覚えない
    if ((learned.soundSure ?? 0) < BEAT_SURE || !learned.sound) return { dance: null, again: false };
    const name = `見て覚えた踊り ${new Date().toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`;
    const fresh = { ...asDance(name, learned, "再生していた動画を見て覚えた"), id: `watch-${Date.now().toString(36)}` };
    // 読み取った関節の点だけを残す（画像と音は残さない）。使っていない時に、ここから解き直す（`notes.ts`）
    const take = learned.beat ? packTake(shots.map((s) => s.at), found, learned.beat, learned.learned.from) : undefined;
    // 同じ曲・同じ振り付けを前にも見ていたら、上書きせず、前の踊りに混ぜて精度を上げる（決定 062 の追記）。別の振り付けなら、別の踊りとして覚える
    try {
      // 同じ音の踊りが、振り付けごとにいくつかあることもある。順に試して、混ざったものを残す
      for (const [raw, shift] of await invoke<[unknown, number][]>("dance_watch_like", { sound: learned.sound })) {
        const kept = parseDance(raw);
        const merged = kept && mergeDance(kept, fresh, shift);
        if (merged) return { dance: merged.dance, again: false, ...(take ? { take: { ...take, shift } } : {}) };
      }
    } catch (error) {
      console.error("前に覚えた踊りに混ぜられなかった", error);
    }
    return { dance: fresh, again: false, ...(take ? { take } : {}) };
  } finally {
    clearInterval(alive);
    shots.length = 0;
  }
}

/** 解き直せる踊りがないかを聞く間隔（ミリ秒） */
const RESOLVE_EVERY = 60_000;

/**
 * 使う人が PC を使っていないあいだに、見て覚えた踊りを、残してある関節の点から解き直す（決定 062 の追記）。
 * どれを・いつ解き直すかは src-tauri/src/dances/notes.rs が決める（前の版の解き方で作った踊りを、1 つずつ）
 */
export async function resolveDances() {
  if (!isTauri()) return;
  for (;;) {
    await sleep(RESOLVE_EVERY);
    try {
      const next = await invoke<[unknown, unknown] | null>("dance_notes_next", { solver: SOLVER });
      if (!next) continue;
      const id = (next[0] as { id?: unknown } | null)?.id;
      if (typeof id !== "string") continue;
      const [kept, notes] = [parseDance(next[0]), parseNotes(next[1])];
      let dance: Dance | null = null;
      try {
        dance = kept && notes && resolveDance(kept, notes);
      } catch (error) {
        console.error("踊りを解き直せなかった", error);
      }
      // 踊りや点が読めなくても・解き直せなくても、知らせる（同じ踊りを、何度も試さない）
      await invoke("dance_notes_done", { id, solver: SOLVER, dance });
    } catch (error) {
      console.error(error);
    }
  }
}

export async function watchDances() {
  if (!isTauri()) return;
  for (;;) {
    await sleep(LOOK);
    try {
      if (!(await invoke<boolean>("dance_watch_start"))) continue;
      let result: Awaited<ReturnType<typeof watchOne>> = { dance: null, again: true };
      try {
        result = await watchOne();
      } catch (error) {
        console.error("見て覚えられなかった", error);
      }
      await invoke("dance_watch_done", { ...result, solver: SOLVER });
    } catch (error) {
      console.error(error);
    }
  }
}
