import { type Dance, NAMES, PER_BEAT } from "./dance";
import { facesOf, shapeClaps } from "./learn";

// 同じ曲・同じ振り付けの動画を何本か見て、1 つの踊りの精度を上げる（決定 062 の追記）。
// 前に覚えた踊り（kept）と、いま見た踊り（fresh）を、音でそろえた時刻で重ねて、区切りごとに混ぜる。
// 1 本の動画からは奥行きが読みにくい。人・角度の違う動画では読み違いの向きも違うので、混ぜると打ち消し合う。
// 混ぜるのは踊りの値だけ。動画・画像・音は、ここには来ない。

/** 混ぜるのに要る、重なりの長さ（拍） */
const MIN_OVERLAP = 8;
/** 同じ振り付けとみなす、動きの近さ（−1〜1。腕と体の動きの、平均からのずれが、どれだけ同じ向きか）。同じ動画の読み直しは 0.8 前後、別の所・別の踊りは 0.2 より下だった */
const SAME = 0.4;
/** 左右を入れ替えたほうが、これより近ければ、反転した動画とみなして直す */
const MIRRORED = 0.15;
/** 音でそろえた時刻を、動きでさらに合わせる幅（区切り）と、きざみ */
const LAG = 3;
const LAG_STEP = 0.5;
/** 重なりの端で、混ぜる割合を 0 から上げていく長さ（区切り） */
const RAMP = PER_BEAT;
/** 値の上限（dance.ts の LIMIT と同じ） */
const LIMIT = 2;

/** 向きと長さを持つ 3 つ組（腕・脚・両手の間）の、はじめの番号 */
export const TRIPLES = NAMES.flatMap((name, i) => (name.endsWith("X") && NAMES[i + 1] === `${name.slice(0, -1)}Y` && NAMES[i + 2] === `${name.slice(0, -1)}Z` ? [i] : []));
/** 近さを比べる値：腕の向きと、腰の左右・上半身の傾き */
const COMPARED = NAMES.flatMap((name, i) => (/^(left|right)(Arm|Fore)[XYZ]$/.test(name) || name === "x" || name === "roll" ? [i] : []));
const HANDS = NAMES.indexOf("handsX");

/** 左右を入れ替えた 1 区切り */
export function mirrorRow(row: readonly number[]): number[] {
  return row.map((_, i) => {
    const name = NAMES[i]!;
    const side = /^(left|right)(.*)$/.exec(name);
    if (side) {
      const other = NAMES.indexOf(`${side[1] === "left" ? "right" : "left"}${side[2]}` as (typeof NAMES)[number]);
      // 体の左がプラスの値（〜X・つま先の向き）は、入れ替えて符号も変える
      return /X$|Toe$/.test(name) ? -row[other]! : row[other]!;
    }
    // 両手の間は「右の手首から左の手首へ」。手を入れ替えるので、左右の成分だけが残る
    if (name === "handsY" || name === "handsZ") return -row[i]!;
    return ["x", "yaw", "roll", "twist", "headRoll", "hipTilt"].includes(name) ? -row[i]! : row[i]!;
  });
}

/** fresh を、kept の区切りに並べ直す。重ならない区切りは null。shift は、fresh の時刻に足すと kept の時刻になる秒数 */
function onGridOf(kept: Dance, fresh: Dance, rows: readonly (readonly number[])[], shift: number, width: number): (number[] | null)[] {
  return kept.frames.map((_, k) => {
    const seconds = ((k / PER_BEAT) * 60) / kept.bpm - shift;
    const s = (seconds * fresh.bpm * PER_BEAT) / 60;
    const i = Math.floor(s);
    if (i < 0 || i + 1 >= rows.length) return null;
    const [a, b, u] = [rows[i]!, rows[i + 1]!, s - i];
    return Array.from({ length: width }, (_, c) => a[c]! + (b[c]! - a[c]!) * u);
  });
}

/** 重なっている区切りでの、動きの近さ（−1〜1）と、重なりの長さ（区切り） */
function alike(kept: readonly (readonly number[])[], fresh: readonly (number[] | null)[]): { near: number; shared: number } {
  const pairs = kept.flatMap((row, k) => (fresh[k] ? [[row, fresh[k]!] as const] : []));
  if (pairs.length === 0) return { near: -1, shared: 0 };
  let [ab, aa, bb] = [0, 0, 0];
  for (const c of COMPARED) {
    const meanA = pairs.reduce((sum, [a]) => sum + a[c]!, 0) / pairs.length;
    const meanB = pairs.reduce((sum, [, b]) => sum + b[c]!, 0) / pairs.length;
    for (const [a, b] of pairs) {
      const [x, y] = [a[c]! - meanA, b[c]! - meanB];
      ab += x * y;
      aa += x * x;
      bb += y * y;
    }
  }
  return { near: aa > 1e-9 && bb > 1e-9 ? ab / Math.sqrt(aa * bb) : -1, shared: pairs.length };
}

