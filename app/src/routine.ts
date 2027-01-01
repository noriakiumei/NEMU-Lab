// 設定の画面の「ルーティン」（#162）：NEMU. のほうから話しかける時刻やきっかけを、足す・消す・オンオフする。
// 時刻を見て「！」を出すのはバックエンドの src-tauri/src/routine.rs。ここは一覧を見せて、変えたらすぐ保存する。
// ブラウザで開いたとき（npm run dev）は localStorage に残し、「試す」はダミーのひとことを返す。

import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { onDelete } from "./ask-twice";
import { improved, watchImprovements } from "./improvements";
import { mergeRoutines } from "./routine-merge";
import { routineNote } from "./routine-next";

/** routine.rs の When と同じ */
type When =
  | { kind: "daily"; time: string }
  | { kind: "quiet"; minutes: number }
  | { kind: "every"; minutes: number };
/** routine.rs の Routine と同じ */
type Routine = { id: string; on: boolean; when: When; ask: string };

const desktop = isTauri();
const MOCK_KEY = "nemu.routines.mock";
const mockDefaults: Routine[] = [
  { id: "morning", on: true, when: { kind: "daily", time: "09:00" }, ask: "おはようと言って、今日やりたいことを1つ聞く" },
  {
    id: "quiet",
    on: true,
    when: { kind: "quiet", minutes: 60 },
    ask: "前に話したことや、使う人の好きなことを思い出して、ちょっとした話題をふる",
  },
  {
    id: "before-event",
    on: false,
    when: { kind: "every", minutes: 10 },
    ask: "カレンダーを見て、これから30分以内に始まる予定があれば、何がいつ始まるかを知らせる",
  },
  {
    id: "new-mail",
    on: false,
    when: { kind: "every", minutes: 15 },
    ask: "Gmail を見て、新しく届いたメールのうち、使う人が早く知りたそうなものがあれば、だれから何のメールかを知らせる",
  },
];

let routines: Routine[] = [];
/** ルーティンごとの、最後の判断（`routine_said`。決定 101） */
let said: Record<string, string> = {};
let saveTimer = 0;

async function load(): Promise<Routine[]> {
  if (desktop) return invoke<Routine[]>("routine_list");
  try {
    const saved = JSON.parse(localStorage.getItem(MOCK_KEY) ?? "null");
    return Array.isArray(saved) ? saved : mockDefaults;
  } catch {
    return mockDefaults;
  }
}

/** 前にバックエンドとそろえた一覧と、そのあとに、ほかの PC で変えた一覧が届いたか（改善の切り替えの routine-sync） */
let filed: Routine[] = [];
let arrived = false;

/** 届いた一覧を、こちらで直した分を残して混ぜる */
async function takeArrived() {
  if (!arrived) return;
  arrived = false;
  const theirs = await load();
  routines = mergeRoutines(filed, routines, theirs);
  filed = structuredClone(theirs);
}

async function save() {
  await takeArrived();
  if (desktop) await invoke("routine_save", { routines });
  else localStorage.setItem(MOCK_KEY, JSON.stringify(routines));
  filed = structuredClone(routines);
}

/**
 * ルーティンの欄（使う人向け）と、ルーティンを試す欄（デバッグ用。#261）を作る。
 * `status` は設定の画面の知らせ、`debugStatus` はデバッグ用の画面の知らせ
 */
