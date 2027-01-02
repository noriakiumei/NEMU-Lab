// 改善の切り替え。改善は 1 つずつスイッチを付けて入れ、はじめは全部オフ（いままでどおり）。
// 設定の「デバッグ」でオンにして、前と見比べる。一覧と見るところは improvements.json。
// 選んだものは localStorage に残し、NEMU. のウィンドウと設定の画面で同じものを使う（storage のイベントで合わせる）。
// 改善を足すとき：improvements.json に足し、変えるところを improved("<id>") で分ける。オフのときの動きは変えない。

import LIST from "./improvements.json";

export const IMPROVEMENTS_KEY = "nemu.improvements";

export type ImprovementId =
  | "confirm-safe" | "keep-reading" | "light-stream" | "copy" | "retry" | "drafts" | "recall" | "chat-search" | "task-result"
  | "ask-before-delete" | "settings-search" | "memory-search" | "routine-next" | "pair-copy"
  | "esc-stop" | "thinking-time" | "text-size" | "room-keys" | "queue" | "dollar-text"
  | "long-bubble" | "drop-reply" | "bubble-hold" | "house-zoom" | "window-place" | "start-place"
  | "voice-nod" | "maai-nod" | "nod-more" | "night-voice" | "night-toast" | "memory-fuzzy" | "memory-rethink" | "memory-assoc" | "memory-spill" | "routine-sync" | "safe-save" | "keep-history" | "rescue" | "sync-skip" | "face-address";
export type Improvement = { id: ImprovementId; area: string; label: string; now: string; look: string };

export const IMPROVEMENTS = LIST.items as Improvement[];
export const IMPROVEMENT_AREAS = LIST.areas;

/** 残してある文字から、オンの改善を読む。壊れていたり、知らない id だったりしたら、オフとして扱う */
export function readImprovements(text: string | null): Set<ImprovementId> {
  try {
    const ids: unknown = JSON.parse(text ?? "[]");
    return new Set(Array.isArray(ids) ? IMPROVEMENTS.map((x) => x.id).filter((id) => ids.includes(id)) : []);
  } catch {
    return new Set();
  }
}

/** 残してある、前にいたところ（舞台の幅に対する 0〜1）。読めなければ null */
export function readStartPlace(text: string | null): number | null {
  const place = Number(text);
  return text && place >= 0 && place <= 1 ? place : null;
}

const listeners = new Set<() => void>();
let on = readImprovements(globalThis.localStorage?.getItem(IMPROVEMENTS_KEY) ?? null);

/** その改善がオンか */
export function improved(id: ImprovementId): boolean {
  return on.has(id);
}

/** オンの改善の id */
export function improvementsOn(): ImprovementId[] {
  return [...on];
}

/** いまと、切り替わるたびに呼ぶ（どちらのウィンドウで切り替えても） */
export function watchImprovements(run: () => void) {
  listeners.add(run);
  run();
}

function use(next: Set<ImprovementId>) {
  on = next;
  for (const run of listeners) run();
}

export function setImprovements(ids: Iterable<ImprovementId>) {
  const next = new Set(ids);
  localStorage.setItem(IMPROVEMENTS_KEY, JSON.stringify([...next]));
  use(next);
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === IMPROVEMENTS_KEY || event.key === null) use(readImprovements(localStorage.getItem(IMPROVEMENTS_KEY)));
  });
}
