import type { Emotion } from "../messages";

// 返事のことばから、どんな気持ちの顔で話すかを決める。AI は使わない。
// 気持ちの名前・ことばの決まり・選び方は、声の話し方（src-tauri/voice/delivery.py の FEELINGS・RULES・choose）と同じにして、
// 声と顔の気持ちがずれないようにする。片方を変えたら、もう片方も変える（tests/face.test.mjs が、決まりが同じかを見る）

export type Feeling =
  | "neutral" | "joy" | "sad" | "surprise" | "laugh" | "shy" | "drowsy" | "pout" | "worry" | "relief" | "cheer";

/** 先に合ったものを使う。その気持ちのときしか言わないことばだけ */
export const FEELING_RULES: [Feeling, string][] = [
  ["drowsy", "ふぁ|むにゃ|ねむ(い|たい|くな)|眠(い|たい|くな)|うとうとし(て(い)?る|ちゃう|そう)|おやすみ"],
  ["shy", "照れ|はずかし|恥ずかし|ほめ(ないで|られ)|べ、べつに|^(.)、\\1"],
  ["laugh", "^(えへへ|あはは|ふふ|くすくす|うふふ|にひひ)"],
  ["surprise", "^(えっ|ええっ|わっ|うそ[、！？!?]|まさか|なんと)|[！!][？?]|[？?][！!]"],
  ["sad", "悲し|かなし|さみし|さびし|寂し|つら[いか]|残念|しょんぼり|ごめん(ね|なさい)"],
  ["pout", "^(むー|むぅ|もう[、！!]|ちぇ)|ずるい|ひどい|ってば|のに[…。]*$"],
  ["worry", "(だいじょうぶ|大丈夫)[？?]|疲れて(ない|る)[？?]|無理しないで|心配|休も[うっ]|顔色"],
  ["relief", "よかったぁ|よかった[。！!…]|ほっとし|安心|無事で"],
  ["cheer", "できるよ|がんば[れっろ]|頑張[れっろ]|応援|あと少し|(だいじょうぶ|大丈夫)[、。]|平気"],
  ["joy", "やった|うれし|嬉し|わーい|最高|すご[いー]|ありがと.*[！!]"],
];
const RULES = FEELING_RULES.map(([feeling, pattern]) => [feeling, new RegExp(pattern)] as const);
const BRIGHT: readonly Feeling[] = ["joy", "laugh", "surprise"];
const QUIET: readonly Feeling[] = ["sad", "worry", "drowsy", "pout"];

/** それぞれの気持ちに、いちばん近い VRM の決まった表情（足した表情のないモデルと、スライムが使う） */
export const FEELING_EMOTION: Record<Feeling, Emotion> = {
  neutral: "neutral", joy: "happy", laugh: "happy", surprise: "surprised", sad: "sad", worry: "sad",
  shy: "relaxed", drowsy: "relaxed", pout: "angry", relief: "relaxed", cheer: "happy",
};

/** 名前がわかる気持ちか（バックエンドから来た文字を確かめる） */
export function asFeeling(name: string | null | undefined): Feeling | null {
  return name && Object.hasOwn(FEELING_EMOTION, name) ? (name as Feeling) : null;
}

/**
 * 1 文を話すときの気持ち。ことばに出ていなければ、いまの気分（mood）のまま。
 * 1 つの返事の中で、明るい気持ちと沈んだ気持ちを行き来させない（previous は、その返事のここまでの気持ち）
 */
function choose(sentence: string, mood: Feeling, previous: readonly Feeling[]): Feeling {
  const found = RULES.find(([, pattern]) => pattern.test(sentence))?.[0];
  if (!found || found === mood) return mood;
  if (QUIET.includes(mood) && BRIGHT.includes(found)) return "neutral";
  for (const [group, other] of [[BRIGHT, QUIET], [QUIET, BRIGHT]]) {
    if (group.includes(found) && previous.some((feeling) => other.includes(feeling))) return mood;
  }
  return found;
}

/** 気持ちがとくに強い文だけの、大げさな顔。hyper：大はしゃぎ、heart：大好き、blank：ことばを失う */
export type Burst = "hyper" | "heart" | "blank";
/** 大げさな顔をすることばと、そのときの気持ち（沈んだ話の途中では出さない）。声の話し方は変えない */
const BURSTS: [Burst, RegExp, readonly Feeling[]][] = [
  ["heart", /(大好き|だいすき)(?!じゃ|では)/, ["neutral", "joy", "laugh", "shy", "cheer"]],
  ["hyper", /^(やった|わーい|よっしゃ)[ーぁあっ〜]*[！!]|最高[ーっ〜]*[！!]/, ["neutral", "joy", "laugh"]],
  ["blank", /^(え|えっ|は|はっ|うそ)[、]?…+[？?！!。]*$/, ["neutral", "surprise"]],
];
const burstOf = (line: string, feeling: Feeling) =>
  BURSTS.find(([, pattern, feelings]) => feelings.includes(feeling) && pattern.test(line))?.[0];

/** 返事の 1 文ぶん。burst は、大げさな顔をするときだけ付く（1 つの返事に 1 回まで） */
export interface FeelingLine {
  feeling: Feeling;
  seconds: number;
  burst?: Burst;
}

/** 短い文でも、この字数の文と同じ長さだけ顔を見せる */
const SHORTEST = 8;

/** 返事を文に分け、seconds 秒を文の長さで分けて、それぞれの文を話すあいだの気持ちと長さ（秒）を並べる。続けて同じ気持ちなら 1 つにまとめる */
export function readFeelings(text: string, mood: Feeling = "neutral", seconds = 6): FeelingLine[] {
  const said: Feeling[] = [];
  const out: FeelingLine[] = [];
  for (const sentence of text.match(/[^。！？!?\n]+[。！？!?…]*|[。！？!?…]+/g) ?? []) {
    const line = sentence.trim();
    if (!line) continue;
    const feeling = choose(line, mood, said);
    said.push(feeling);
    const size = Math.max(SHORTEST, [...line].length);
    const last = out[out.length - 1];
    const burst = QUIET.includes(mood) || out.some((l) => l.burst) ? undefined : burstOf(line, feeling);
    if (last?.feeling === feeling && !last.burst && !burst) last.seconds += size;
    else out.push(burst ? { feeling, seconds: size, burst } : { feeling, seconds: size });
  }
  const total = out.reduce((sum, line) => sum + line.seconds, 0);
  return out.map((line) => ({ ...line, seconds: (line.seconds / total) * seconds }));
}
