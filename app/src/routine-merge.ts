// ルーティンの一覧を、ほかの PC で変えた分と混ぜる（改善の切り替えの routine-sync。routine.ts から使う）

/**
 * 前にそろえた一覧 base と、こちらの一覧 mine、届いた一覧 theirs を、id ごとに混ぜる。
 * こちらで変えていないものは届いたほう、変えたものはこちらを残す。片方で消したものは、もう片方で変えていなければ消す。
 * mine にあるものは、同じオブジェクトのまま中身を替える（画面の行が、そのオブジェクトを直しているため）
 */
export function mergeRoutines<T extends { id: string }>(base: readonly T[], mine: readonly T[], theirs: readonly T[]): T[] {
  const text = (list: readonly T[]) => new Map(list.map((r) => [r.id, JSON.stringify(r)]));
  const [before, ours, arrived] = [text(base), text(mine), text(theirs)];
  const own = new Map(mine.map((r) => [r.id, r]));
  const merged: T[] = [];
  for (const their of theirs) {
    const now = own.get(their.id);
    if (now) {
      if (ours.get(their.id) === before.get(their.id)) Object.assign(now, their);
      merged.push(now);
    } else if (!before.has(their.id) || arrived.get(their.id) !== before.get(their.id)) {
      merged.push(their);
    }
  }
  for (const r of mine) {
    if (!arrived.has(r.id) && ours.get(r.id) !== before.get(r.id)) merged.push(r);
  }
  return merged;
}
