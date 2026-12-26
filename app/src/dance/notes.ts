import type { Dance } from "./dance";
import { type Beat, JOINTS, learnDance, type Learned } from "./learn";
import { mergeDance } from "./merge";
import { type Found, seenSkeleton } from "./video";

// 見て覚えた踊りの「関節の点」（決定 062 の追記）：動画を見たときに読み取った、人の関節の場所だけを残したもの。
// 画像も音も入っていない（人の姿は戻せない）。PC を使っていないあいだに、ここから踊りを解き直す。
// 解き方（下の SOLVER）が新しくなったら、前に見た動画を見直さずに、踊りを作り直せる。

/** 点から踊りを作る解き方の版。解き方を良くしたら 1 つ上げる。前の版で作った踊りは、使っていない時に解き直される */
export const SOLVER = 1;
/** 1 つの踊りに残す動画の数と、1 本の動画のコマの数の上限 */
const MAX_TAKES = 8;
const MAX_SHOTS = 4000;

/** 1 本の動画で読み取ったもの */
export interface Take {
  /** 画像を撮った時刻（見始めてからの秒） */
  at: number[];
  /** その画像で見つかった人（見つからなければ null） */
  found: (Found | null)[];
  /** 音から読んだ拍（first は、人が映っていた区間のはじめからの秒） */
  beat: Beat;
  /** 下書きの踊りのはじめの拍が、人が映っていた区間の何秒目か。解き直しても同じ所から始まったかを確かめる */
  from: number;
  /** 2 本め以降：この動画の音が、1 本めの音より何秒あとに始まるか（`mergeDance` に渡す） */
  shift?: number;
}

export interface Notes {
  version: 1;
  /** この点から、いまの踊りを作った解き方の版 */
  solver: number;
  takes: Take[];
}

const round = (v: number) => Math.round(v * 1e4) / 1e4;
const roundAll = <T>(value: T): T => {
  if (typeof value === "number") return round(value) as T;
  if (Array.isArray(value)) return value.map(roundAll) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, roundAll(v)])) as T;
  return value;
};

/** 1 本の動画で読み取ったものを、残す形にする（数を丸めて、小さくする） */
export function packTake(at: readonly number[], found: readonly (Found | null)[], beat: Beat, from: number): Take {
  return { at: at.map(round), found: found.map(roundAll), beat, from: round(from) };
}

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isVec = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(isNumber);
const isPair = (v: unknown) => v === undefined || (Array.isArray(v) && v.length === 2 && v.every(isNumber));
const isFrame = (v: unknown) => !!v && typeof v === "object" && JOINTS.every((j) => isVec((v as Record<string, unknown>)[j]));

function isFound(v: unknown): v is Found {
  if (!v || typeof v !== "object") return false;
  const f = v as Record<string, unknown>;
  return isFrame(f.frame) && isFrame(f.seen) && isNumber(f.foot) && isNumber(f.leg) && (f.toe === undefined || isNumber(f.toe)) && isPair(f.heel) && isPair(f.lift) && isPair(f.turn);
}

function parseTake(raw: unknown): Take | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  const beat = t.beat as Record<string, unknown> | undefined;
  if (!Array.isArray(t.at) || !Array.isArray(t.found) || t.at.length !== t.found.length || t.at.length > MAX_SHOTS || !t.at.every(isNumber)) return null;
  if (!t.found.every((f) => f === null || isFound(f))) return null;
  if (!beat || !isNumber(beat.bpm) || !(beat.bpm > 0) || !isNumber(beat.first) || !isNumber(beat.sure) || !isNumber(t.from)) return null;
  if (t.shift !== undefined && !isNumber(t.shift)) return null;
  return { at: t.at, found: t.found, beat: { bpm: beat.bpm, first: beat.first, sure: beat.sure }, from: t.from, ...(t.shift !== undefined ? { shift: t.shift } : {}) };
}

/** ファイルから読んだ点を確かめる。読めなければ null */
export function parseNotes(raw: unknown): Notes | null {
  if (!raw || typeof raw !== "object") return null;
  const n = raw as Record<string, unknown>;
  if (n.version !== 1 || !isNumber(n.solver) || !Array.isArray(n.takes) || n.takes.length < 1 || n.takes.length > MAX_TAKES) return null;
  const takes = n.takes.map(parseTake);
  return takes.every((t): t is Take => t !== null) ? { version: 1, solver: n.solver, takes } : null;
}

/** 1 本の動画の点から、踊りを解く。人が映っていた区間が短すぎれば null */
export function solveTake(take: Take): Learned | null {
  const seen = seenSkeleton(take.at, take.found);
  if (!seen) return null;
  try {
    return learnDance(seen.skeleton, take.beat);
  } catch {
    return null;
  }
}

/**
 * 残してある点から、踊り `kept` を解き直す。変わるのは、動き（frames）・表情・肩幅だけ。名前・曲・音の特徴は、そのまま。
 * 1 本めを解いてから、2 本め以降を、見たときと同じように混ぜる。
 * 解き直した踊りが、前と違う長さ・違う所から始まるなら、音の特徴と合わなくなるので、解き直さない（null）
 */
export function resolveDance(kept: Dance, notes: Notes): Dance | null {
  const [first, ...more] = notes.takes;
  const learned = first && solveTake(first);
  if (!learned || learned.beats !== kept.beats || Math.abs(learned.from - first.from) > 1e-3) return null;
  const { seen: _seen, faces: _faces, shoulder: _shoulder, ...rest } = kept;
  let dance: Dance = { ...rest, frames: learned.frames, ...(learned.shoulder ? { shoulder: learned.shoulder } : {}), ...(learned.faces?.length ? { faces: learned.faces } : {}) };
  for (const take of more) {
    const next = solveTake(take);
    if (!next || take.shift === undefined) continue;
    const fresh: Dance = { version: 1, id: kept.id, name: kept.name, songs: [], bpm: next.bpm, beats: next.beats, source: "", frames: next.frames };
    // 解き直して、はじめの拍が動いたぶんだけ、音でそろえたずれも動かす
    dance = mergeDance(dance, fresh, take.shift + (next.from - take.from))?.dance ?? dance;
  }
  return dance;
}
