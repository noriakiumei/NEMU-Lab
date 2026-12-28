import type { Actor } from "./actor";
import type { BodyCommand } from "./messages";
import type { StrollDirector } from "./stroll";
import type { WillRunner } from "./will";

interface CommandActivities {
  stopScript(): void;
  nemu: Actor;
  stroll: StrollDirector;
  will: Pick<WillRunner, "stop">;
}

/** 新しい指示に譲る動きだけを、指示の実行前に止める。 */
export function interruptForCommand(command: BodyCommand, { stopScript, nemu, stroll, will }: CommandActivities) {
  const { type } = command;
  // 影と動きの名前の表示を変えても、進行中の動きは続ける。
  // 会話の中で決めた踊り（choose・settle）も、始めるときに自分でゆずる。
  // 「やめて」「静かに」（hush）は、止めるものを main.ts で選ぶ。
  // 話しかけられた知らせも、ここでは何も止めない（ヘッドホンを着けているときだけ、体が自分で外す）。
  if (type === "setShadow" || type === "motionLabel" || type === "spokenTo" || type === "spokenOver" || type === "feel" || type === "choose" || type === "settle" || type === "hush") return;

  stopScript();
  will.stop();
  // idle・react は待機の動きを使う。作業表示の更新でも待機の動きを止めない。
  if (type !== "idle" && type !== "react" && type !== "task") nemu.wake();
  if (type !== "strollNow") stroll.cancel("指示が来た");
}
