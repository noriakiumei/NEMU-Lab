// 見たものの話（決定 095）：ネムが、使う人に見せてもらったものを見て言ったこと。中身が入っているので、
// チャットの記録（localStorage・ファイル・同期）には番号と決まった文だけを残し、返事そのものは、開いているあいだだけ
// バックエンド（see/told.rs）から番号で読んで出す。
const told = new Map<string, string | null>();
/** 捨てた回数。読んでいるあいだに増えたら、届いた返事も捨てる */
let dropped = 0;

/** まだ読んでいない番号の返事を読む。もうないもの（アプリを開き直したあと）は、記録の文のまま出す */
export async function loadTold(turns: Iterable<{ seen?: string }>, read: (id: string) => Promise<string | null>): Promise<void> {
  for (const { seen } of turns) {
    if (!seen || told.has(seen)) continue;
    const before = dropped;
    const text = await read(seen).catch(() => null);
    told.set(seen, before === dropped ? text : null);
  }
}

/** 記録に残る文。Rust の `see/told.rs` の KEPT と同じ */
export const KEPT = "（見たものの話）";

/** 画面に出す文 */
export function shownText(turn: { seen?: string; text: string }): string {
  return (turn.seen && told.get(turn.seen)) || turn.text;
}

/** 忘れたことばをふくむ返事を捨てる。words がなければ全部 */
export function dropTold(words?: string[]): void {
  dropped++;
  for (const [id, text] of told) {
    if (!words || words.some((word) => text?.includes(word))) told.set(id, null);
  }
}
