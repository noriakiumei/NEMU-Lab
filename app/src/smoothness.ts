// 動きのなめらかさ（体を 1 秒に何回まで描くか）。設定の「見た目」で選ぶ。
// 描く回数を減らすと、そのぶん CPU と GPU が空く。実測は docs/decisions/029-draw-only-when-needed.md の「動きのなめらかさ」。
// 選んだ値は localStorage に残し、体のウィンドウ（main.ts）は storage のイベントで受け取る。

export const SMOOTHNESS_KEY = "nemu.smoothness";

export type Smoothness = "smooth" | "normal" | "light";

/** 1 秒に描く回数の上限。busy は動いているとき、calm はほとんど動いていないとき（Actor.calm） */
export const SMOOTHNESS: Record<Smoothness, { busy: number; calm: number }> = {
  // モニターが 60Hz なら、動いているあいだは 60 回になる（#461 から変えていない値）
  smooth: { busy: 75, calm: 30 },
  normal: { busy: 30, calm: 20 },
  light: { busy: 20, calm: 15 },
};

/** いま選ばれているもの。選んでいなければ、いままでどおりの smooth */
export function smoothness(text: string | null = localStorage.getItem(SMOOTHNESS_KEY)): Smoothness {
  return text === "normal" || text === "light" ? text : "smooth";
}
