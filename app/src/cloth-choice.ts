// ネムの 3D モデルと、その服の動かし方。設定の「見た目」の「3D モデル」で選ぶ。
// now は、いままでのモデル（nemu.vrm）。baked は、服を布として動かす新しいモデル（nemu-next.vrm）。値の名前は、前もって計算した布を使っていたときのまま。
// rebuilt は、体と服を骨格から作り直している下書き（REBUILT_FILE）。モデルのファイルはリポジトリに入れないので、手元に置いた PC でだけ選べる。
// 選んだ値は localStorage に残し、体のウィンドウ（main.ts）は storage のイベントで受け取って、体を読みなおす。

export const CLOTH_KEY = "nemu.cloth";

export type ClothChoice = "now" | "baked" | "rebuilt";

/** 作り直している下書きのモデルの置き場所（public/ から）。Git には入れない（.gitignore） */
export const REBUILT_FILE = "models/nemu-rebuilt.vrm";

/**
 * 踊りのあいだ、前もって計算した布の動き（public/dance-cloth/ と、踊りのフォルダの <id>.cloth.bin）を当てはめるか。
 * 本人が見くらべて、その場で計算する「いつもの布」を選んだので、使わない（2026-12-26）。true にすると、もとに戻る
 */
export const BAKED_DANCES: boolean = false;

/** いま選ばれているもの。選んでいなければ、いままでのモデル */
export function clothChoice(text: string | null = localStorage.getItem(CLOTH_KEY)): ClothChoice {
  return text === "baked" || text === "rebuilt" ? text : "now";
}
