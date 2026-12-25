// 消すボタンを、もう一度押して確かめる形にする（改善の切り替えの ask-before-delete。オフなら、1 回ですぐ実行する）。

import { improved } from "./improvements";

/** 押し直しを待つ時間（ミリ秒） */
export const ASK_MS = 4000;
/** 続けて押したのを、確かめたことにしない時間（ダブルクリック） */
export const DOUBLE_MS = 400;

/** button を押したとき run を呼ぶ */
export function onDelete(button: HTMLButtonElement, run: () => void) {
  /** 1 回目に押した時刻と、元に戻す手順 */
  let asked: { at: number; back: () => void } | null = null;
  button.addEventListener("click", () => {
    if (!improved("ask-before-delete")) {
      run();
      return;
    }
    if (asked) {
      if (performance.now() - asked.at < DOUBLE_MS) return;
      asked.back();
      run();
      return;
    }
    const inside = [...button.childNodes];
    const label = button.getAttribute("aria-label");
    const timer = window.setTimeout(() => asked?.back(), ASK_MS);
    asked = {
      at: performance.now(),
      back: () => {
        window.clearTimeout(timer);
        asked = null;
        button.replaceChildren(...inside);
        if (label !== null) button.setAttribute("aria-label", label);
      },
    };
    button.textContent = "本当に？";
    if (label !== null) button.setAttribute("aria-label", `本当に？ ${label}`);
  });
}