export async function setupRoutines(status: HTMLElement, brain: () => string | null, debugStatus: HTMLElement) {
  const tries = document.querySelector<HTMLUListElement>("#routine-tries")!;
  const list = document.querySelector<HTMLUListElement>("#routines")!;

  /** 文字を打っているあいだは、少し待ってからまとめて保存する */
  function saveSoon(wait = 500) {
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = 0;
      save().catch((error) => (status.textContent = String(error)));
    }, wait);
  }

  function row(routine: Routine): HTMLLIElement {
    const item = document.createElement("li");
    item.className = "routine";

    // 1段目：オンオフ・いつ
    const top = document.createElement("div");
    top.className = "routine-row";
    const on = document.createElement("input");
    on.type = "checkbox";
    on.role = "switch";
    on.className = "switch routine-on";
    on.checked = routine.on;
    on.setAttribute("aria-label", "このルーティンを使う");
    on.addEventListener("change", () => {
      routine.on = on.checked;
      saveSoon(0);
    });

    const when = document.createElement("span");
    when.className = "routine-row routine-when grow";
    const kind = document.createElement("select");
    kind.className = "select is-small";
    kind.setAttribute("aria-label", "いつ話しかけるか");
    kind.append(
      new Option("毎日", "daily"),
      new Option("話していないとき", "quiet"),
      new Option("ときどき見回る", "every"),
    );
    kind.value = routine.when.kind;
    const detail = document.createElement("span");
    detail.className = "routine-row";
    function showDetail() {
      detail.replaceChildren();
      if (routine.when.kind === "daily") {
        const time = document.createElement("input");
        time.type = "time";
        time.className = "input is-small";
        time.value = routine.when.time;
        time.setAttribute("aria-label", "時刻");
        time.addEventListener("change", () => {
          if (routine.when.kind === "daily" && time.value) {
            routine.when.time = time.value;
            saveSoon(0);
          }
        });
        detail.append(time, "に");
      } else {
        const minutes = document.createElement("input");
        minutes.type = "number";
        minutes.className = "input is-small";
        minutes.min = "1";
        minutes.max = "1440";
        minutes.value = String(routine.when.minutes);
        minutes.setAttribute("aria-label", "何分");
        minutes.addEventListener("change", () => {
          const value = Math.max(1, Math.min(1440, Math.round(Number(minutes.value) || 60)));
          minutes.value = String(value);
          if (routine.when.kind !== "daily") {
            routine.when.minutes = value;
            saveSoon(0);
          }
        });
        // 見回り（#183）は、使う人がつないだコネクタで調べて、知らせることがあるときだけ「！」を出す
        detail.append(minutes, routine.when.kind === "quiet" ? "分話していないとき" : "分ごとに見て、あれば");
      }
    }
    kind.addEventListener("change", () => {
      routine.when =
        kind.value === "daily"
          ? { kind: "daily", time: "09:00" }
          : kind.value === "every"
            ? { kind: "every", minutes: 10 }
            : { kind: "quiet", minutes: 60 };
      showDetail();
      saveSoon(0);
    });
    showDetail();
    when.append(kind, detail);
    top.append(on, when);

    // 2段目：何をしてほしいか
    const ask = document.createElement("textarea");
    ask.className = "input routine-ask";
    ask.rows = 2;
    ask.value = routine.ask;
    ask.placeholder = "NEMU. にしてほしいこと（例：おはようと言って、今日やりたいことを聞く）";
    ask.setAttribute("aria-label", "NEMU. にしてほしいこと");
    ask.addEventListener("input", () => {
      routine.ask = ask.value;
      tries.replaceChildren(...routines.map(tryRow));
      saveSoon();
    });

    // 3段目：消す（試すのはデバッグ用の画面。tryRow）
    const buttons = document.createElement("div");
    buttons.className = "routine-buttons";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "button is-danger is-small";
    remove.textContent = "消す";
    onDelete(remove, () => {
      routines = routines.filter((r) => r !== routine);
      render();
      saveSoon(0);
    });
    const note = document.createElement("small");
    note.className = "routine-next";
    const showNote = () => (note.textContent = [improved("routine-next") ? routineNote(routine) : "", said[routine.id] ?? ""].filter(Boolean).join("・"));
    showNote();
    // 直した値が入ったあとに書き直す
    for (const kind of ["input", "change"]) item.addEventListener(kind, showNote);
    notes.push(showNote);
    buttons.append(note, remove);

    item.append(top, ask, buttons);
    return item;
  }

  /** デバッグ用の画面の「いま試す」。時刻を待たずに、そのルーティンで NEMU. に話題を考えさせる */
  function tryRow(routine: Routine) {
    const item = document.createElement("li");
    item.className = "routine-row";
    const tryButton = document.createElement("button");
    tryButton.type = "button";
    tryButton.className = "button is-tonal is-small";
    tryButton.textContent = "いま試す";
    tryButton.addEventListener("click", async () => {
      tryButton.disabled = true;
      debugStatus.textContent = "NEMU. が話題を考えています…";
      try {
        if (desktop) {
          const line = await invoke<string | null>("routine_try", { brain: brain(), routine });
          debugStatus.textContent =
            line === null
              ? "いまは知らせることがありませんでした（あるときだけ「！」が出ます）"
              : "NEMU. の頭に「！」が出ました。NEMU. をクリックしてみてください";
        } else {
          debugStatus.textContent = "（ブラウザのダミー）デスクトップ版では、ここで NEMU. の頭に「！」が出ます";
        }
      } catch (error) {
        debugStatus.textContent = String(error);
      } finally {
        tryButton.disabled = false;
      }
    });
    const ask = document.createElement("span");
    ask.className = "grow";
    ask.textContent = routine.ask || "（してほしいことが空）";
    item.append(tryButton, ask);
    return item;
  }

  /** 次に動くときの表示を、時刻が進んだとき・切り替えたときに書き直す */
  let notes: (() => void)[] = [];
  const showNotes = () => notes.forEach((show) => show());
  watchImprovements(showNotes);
  window.setInterval(showNotes, 60_000);
  // ルーティンの判断は、時間が来るたびに変わる
  if (desktop)
    window.setInterval(async () => {
      said = await invoke<Record<string, string>>("routine_said");
      showNotes();
    }, 15_000);

  function render() {
    notes = [];
    list.replaceChildren(...routines.map(row));
    tries.replaceChildren(...routines.map(tryRow));
  }

  document.querySelector("#add-routine")!.addEventListener("click", () => {
    routines.push({ id: `r${Date.now()}`, on: true, when: { kind: "daily", time: "12:00" }, ask: "" });
    render();
    list.querySelector<HTMLTextAreaElement>(".routine:last-child .routine-ask")?.focus();
    saveSoon(0);
  });

  routines = await load().catch((error) => {
    status.textContent = String(error);
    return [];
  });
  filed = structuredClone(routines);
  render();
  if (!desktop) return;
  // 同期で、ほかの PC で変えた一覧が届いた。打っている途中と保存を待つあいだは、画面を描き直さない（混ぜるのは、保存の前にもする）
  let waiting = 0;
  function showArrived() {
    window.clearTimeout(waiting);
    const typing = document.hasFocus() && document.activeElement?.matches("#routines :is(textarea, input:not([type=checkbox]), select)");
    if (typing || saveTimer) waiting = window.setTimeout(showArrived, 500);
    else void takeArrived().then(render, (error) => (status.textContent = String(error)));
  }
  await listen("routines", () => {
    if (!improved("routine-sync")) return;
    arrived = true;
    showArrived();
  });
}
