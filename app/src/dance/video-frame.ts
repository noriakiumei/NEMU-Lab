import type { Skeleton } from "./learn";
import type {} from "./video-page";

// 踊りの動画を、外へつながらないページ（dance-video.html）の中で読む。読み終えたら、ページごと片づける（モデルのメモリも空く）

const READY_LIMIT = 20000;

export async function readVideoAlone(file: File, progress: (done: number) => void, signal: AbortSignal): Promise<Skeleton> {
  const frame = document.createElement("iframe");
  // 画面には出さない。display: none にすると、動画のコマが進まないことがある
  Object.assign(frame.style, { position: "fixed", width: "1px", height: "1px", opacity: "0", pointerEvents: "none", border: "0" });
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.src = "/dance-video.html";
  try {
    const read = await new Promise<NonNullable<Window["readDanceVideo"]>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("動画を読む準備ができませんでした")), READY_LIMIT);
      frame.addEventListener("load", () => {
        const page = frame.contentWindow!;
        const ready = () => {
          if (!page.readDanceVideo) return false;
          clearTimeout(timer);
          resolve(page.readDanceVideo);
          return true;
        };
        if (!ready()) page.addEventListener("dance-video-ready", ready, { once: true });
      });
      document.body.append(frame);
    });
    return await read(file, progress, signal);
  } finally {
    frame.remove();
  }
}
