import { readShots, type Shot } from "./video";

// 見て覚えるときの、人を読む仕事。NEMU. の絵と別のスレッドで動かす（同じスレッドだと、読み始めの準備のあいだ、NEMU. が数秒止まる）。
// 開くのは video-page.ts。やめるときは、スレッドごと片づける

// MediaPipe の部品は、`import` では中身が外から見えない書き方なので、読み込んでそのまま動かす（MediaPipe が、この名前の関数を先に使う）
Object.assign(self, {
  import: async (url: string) => {
    const file = await fetch(url);
    if (!file.ok) throw new Error(`部品を読み込めませんでした（${file.status}）`);
    (0, eval)(await file.text());
  },
});

self.onmessage = ({ data }: MessageEvent<readonly Shot[]>) => {
  readShots(data).then(
    (found) => self.postMessage({ found }),
    (error: unknown) => self.postMessage({ error: String(error) }),
  );
};
