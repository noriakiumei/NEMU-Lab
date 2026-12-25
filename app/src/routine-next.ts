// ルーティンが次に動くとき（改善の切り替え routine-next）

type Shape = { on: boolean; when: { kind: string; time?: string }; ask: string };

/** 一覧に出す 1 行。言うことがなければ空 */
export function routineNote({ on, when, ask }: Shape, now = new Date()): string {
  if (!on) return "オフなので、動きません";
  if (!ask.trim()) return "してほしいことが、まだ空です";
  const [hour, minute] = (when.kind === "daily" ? (when.time ?? "") : "").split(":").map(Number);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return "";
  const later = hour * 60 + minute > now.getHours() * 60 + now.getMinutes();
  return `次は${later ? "今日" : "明日"}の ${hour}:${String(minute).padStart(2, "0")} です`;
}
