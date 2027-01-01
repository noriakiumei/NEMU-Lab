// 設定の画面の「記憶・人格」：使う人が自分で言ったことの記憶を見て、直す・消す・バックアップする。
// 人格・感情・関係性・行動意図・診断は「詳細設定」に畳んである。中身はバックエンドの src-tauri/src/persona/。
// ブラウザで開いたとき（npm run dev）は、ダミーの記憶を使う（保存しない）。

import { invoke, isTauri } from "@tauri-apps/api/core";
import { onDelete } from "./ask-twice";
import { foldList } from "./fold";
import type { ActionIntent, IntentKind } from "./action-intent";

type Room = "nemu" | "nelka" | "group";
/** persona/mod.rs の NoteView と同じ */
type Note = { id: string; label: string; text: string; at: number; pinned: boolean; past: boolean; words: boolean; pinnable: boolean };
type Goal = { label: string; priority: number };
/** persona/mod.rs の StateView と同じ */
type State = {
  mood: string;
  emotions: [string, number][];
  pleasure: number;
  activation: number;
  relationship: [string, number][];
  skill: number;
  successes: number;
  failures: number;
  habit: string;
  selfImage: string;
  interest: number;
  goals: Goal[];
  dbBytes: number;
  backupBytes: number;
};
type View = { available: boolean; error: string | null; notes: Note[]; state: State | null; intent: ActionIntent | null };

const INTENTS: Record<IntentKind, string> = {
  Rest: "休む",
  Eat: "食べる",
  ResumeProject: "開発を再開する",
  Explore: "試してみる",
  Listen: "話を聞く",
  Think: "考える",
  Collaborate: "一緒にする",
  Encourage: "応援する",
};

const desktop = isTauri();
const now = Math.floor(Date.now() / 1000);
const mock: View = {
  available: true,
  error: null,
  notes: [
    { id: "1", label: "好み", text: "プリンが好き", at: now - 3600, pinned: false, past: false, words: true, pinnable: false },
    { id: "2", label: "覚えてと言われた", text: "猫の名前はミケ", at: now - 86400, pinned: true, past: false, words: true, pinnable: true },
    { id: "3", label: "ほめられた・感謝された", text: "ありがとう", at: now - 90000, pinned: false, past: false, words: false, pinnable: false },
  ],
  state: {
    mood: "平常",
    emotions: [["喜び", 0.2], ["怒り", 0], ["悲しみ", 0], ["不安", 0], ["驚き", 0], ["照れ", 0.1], ["達成感", 0], ["退屈", 0]],
    pleasure: 0.04,
    activation: 0,
    relationship: [["信頼", 0.52], ["親密さ", 0.31], ["尊敬", 0.5], ["安心感", 0.5], ["警戒心", 0.2], ["競争意識", 0.2], ["心理的距離", 0.5], ["冗談の通じやすさ", 0.5]],
    skill: 0.5,
    successes: 0,
    failures: 0,
    habit: "まだない",
    selfImage: "まだ分からない",
    interest: 0.5,
    goals: [],
    dbBytes: 120_000,
    backupBytes: 0,
  },
  intent: null,
};

async function act(command: string, args: Record<string, unknown> = {}) {
  if (desktop) return invoke<void>(command, args);
  const { id, text, pinned } = args as { id?: string; text?: string; pinned?: boolean };
  if (command === "persona_forget") mock.notes = mock.notes.filter((n) => n.id !== id);
  const note = mock.notes.find((n) => n.id === id);
  if (note && text !== undefined) note.text = text;
  if (note && pinned !== undefined) note.pinned = pinned;
}

function when(at: number) {
  const d = new Date(at * 1000);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

const percent = (x: number) => `${Math.round(x * 100)}%`;
const size = (bytes: number) => (bytes < 1_000_000 ? `${Math.ceil(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`);

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") {
  const made = document.createElement(tag);
  if (className) made.className = className;
  if (text) made.textContent = text;
  return made;
}

function button(text: string, label: string, kind: string, run: () => void, asks = false) {
  const made = element("button", `button ${kind} is-small`, text);
  made.type = "button";
  made.setAttribute("aria-label", label);
  if (asks) onDelete(made, run);
  else made.addEventListener("click", run);
  return made;
}

/** 名前と値の組を並べる */
export function facts(title: string, rows: [string, string][]) {
  const section = element("div", "persona-facts");
  section.append(element("h4", "memory-group", title));
  const list = element("dl");
  for (const [name, value] of rows) {
    const row = element("div");
    row.append(element("dt", "", name), element("dd", "", value));
    list.append(row);
  }
  section.append(list);
  return section;
}

