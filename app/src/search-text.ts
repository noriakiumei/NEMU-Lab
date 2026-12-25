// 画面の中を探すときの、文字のそろえ方。大文字と小文字・全角と半角・ひらがなとカタカナを区別しない。

/** 探すためにそろえた文字 */
export function fold(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/** query の言葉（空白で区切る）を全部ふくむか。空なら、いつも true */
export function matches(text: string, query: string): boolean {
  const folded = fold(text);
  return fold(query).split(/\s+/).every((word) => folded.includes(word));
}
