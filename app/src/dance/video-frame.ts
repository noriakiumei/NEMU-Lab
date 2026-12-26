import type { Skeleton } from "./learn";
import type { Shot } from "./video";
import type {} from "./video-page";

// 踊りの動画を、外へつながらないページ（dance-video.html）の中で読む。読み終えたら、ページごと片づける（モデルのメモリも空く）

const READY_LIMIT = 20000;

/** 外へつながらないページを開いて、その中の関数で仕事をする。終わったら、ページごと片づける */
async function alone<T>(work: (page: Window) => Promise<T>): Promise<T> {
  const frame = document.createElement("iframe");
  // 画面には出さない。display: none にすると、動画のコマが進まないことがある
  Object.assign(frame.style, { position: "fixed", width: "1px", height: "1px", opacity: "0", pointerEvents: "none", border: "0" });
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.src = "/dance-video.html";
  try {
    const page = await new Promise<Window>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("動画を読む準備ができませんでした")), READY_LIMIT);
      frame.addEventListener("load", () => {
        const page = frame.contentWindow!;
        const ready = () => {
          if (!page.readDanceVideo) return false;
          clearTimeout(timer);
          resolve(page);
          return true;
        };
        if (!ready()) page.addEventListener("dance-video-ready", ready, { once: true });
      });
      document.body.append(frame);
    });
    return await work(page);
  } finally {
    frame.remove();
  }
}

export const readVideoAlone = (file: File, progress: (done: number) => void, signal: AbortSignal): Promise<Skeleton> => alone((page) => page.readDanceVideo!(file, progress, signal));

/** 撮った画像（見て覚える）から、人を読む */
export const readShotsAlone = (shots: readonly Shot[], signal?: AbortSignal) => alone((page) => page.readDanceShots!(shots, signal));
