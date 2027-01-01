// AI に任せた作業の一覧（外部監査の 差1・⑫）。チャットの画面の上に、終わっていない作業と、止める・続ける・AI に戻す・自分でやるのボタンと、「確認待ち」の質問に答える欄を出す。
// 作業はバックエンドの src-tauri/src/tasks.rs が NEMU. 専用フォルダの tasks.json に残すので、NEMU. を終了しても消えない。

import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { improved, watchImprovements } from "./improvements";

/** tasks.rs の TaskState と同じ */
type TaskState = "working" | "done" | "trouble" | "unconfirmed" | "needsAnswer" | "stopped" | "takenOver" | "interrupted";
/** tasks.rs の Task と同じ */
type Task = { id: number; ask: string; brain: string; state: TaskState; lastStep: string; result: string; session?: { brief: string; updates: string[] } };

const LABEL: Record<TaskState, string> = {
  working: "作業中",
  done: "できた",
  trouble: "うまくいかなかった",
  unconfirmed: "できたか分からない",
  needsAnswer: "確認待ち",
  stopped: "止めた",
  takenOver: "引き取った",
  interrupted: "途中で終わった",
};

/** 自動で閉じる状態と、それまでの時間。改善の切り替えの task-result がオンなら、結果を読めるだけ長く出す */
function closesIn(state: TaskState): number | null {
  if (!AUTO_CLOSE.includes(state)) return null;
  if (!improved("task-result")) return SHOW_MS;
  return state === "done" ? SHOW_RESULT_MS : SHOW_TROUBLE_MS;
}

const desktop = isTauri();
const box = document.querySelector<HTMLElement>("#tasks")!;

function button(text: string, onClick: () => Promise<unknown>, primary = false): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = primary ? "button is-attention is-small" : "button is-text is-small";
  b.textContent = text;
  b.addEventListener("click", () => {
    b.disabled = true;
    onClick()
      .catch((error) => alertLine(String(error)))
      .finally(() => void showTasks());
  });
  return b;
}

/** うまくいかなかったことを、一覧の下に 1 行出す */
function alertLine(text: string) {
  const p = document.createElement("p");
  p.className = "task-error";
  p.textContent = text;
  box.append(p);
}

/** 書きかけの答え（作業の番号ごと）。一覧は作業が進むたびに作り直すので、ここに残す */
const drafts = new Map<number, string>();
/** 答えの欄で変換しているあいだは、一覧を作り直さない（変換が途切れる） */
let composing = false;
/** 変換しているあいだに、作り直しを見送った */
let skipped = false;

/** 「確認待ち」の質問に答える欄。答えを渡さずにやり直すと、また同じことを聞いて止まる（決定 085） */
function answerForm(task: Task): HTMLElement {
  const form = document.createElement("form");
  form.className = "task-answer";
  const input = document.createElement("input");
  input.className = "input is-small";
  input.name = `answer-${task.id}`;
  input.autocomplete = "off";
  input.placeholder = "質問に答える";
  input.setAttribute("aria-label", `作業 #${task.id} の質問への答え`);
  input.value = drafts.get(task.id) ?? "";
  const send = document.createElement("button");
  send.type = "submit";
  send.className = "button is-attention is-small";
  send.textContent = "答えて続ける";
  send.disabled = !input.value.trim();
  input.addEventListener("input", () => {
    drafts.set(task.id, input.value);
    send.disabled = !input.value.trim();
  });
  input.addEventListener("compositionstart", () => (composing = true));
  input.addEventListener("compositionend", () => {
    composing = false;
    // すぐ作り直すと、変換中に押したボタンが、指を離す前に入れかわる
    if (skipped) setTimeout(() => void showTasks(), 300);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || send.disabled) return;
    send.disabled = true;
    invoke("task_answer", { id: task.id, text })
      .then(() => drafts.delete(task.id))
      .then(showTasks, (error) => showTasks().then(() => alertLine(String(error))));
  });
  form.append(input, send);
  return form;
}

