import { type Dance, PER_BEAT } from "../dance/dance";
import { watchedDances } from "../dance/watched";
import type { SongFeel } from "../backend";

// 「踊る」の振り付け（dance/）から切り出した、「曲にノル」の乗り方。
// 動きのデータは踊りのものをそのまま使うので、踊りのほうの形を直すと、こちらも変わる。
// 増やすときは、PARTS に 1 行足す。切り出すのは、くり返しても乗って見えるところ（終わりの形が、はじめの形につながる拍数）。
// 床についた足は動かさない（characters/dance-pose.ts の stay）ので、足の運びが主役の振り付けは向かない。

export interface GroovePart {
  /** 切り出したところだけの踊り。くり返して使う */
  dance: Dance;
  /** 選ばれやすさ（ふつうの曲・ゆっくりの曲） */
  usual: number;
  slow: number;
  /** 合う雰囲気 */
  feels: readonly SongFeel[];
}

/** 踊り id の、from 拍めから beats 拍 */
function part(id: string, name: string, from: number, beats: number, usual: number, slow: number, feels: readonly SongFeel[]): GroovePart {
  const whole = watchedDances.find((d) => d.id === id);
  if (!whole) throw new Error(`踊りがない：${id}`);
  return { dance: { ...whole, id: `part-${id}`, name, beats, songs: [], frames: whole.frames.slice(from * PER_BEAT, (from + beats) * PER_BEAT) }, usual, slow, feels };
}

export const PARTS: readonly GroovePart[] = [
  // 「心予報」
  part("watched-palms", "手をひらいて合わせる", 0, 2, 1, 0.5, ["bouncy"]),
  part("watched-fingers", "両手の人差し指を左右へ", 0, 4, 1, 0, ["bouncy"]),
  part("watched-claps", "顔の横で手をたたく", 0, 2, 1, 0.5, ["bouncy"]),
  part("watched-hug", "抱きしめて左右に揺れる", 1, 2, 0.5, 1.5, ["gentle"]),
  // 「快晴」
  part("watched-cross", "両手を広げて胸で交差", 0, 4, 1, 0, ["bouncy", "intense"]),
  part("watched-listen", "ヘッドホンに手を当てて揺れる", 0, 2, 1, 1, ["gentle", "bouncy"]),
  part("watched-guitar", "ギターを弾くまね", 0, 4, 1, 0, ["intense"]),
];
