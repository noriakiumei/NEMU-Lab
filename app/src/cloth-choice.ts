// ネムの 3D モデルと、その服の動かし方。設定の「見た目」の「3D モデル」で選ぶ。
// now は、いままでのモデル（nemu.vrm）。baked は、服を布として動かす新しいモデル（nemu-next.vrm）で、踊りのあいだは、前もって計算した布の動き（public/dance-cloth/）を当てはめる。
// 選んだ値は localStorage に残し、体のウィンドウ（main.ts）は storage のイベントで受け取って、体を読みなおす。

export const CLOTH_KEY = "nemu.cloth";

export type ClothChoice = "now" | "baked";

/** いま選ばれているもの。選んでいなければ、いままでのモデル */
export function clothChoice(text: string | null = localStorage.getItem(CLOTH_KEY)): ClothChoice {
  return text === "baked" ? "baked" : "now";
}