function row(task: Task): HTMLElement {
  const li = document.createElement("li");
  li.className = `task task-${task.state}`;
  const head = document.createElement("div");
  head.className = "task-head";
  const state = document.createElement("span");
  state.className = "task-state";
  state.textContent = LABEL[task.state];
  const ask = document.createElement("span");
  ask.className = "task-ask";
  ask.textContent = `#${task.id} ${task.ask}`;
  ask.title = task.result || task.lastStep;
  head.append(state, ask);
  const buttons = document.createElement("div");
  buttons.className = "task-buttons";
  const again = (label: string) => button(label, () => invoke("task_again", { id: task.id }), true);
  const close = () => button("閉じる", () => invoke("task_close", { id: task.id }));
  switch (task.state) {
    case "working":
      buttons.append(button("止める", () => invoke("task_stop", { id: task.id })));
      break;
    case "interrupted":
      buttons.append(again("続ける"), button("自分でやる", () => invoke("task_mine", { id: task.id })));
      break;
    case "done":
      buttons.append(close());
      break;
    case "needsAnswer":
      buttons.append(close());
      break;
    default:
      buttons.append(again("AI に戻す"), close());
  }
  li.append(head, buttons);
  if (task.state === "needsAnswer") buttons.before(answerForm(task));
  if ((improved("task-result") || task.state === "needsAnswer") && task.state !== "working" && task.result) {
    const result = document.createElement("p");
    result.className = "task-result";
    result.textContent = task.result;
    head.after(result);
  }
  if (task.session && task.state === "working" && task.lastStep) {
    const progress = document.createElement("div");
    progress.textContent = task.lastStep;
    li.append(progress);
  }
  return li;
}

/** 「できた」「うまくいかなかった」「できたか分からない」の知らせを見せておく時間。確かめられるだけ見せて自動で閉じる（#406・#579）。
 * うまくいかなかった作業は、チャットで頼み直せばよいので残さない。「止めた」「確認待ち」などは人が続きを選ぶので残す */
const SHOW_MS = 2000;
const SHOW_RESULT_MS = 10000;
/** 一覧は 5 件までなので、残しつづけると、続きを選ぶ作業が押し出される */
const SHOW_TROUBLE_MS = 60000;
/** 自動で閉じる状態 */
const AUTO_CLOSE: TaskState[] = ["done", "trouble", "unconfirmed"];
/** 自動で閉じる予定の作業の番号（同じ作業に何度も予定を入れない） */
const closing = new Set<number>();

function closeLater(id: number, wait: number) {
  if (closing.has(id)) return;
  closing.add(id);
  setTimeout(() => {
    // 先に「閉じる」が押されていても、閉じるだけなので同じことをもう一度してよい
    invoke("task_close", { id })
      .catch(() => {})
      .finally(() => {
        closing.delete(id);
        void showTasks();
      });
  }, wait);
}

/** 作業の一覧を出し直す（閉じていないものだけ。なければ隠す） */
export async function showTasks() {
  const tasks = desktop ? await invoke<Task[]>("tasks_list").catch(() => []) : [];
  skipped = composing;
  if (composing) return;
  const active = document.activeElement;
  const typing = active instanceof HTMLInputElement && box.contains(active) ? active : null;
  const caret = typing?.selectionStart ?? null;
  box.replaceChildren(...tasks.map(row));
  box.hidden = tasks.length === 0;
  if (typing) {
    const next = box.querySelector<HTMLInputElement>(`input[name="${typing.name}"]`);
    next?.focus();
    next?.setSelectionRange(caret, caret);
  }
  for (const task of tasks) {
    const wait = closesIn(task.state);
    if (wait !== null) closeLater(task.id, wait);
  }
}

export async function setupTasks() {
  if (!desktop) return;
  await listen("tasks-changed", () => void showTasks());
  watchImprovements(() => void showTasks());
}
