// チャットのキー操作（改善の切り替え text-size・room-keys）。オフのあいだは、どのキーも横取りしない
import { improved, watchImprovements } from "./improvements";

const TEXT_SIZE_KEY = "nemu.chat.text-size";
export const TEXT_SIZE = { min: 80, max: 200, step: 10, usual: 100 };

/** 残してある文字の大きさ（%）。読めない値は、ふだんの大きさ */
export function readTextSize(text: string | null): number {
  const size = Number(text);
  return text && Number.isFinite(size) ? Math.min(TEXT_SIZE.max, Math.max(TEXT_SIZE.min, Math.round(size / TEXT_SIZE.step) * TEXT_SIZE.step)) : TEXT_SIZE.usual;
}

/** そのキーで文字の大きさがいくつになるか。関係のないキーなら null。日本語キーボードの「+」は Shift+; なので ; も受ける */
export function nextTextSize(key: string, now: number): number | null {
  if (key === "0") return TEXT_SIZE.usual;
  if (key === "+" || key === "=" || key === ";") return Math.min(TEXT_SIZE.max, now + TEXT_SIZE.step);
  if (key === "-" || key === "_") return Math.max(TEXT_SIZE.min, now - TEXT_SIZE.step);
  return null;
}

/** list は発言の一覧（見えているあいだだけ効く）。openRoom は、左から index 番目の相手を開く */
export function setupChatKeys(list: HTMLElement, openRoom: (index: number) => void) {
  let size = readTextSize(localStorage.getItem(TEXT_SIZE_KEY));
  const show = () => {
    // zoom は、文字・写真・数式をまとめて大きくし、幅に合わせて折り返し直す
    list.style.setProperty("zoom", improved("text-size") && size !== TEXT_SIZE.usual ? String(size / 100) : "");
  };
  watchImprovements(show);
  document.addEventListener("keydown", (event) => {
    if (!event.ctrlKey || event.altKey || event.metaKey || event.isComposing || event.defaultPrevented || !list.offsetParent) return;
    const next = improved("text-size") ? nextTextSize(event.key, size) : null;
    if (next !== null) {
      event.preventDefault();
      // いちばん下を見ていたら、大きさを変えたあとも、いちばん下を見せる
      const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 8;
      size = next;
      localStorage.setItem(TEXT_SIZE_KEY, String(size));
      show();
      if (atEnd) list.scrollTop = list.scrollHeight;
      return;
    }
    if (improved("room-keys") && !event.shiftKey && ["1", "2", "3"].includes(event.key)) {
      event.preventDefault();
      openRoom(Number(event.key) - 1);
    }
  });
}