export interface Merged {
  dance: Dance;
  /** 動きの近さ・左右を入れ替えたか・動きで合わせ直した秒数・重なった拍 */
  near: number;
  mirrored: boolean;
  lag: number;
  beats: number;
}

/**
 * kept に fresh を混ぜた踊り。長さ・テンポ・曲・音の特徴は kept のまま、重なっている所の動きだけが変わる。
 * shift は、音でそろえた時刻のずれ（fresh の、はじめの拍からの秒数に足すと、kept の秒数になる）。
 * 重なりが短い・別の振り付けなら null（fresh は、別の踊りとして残す）
 */
export function mergeDance(kept: Dance, fresh: Dance, shift: number): Merged | null {
  const width = kept.frames[0]!.length;
  // 前の踊りにある値（つま先の向きなど）が、いまの踊りにないなら、混ぜない（前の踊りの値を削らない）
  if (fresh.frames[0]!.length < width) return null;
  const slot = 60 / kept.bpm / PER_BEAT;
  let best: { near: number; mirrored: boolean; lag: number; rows: (number[] | null)[] } | null = null;
  for (const mirrored of [false, true]) {
    const rows = mirrored ? fresh.frames.map(mirrorRow) : fresh.frames;
    for (let lag = -LAG; lag <= LAG; lag += LAG_STEP) {
      const placed = onGridOf(kept, fresh, rows, shift + lag * slot, width);
      const { near, shared } = alike(kept.frames, placed);
      if (shared < MIN_OVERLAP * PER_BEAT) continue;
      // そのままのほうを先に見る。反転は、はっきり近いときだけ選ぶ。同じ向きの中では、ずらさないほうを少しだけ優先する
      const better = !best || (mirrored !== best.mirrored ? near > best.near + MIRRORED : near - 0.002 * Math.abs(lag) > best.near - 0.002 * Math.abs(best.lag));
      if (better) best = { near, mirrored, lag, rows: placed };
    }
  }
  if (!best || best.near < SAME) return null;

  const seen = Math.max(1, kept.seen ?? 1);
  const placed = best.rows;
  // 重なりの端（踊りの端ではない所）では、混ぜる割合を少しずつ上げる。つなぎ目で形が飛ばないように
  const edge = placed.map((row, k) => {
    if (!row) return 0;
    let near = RAMP;
    for (let d = 1; d <= RAMP; d++) {
      // 踊りは、終わりからはじめへ戻って続く。端をまたいだ先も見る
      if (!placed[(k - d + placed.length) % placed.length] || !placed[(k + d) % placed.length]) {
        near = d;
        break;
      }
    }
    const u = near / RAMP;
    return u * u * (3 - 2 * u);
  });
  const frames = kept.frames.map((row, k) => {
    const other = placed[k];
    const w = edge[k]! / (seen + 1);
    const out = row.slice(0, width).map((v, c) => (other ? v + (other[c]! - v) * w : v));
    if (other) {
      // 向きを混ぜると、長さが縮む（腕が短く、手拍子の手が近く読まれる）。長さは、長さどうしで混ぜる
      for (const c of TRIPLES) {
        if (c + 2 >= width) continue;
        const [a, b, m] = [Math.hypot(row[c]!, row[c + 1]!, row[c + 2]!), Math.hypot(other[c]!, other[c + 1]!, other[c + 2]!), Math.hypot(out[c]!, out[c + 1]!, out[c + 2]!)];
        if (m < 1e-6) continue;
        const scale = (a + (b - a) * w) / m;
        for (let axis = 0; axis < 3; axis++) out[c + axis]! *= scale;
      }
    }
    return out;
  });
  const shared = placed.flatMap((row, k) => (row ? [k] : []));
  // 手拍子は、打つ所が 1 区切りずれて混ざると、手が合わなくなる。混ぜたあとで、もう一度、打つ形に直す
  if (HANDS >= 0 && HANDS + 2 < width) shapeClaps(frames, HANDS);
  for (const row of frames) row.forEach((v, c) => (row[c] = Math.round(Math.min(LIMIT, Math.max(-LIMIT, v)) * 1000) / 1000));
  const faces = facesOf(frames);
  const dance: Dance = { ...kept, frames, seen: seen + 1 };
  if (faces.length > 0) dance.faces = faces;
  return { dance, near: best.near, mirrored: best.mirrored, lag: best.lag * slot, beats: shared.length / PER_BEAT };
}
