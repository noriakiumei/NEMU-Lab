// ネムの服の動き。設定の「見た目」で選ぶ。
// now は、いままでの服（nemu.vrm）。baked は、服を布として動かす新しい服（nemu-next.vrm）で、踊りのあいだは、前もって計算した布の動き（public/dance-cloth/）を当てはめる。
// 選んだ値は localStorage に残し、体のウィンドウ（main.ts）は storage のイベントで受け取って、体を読みなおす。

export const CLOTH_KEY = "nemu.cloth";

export type ClothChoice = "now" | "baked";

/** いま選ばれているもの。選んでいなければ、いままでの服 */
export function clothChoice(text: string | null = localStorage.getItem(CLOTH_KEY)): ClothChoice {
  return text === "baked" ? "baked" : "now";
}
