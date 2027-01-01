// NEMU. の行動意図（src-tauri/experience/src/behavior.rs の ActionIntent）の受け取り口。
// いまは出しているだけで、体の動きにはつないでいない。行動記録ファイルやアニメーションが使うときは、ここから受け取る。
// 行動意図は「してみたいこと」で、したことではない。したこととして記録や記憶に残さない。

import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type IntentKind = "Rest" | "Eat" | "ResumeProject" | "Explore" | "Listen" | "Think" | "Collaborate" | "Encourage";

export type ActionIntent = {
  version: 1;
  room: "nemu" | "nelka" | "group" | "world";
  /** 記憶を消した・戻したときに変わる番号。前の番号の行動意図は使わない */
  epoch: number;
  revision: number;
  trigger: "conversation" | "autonomous";
  kind: IntentKind;
  purpose: string;
  target: string;
  /** 0〜1 */
  intensity: number;
  priority: number;
  emotion: string;
  /** 記憶・人格の時計（ms）。期限が切れたかは currentIntent が確かめる */
  issued_ms: number;
  expires_ms: number;
  reason: string;
  /** もとになった記憶の id */
  evidence: string[];
};

/** いまの行動意図。期限が切れたもの・記憶を消す前のものは返さない */
export async function currentIntent(): Promise<ActionIntent | null> {
  return isTauri() ? invoke<ActionIntent | null>("persona_intent") : null;
}

/** 新しい行動意図が出るたびに呼ぶ */
export async function onIntent(handle: (intent: ActionIntent) => void): Promise<UnlistenFn> {
  return isTauri() ? listen<ActionIntent>("persona-intent", (event) => handle(event.payload)) : () => {};
}
