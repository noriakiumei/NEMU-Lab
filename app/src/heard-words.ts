// 声で話しかけている途中の、聞こえたことば（決定 078）。NEMU. の足もとと、チャットの入力欄の上に出す。
// バックエンドの hear.rs が、話しているあいだは 1 秒ほどごとに、話し終わったら 1 回、ここまでのことばを送る
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type HeardWords = { text: string; done: boolean };

/** 長いときは、新しいほうを残す */
export const LONGEST = 60;
export const tail = (text: string) => {
  const letters = [...text];
  return letters.length > LONGEST ? `…${letters.slice(-LONGEST).join("")}` : text;
};

/** element に、聞こえたことばを出しつづける。話し終わったら、linger ミリ秒だけ残して消す */
export async function watchHeardWords(element: HTMLElement, linger: number) {
  let hiding: ReturnType<typeof setTimeout> | undefined;
  const show = ({ text, done }: HeardWords) => {
    clearTimeout(hiding);
    const over = !text || (done && linger === 0);
    element.hidden = over;
    if (over) return;
    element.textContent = done ? text : `${tail(text)}…`;
    if (done) hiding = setTimeout(() => (element.hidden = true), linger);
  };
  if (isTauri()) await listen<HeardWords>("heard-words", (event) => show(event.payload));
  return show;
}

/** 毎フレーム呼ぶ。x は足もとの中心、top は上の端。画面の下にはみ出すときは、入るところまで上げる */
export function placeHeardWords(element: HTMLElement, x: number, top: number) {
  if (element.hidden) return;
  element.style.left = `${x}px`;
  element.style.top = `${Math.max(0, Math.min(top, window.innerHeight - element.offsetHeight - 4))}px`;
}
