// チャットの記録を、ファイル（chat/history.rs）と混ぜた結果に置き換えるときの決まり（chat.ts から使う）。
// 記録を送ってから返ってくるまでのあいだに、画面で足したり変えたりした発言は、画面のものを残す。

/** 混ぜるのに使うところだけ（chat.ts の Turn） */
export type Filed = { id?: string; from: string; at?: number };

/** キーの順によらずにくらべる */
export function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}

function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v)
        .sort(([x], [y]) => (x < y ? -1 : 1))
        .map(([k, x]) => [k, sorted(x)]),
    );
  }
  return v;
}

/**
 * いまの記録 now を、送った記録 sent とファイルと混ぜた記録 merged から作り直す。
 * arrived は、ほかから届いた（sent になかった）発言
 */
export function rebase<T extends Filed>(now: T[], sent: T[], merged: T[], keep: number): { next: T[]; arrived: T[] } {
  const before = new Map(sent.map((t) => [t.id, t]));
  const after = new Map(merged.map((t) => [t.id, t]));
  const next: T[] = [];
  for (const turn of now) {
    const was = before.get(turn.id);
    if (!was || !same(was, turn)) next.push(turn);
    else if (after.has(turn.id)) next.push(after.get(turn.id)!);
  }
  const have = new Set(next.map((t) => t.id));
  const arrived = merged.filter((t) => !have.has(t.id) && !before.has(t.id));
  next.push(...arrived);
  // 時刻の順（同じなら元の順）
  const sortedNext = next
    .map((t, i) => ({ t, i }))
    .sort((a, b) => (a.t.at ?? 0) - (b.t.at ?? 0) || a.i - b.i)
    .map(({ t }) => t);
  return { next: sortedNext.slice(-keep), arrived };
}
