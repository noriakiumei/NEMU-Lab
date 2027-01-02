// 顔の向きの試し（決定 111）：向きでは流すことになるのに返事に回ったとき、「ネム宛て／違う」を 1 回押して答えてもらう。
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** 答えを待つ長さ（ミリ秒）。過ぎたら、答えなしのまま消す */
const WAIT = 20_000;

export function setupFaceAsk(element: HTMLDivElement): HTMLDivElement {
  let id: number | null = null;
  let hiding: ReturnType<typeof setTimeout> | undefined;
  const close = () => {
    clearTimeout(hiding);
    element.hidden = true;
    id = null;
  };
  element.addEventListener("click", (event) => {
    const button = (event.target as Element).closest("button");
    if (!button || id === null) return;
    void invoke("face_address_answer", { id, nemu: button.dataset.nemu === "true" });
    close();
  });
  if (isTauri())
    void listen<number>("hear-face-ask", (event) => {
      close();
      id = event.payload;
      element.hidden = false;
      hiding = setTimeout(close, WAIT);
    });
  return element;
}
