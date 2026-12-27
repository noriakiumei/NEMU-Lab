// デバッグ用の声の段階の札（#595）。聞いている → 文字にしている → 返事を考え中 → 声を作っている → 読み上げ中 と、
// それぞれにかかった秒数を、NEMU. の足もと（動きの名前の札の下）に出す。段階はバックエンドの voice.rs の `stage` が送る。
// オン・オフは localStorage に残し、設定の画面（デバッグ）が同じ値を書きかえる
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export const VOICE_LABEL_KEY = "nemu.voiceLabel";
type StageEvent = { stage: string; previous: string | null; seconds: number | null };

const element = document.querySelector<HTMLDivElement>("#voice-label")!;
let on = localStorage.getItem(VOICE_LABEL_KEY) === "on";
/** 終わった段階と秒数（新しく聞きはじめたら消す） */
let done: string[] = [];
let current = "";
let since = 0;

export function setupVoiceLabel() {
  window.addEventListener("storage", (event) => {
    if (event.key === VOICE_LABEL_KEY || event.key === null) on = localStorage.getItem(VOICE_LABEL_KEY) === "on";
  });
  if (isTauri()) void listen<StageEvent>("voice-stage", (event) => onStage(event.payload));
}

export function onStage({ stage, previous, seconds }: StageEvent) {
  if (stage === "聞いている") done = [];
  else if (previous && seconds !== null) done = [...done, `${previous} ${seconds.toFixed(1)} 秒`].slice(-5);
  current = stage;
  since = performance.now();
}

/** 毎フレーム呼ぶ。x は足もとの中心、top は札の上の位置 */
export function placeVoiceLabel(x: number, top: number) {
  const show = on && current !== "";
  if (element.hidden === show) element.hidden = !show;
  if (!show) return;
  const now = current === "終わり" ? "終わり" : `${current} ${((performance.now() - since) / 1000).toFixed(1)} 秒…`;
  const text = [...done, now].join(" → ");
  if (element.textContent !== text) element.textContent = text;
  element.style.left = `${x}px`;
  element.style.top = `${top}px`;
}

/** 札の下の端。出していなければ null */
export function voiceLabelBottom(): number | null {
  return element.hidden ? null : element.offsetTop + element.offsetHeight + 2;
}