export async function setupPersonaView(status: HTMLElement) {
  const list = document.querySelector<HTMLElement>("#persona-list")!;
  const events = document.querySelector<HTMLElement>("#persona-events")!;
  const details = document.querySelector<HTMLElement>("#persona-state")!;
  const error = document.querySelector<HTMLElement>("#persona-error")!;
  const backup = document.querySelector<HTMLButtonElement>("#persona-backup")!;
  const restore = document.querySelector<HTMLButtonElement>("#persona-restore")!;
  const rooms = [...document.querySelectorAll<HTMLInputElement>('input[name="persona-room"]')];
  const room = () => (rooms.find((r) => r.checked)?.value ?? "nemu") as Room;
  /** 直している途中の記憶。入力が消えないように、直しているあいだは一覧を作り直さない */
  let editing: string | null = null;
  let turn = 0;

  async function run(command: string, args: Record<string, unknown>, done: string) {
    try {
      await act(command, args);
      status.textContent = done;
    } catch (reason) {
      status.textContent = String(reason);
      return false;
    }
    return true;
  }

  function noteRow(note: Note) {
    const item = element("li");
    const text = element("span", "memory-text", note.past ? `${note.text}（前の好み）` : note.text);
    const date = element("small", "", when(note.at));
    date.title = note.label;
    item.append(text, date);
    if (note.pinnable) {
      const name = note.pinned ? "固定をやめる" : "固定";
      item.append(
        button(name, `「${note.text}」を${note.pinned ? "固定しない" : "固定する"}`, "is-text", async () => {
          await run("persona_pin", { room: room(), id: note.id, pinned: !note.pinned }, note.pinned ? "固定をやめました" : "固定しました");
          await render();
        }),
      );
    }
    if (note.words && !note.past) item.append(button("直す", `「${note.text}」を直す`, "is-text", () => edit(item, note)));
    item.append(
      button("忘れる", `「${note.text}」を忘れる`, "is-text", async () => {
        await run("persona_forget", { room: room(), id: note.id }, `「${note.text}」を忘れました`);
        await render();
      }, true),
    );
    return item;
  }

  function edit(item: HTMLElement, note: Note) {
    editing = note.id;
    const form = element("form", "persona-edit");
    const input = element("input", "input is-small");
    input.value = note.text;
    input.maxLength = 200;
    input.required = true;
    input.setAttribute("aria-label", "記憶の文");
    const save = element("button", "button is-tonal is-small", "保存");
    save.type = "submit";
    const stop = async () => {
      editing = null;
      await render();
    };
    form.append(input, save, button("やめる", "直すのをやめる", "is-text", () => void stop()));
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      save.disabled = true;
      if (await run("persona_edit", { room: room(), id: note.id, text: input.value }, "記憶を直しました")) await stop();
      else save.disabled = false;
    });
    item.replaceChildren(form);
    input.focus();
  }

  function fill(container: HTMLElement, notes: Note[], empty: string) {
    if (notes.length === 0) {
      container.replaceChildren(element("p", "memory-empty", empty));
      return;
    }
    const rows = element("ul", "memory-notes");
    rows.append(...notes.map(noteRow));
    container.replaceChildren(rows);
    foldList(rows, `${container.id}-${room()}`);
  }

  function stateRows({ state, intent }: View) {
    if (!state) return [];
    return [
      facts("人格", [
        ["自分のこと", state.selfImage],
        ["習慣", state.habit],
        ["調べものの自信", percent(state.skill)],
        ["うまくいった・失敗した", `${state.successes} 回・${state.failures} 回`],
        ["開発への関心", percent(state.interest)],
      ]),
      facts("感情", [["いまの気分", state.mood], ...state.emotions.map(([name, x]): [string, string] => [name, percent(x)])]),
      facts("関係性", state.relationship.map(([name, x]) => [name, percent(x)])),
      facts(
        "行動意図（体の動きにはまだつながっていません）",
        intent
          ? [["してみたいこと", intent.purpose], ["種類", INTENTS[intent.kind]], ["理由", intent.reason], ["強さ", percent(intent.intensity)]]
          : [["してみたいこと", "いまはありません"]],
      ),
      facts("診断", [
        ["快さ・活発さ", `${state.pleasure.toFixed(2)}・${state.activation.toFixed(2)}`],
        ["気にかけていること", state.goals.map((g) => g.label).join("、") || "いまはありません"],
        ["記憶の大きさ", size(state.dbBytes)],
        ["バックアップの大きさ", state.backupBytes > 0 ? size(state.backupBytes) : "まだありません"],
      ]),
    ];
  }

  async function render() {
    if (editing !== null) return;
    const mine = ++turn;
    let view: View;
    try {
      view = desktop ? await invoke<View>("persona_view", { room: room() }) : mock;
    } catch (reason) {
      view = { available: false, error: String(reason), notes: [], state: null, intent: null };
    }
    // 待っているあいだに部屋を替えた・直しはじめたら、古い結果は使わない
    if (mine !== turn || editing !== null) return;
    error.hidden = view.available;
    error.textContent = view.error ?? "";
    backup.disabled = !view.available;
    fill(list, view.notes.filter((n) => n.words), "まだありません。チャットで「〜が好き」「〜って覚えておいて」と言うと、ここに残ります");
    fill(events, view.notes.filter((n) => !n.words), "まだありません");
    details.replaceChildren(...stateRows(view));
  }

  for (const choice of rooms) {
    choice.addEventListener("change", () => {
      editing = null;
      void render();
    });
  }
  backup.addEventListener("click", async () => {
    backup.disabled = true;
    await run("persona_backup", {}, "記憶・人格をバックアップしました");
    await render();
  });
  restore.addEventListener("click", async () => {
    if (!window.confirm("記憶・人格を、最後のバックアップのときに戻しますか？そのあとに覚えたことはなくなります。")) return;
    restore.disabled = true;
    await run("persona_restore", {}, "バックアップに戻しました");
    restore.disabled = false;
    editing = null;
    await render();
  });

  const refresh = () => void render();
  document.querySelector("#open-settings")!.addEventListener("click", refresh);
  window.addEventListener("focus", refresh);
  await render();
}
