import { type Dance, PER_BEAT } from "../dance/dance";
import { watchedDances } from "../dance/watched";
import type { SongFeel } from "../backend";

// 「踊る」の振り付け（dance/）から切り出した、「曲にノル」の乗り方。
// 動きのデータは踊りのものをそのまま使うので、踊りのほうの形を直すと、こちらも変わる。
// 増やすときは、PARTS に 1 行足す。切り出すのは、くり返しても乗って見えるところ（終わりの形が、はじめの形につながる拍数）。
// 床についた足は動かさない（stay。characters/groove-pose.ts が脚の形を決める）ので、足の運びが主役の振り付けは向かない。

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
export function part(id: string, name: string, from: number, beats: number, usual: number, slow: number, feels: readonly SongFeel[]): GroovePart {
  const whole = watchedDances.find((d) => d.id === id);
  if (!whole) throw new Error(`踊りがない：${id}`);
  return { dance: { ...whole, id: `part-${id}`, name, beats, songs: [], frames: whole.frames.slice(from * PER_BEAT, (from + beats) * PER_BEAT) }, usual, slow, feels };
}

// 「抱きしめて左右に揺れる」「両手を広げて胸で交差」「ヘッドホンに手を当てて揺れる」は、人がノるときにはしない動きなので外した（本人の指定、2026-12-24）。
// 「ギターを弾くまね」も外した（本人の指定、2026-12-25）。
// 「両手の人差し指」（中心に集めて、左右に広げる）も外した（本人の指定、2026-12-26）
// 「手をひらいて合わせる」（顔の前で両手を開く）も、何の動きか分からないので外した（本人の講評、2026-12-26）。いまは 1 つもない
export const PARTS: readonly GroovePart[] = [];
