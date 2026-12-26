import { type Found, readVideo, type Shot } from "./video";
import workerFile from "./video-worker.ts?worker&url";

// dance-video.html の中身。開いた側（video-frame.ts）が、この関数を呼ぶ
declare global {
  interface Window {
    readDanceVideo?: typeof readVideo;
    readDanceShots?: typeof readShotsApart;
  }
}

/** 撮った画像から、人を別のスレッドで読む */
function readShotsApart(shots: readonly Shot[], signal?: AbortSignal): Promise<(Found | null)[]> {
  // ファイルから直接開くと、このページの「外へつながらない」決まりが引き継がれない。このページで作った中身から開けば、引き継がれる
  const start = URL.createObjectURL(new Blob([`import ${JSON.stringify(new URL(workerFile, location.href).href)};`], { type: "text/javascript" }));
  const worker = new Worker(start, { type: "module" });
  return new Promise<(Found | null)[]>((resolve, reject) => {
    signal?.throwIfAborted();
    signal?.addEventListener("abort", () => reject(signal.reason as Error), { once: true });
    worker.onerror = (event) => reject(new Error(event.message || "人を読む準備ができませんでした"));
    worker.onmessage = ({ data }: MessageEvent<{ found: (Found | null)[] } | { error: string }>) => ("found" in data ? resolve(data.found) : reject(new Error(data.error)));
    worker.postMessage(shots);
  }).finally(() => {
    worker.terminate();
    URL.revokeObjectURL(start);
  });
}

window.readDanceVideo = readVideo;
window.readDanceShots = readShotsApart;
window.dispatchEvent(new Event("dance-video-ready"));
