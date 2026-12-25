// 数式の $…$ と、金額の $ を見分ける（改善の切り替え dollar-text）

const JAPANESE = /[ぁ-んァ-ヶ一-龠〜、。]/;

/** 本文 whole の at 文字目から始まる $…$（中身は inner）が、金額の $ を 2 つつないだだけに見えるか */
export function looksLikeMoney(inner: string, whole: string, at: number): boolean {
  const before = whole[at - 1] ?? "";
  const after = whole[at + inner.length + 2] ?? "";
  // 「$5〜$10」：閉じる $ のすぐあとに数字が来る数式は、ふつう書かない
  if (/\d/.test(after) && /^\d/.test(inner)) return true;
  // 「5$と10$」「$5は$より」：\text{…} の外に日本語があり、金額の数字とつながっている
  return JAPANESE.test(inner.replace(/\\(?:text|mathrm)\{[^}]*\}/g, "")) && (/^\d/.test(inner) || /\d/.test(before));
}
