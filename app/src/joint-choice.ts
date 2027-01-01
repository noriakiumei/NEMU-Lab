// ネムの関節の動かし方。設定の「見た目」の「関節の動き」で選ぶ。
// now は、いままでどおり。joints は試作で、肩を「鎖骨、肩甲骨、胸の丸み」の組み立てで動かし、ひざ・ひじ・股関節を人の曲がる範囲で止める
// （characters/shoulder-rhythm.ts、characters/joint-limits.ts）。モデルのファイルは変えない。
// 効くのは、3D モデルで「新しいモデル」を選んでいるときだけ。いままでのモデルは、コートの形を腕の角度ごとの形の混ぜ合わせで出していて（coat.ts）、
// 肩の場所が動くと袖が腕から外れるため。
// 選んだ値は localStorage に残し、体のウィンドウ（main.ts）は storage のイベントで受け取って、体を読みなおす。

export const JOINT_KEY = "nemu.joints";

export type JointChoice = "now" | "joints";

/** いま選ばれているもの。選んでいなければ、いままでどおり */
export function jointChoice(text: string | null = localStorage.getItem(JOINT_KEY)): JointChoice {
  return text === "joints" ? "joints" : "now";
}
