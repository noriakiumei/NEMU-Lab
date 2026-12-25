// 設定の画面の「NEMU. の記憶」（#165・#284）：NEMU. が覚えていることを、長期記憶と日記に分けて見て、1 つずつ忘れさせる。
// 記憶はバックエンドの src-tauri/src/memory/（ドキュメント\NEMU の MEMORY.md と memory/YYYY-MM-DD.md。OpenClaw と同じ形）。
// チャットで「〜は忘れて」と言っても消える。「寝ているあいだに整理する（Dreaming）」のオンオフもここ。
// ブラウザで開いたとき（npm run dev）は、ダミーの記憶を localStorage に置く。

import { invoke, isTauri } from "@tauri-apps/api/core";
import { onDelete } from "./ask-twice";
import { foldList } from "./fold";
import { improved, watchImprovements } from "./improvements";
import { matches } from "./search-text";

/** memory/files.rs の Note と同じ */
type Note = { layer: "long" | "daily"; text: string; at: number; path: string; line: string };
/** memory/mod.rs の DreamingView と同じ */
type Dreaming = { enabled: boolean; lastAt: string | null; lastPromoted: number; folder: string };

const desktop = isTauri();
const MOCK_KEY = "nemu.memory.mock.v2";
const DREAM_KEY = "nemu.memory.mock.dreaming";
const now = Math.floor(Date.now() / 1000);
const mockNotes: Note[] = [
  { layer: "long", text: "名前はこうのすけ", at: now - 86400 * 2, path: "MEMORY.md", line: "- 名前はこうのすけ" },
  { layer: "long", text: "プリンが好き", at: now - 86400, path: "MEMORY.md", line: "- プリンが好き" },
  { layer: "daily", text: "ハッカソンの発表の準備をしている", at: now - 3600, path: "memory/2026-12-08.md", line: "- 22:00 ハッカソンの発表の準備をしている" },
];

async function load(): Promise<Note[]> {
  if (desktop) return invoke<Note[]>("memory_list");
  try {
    const saved = JSON.parse(localStorage.getItem(MOCK_KEY) ?? "null");
    return Array.isArray(saved) ? saved : mockNotes;
  } catch {
    return mockNotes;
  }
}

async function forget(note: Note, all: Note[]) {
  if (desktop) await invoke("memory_forget", { note });
  else localStorage.setItem(MOCK_KEY, JSON.stringify(all.filter((n) => n !== note)));
}

async function loadDreaming(): Promise<Dreaming> {
  if (desktop) return invoke<Dreaming>("memory_dreaming");
  return { enabled: localStorage.getItem(DREAM_KEY) !== "off", lastAt: null, lastPromoted: 0, folder: "ドキュメント\\NEMU" };
}

async function setDreaming(enabled: boolean) {
  if (desktop) await invoke("set_memory_dreaming", { enabled });
  else localStorage.setItem(DREAM_KEY, enabled ? "on" : "off");
}

function when(at: number) {
  const d = new Date(at * 1000);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export async function setupMemoryView(status: HTMLElement) {
  const container = document.querySelector<HTMLElement>("#memory-list")!;
  const dreaming = document.querySelector<HTMLInputElement>("#dreaming")!;
  const dreamingStatus = document.querySelector<HTMLElement>("#dreaming-status")!;
  const search = document.querySelector<HTMLInputElement>("#memory-search")!;
  const dreamingText = dreamingStatus.textContent ?? "";

  async function renderDreaming() {
    try {
      const state = await loadDreaming();
      dreaming.checked = state.enabled;
      const last = state.lastAt
        ? `前回は ${state.lastAt.slice(5, 16).replace("-", "/").replace("T", " ")} に ${state.lastPromoted} 件を移しました。`
        : "";
      dreamingStatus.textContent = `${dreamingText}${last}`;
    } catch (error) {
      status.textContent = String(error);
    }
  }

  dreaming.addEventListener("change", async () => {
    try {
      await setDreaming(dreaming.checked);
      status.textContent = dreaming.checked ? "寝ているあいだに整理します" : "寝ているあいだの整理をやめました";
    } catch (error) {
      status.textContent = String(error);
      dreaming.checked = !dreaming.checked;
    }
  });

  /** いま見せている記憶（探す言葉を打つたびに読み直さない） */
  let shown: Note[] = [];

  async function render() {
    const notes = await load().catch((error) => {
      status.textContent = String(error);
      return [] as Note[];
    });
    show(notes);
  }

  function show(notes: Note[]) {
    shown = notes;
    const query = improved("memory-search") ? search.value.trim() : "";
    container.replaceChildren();
    for (const [layer, title] of [
      ["long", "長期記憶（MEMORY.md）"],
      ["daily", "日記（短期記憶）"],
    ] as const) {
      const group = notes.filter((n) => n.layer === layer && matches(n.text, query)).sort((a, b) => b.at - a.at);
      const heading = document.createElement("h3");
      heading.className = "memory-group";
      heading.textContent = `${title}（${group.length}）`;
      container.append(heading);
      if (group.length === 0) {
        const empty = document.createElement("p");
        empty.className = "memory-empty";
        empty.textContent = query ? "見つかりません" : "まだ覚えていません";
        container.append(empty);
        continue;
      }
      const list = document.createElement("ul");
      list.className = "memory-notes";
      for (const note of group) {
        const item = document.createElement("li");
        const text = document.createElement("span");
        text.className = "memory-text";
        text.textContent = note.text;
        const date = document.createElement("small");
        date.textContent = when(note.at);
        date.title = note.path;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "button is-text is-small";
        button.textContent = "忘れる";
        button.setAttribute("aria-label", `「${note.text}」を忘れる`);
        onDelete(button, async () => {
          try {
            await forget(note, notes);
            status.textContent = `「${note.text}」を忘れました`;
          } catch (error) {
            status.textContent = String(error);
          }
          await render();
        });
        item.append(text, date, button);
        list.append(item);
      }
      container.append(list);
      // 探しているあいだは、合うものを全部見せる
      if (!query) foldList(list, `memory-${layer}`);
    }
  }

  search.addEventListener("input", () => show(shown));
  watchImprovements(() => {
    search.hidden = !improved("memory-search");
    if (shown.length > 0) show(shown);
  });

  // チャットで覚えたり忘れたりしたあとに設定を開いたときも、新しい一覧にする
  const refresh = () => void Promise.all([render(), renderDreaming()]);
  document.querySelector("#open-settings")!.addEventListener("click", refresh);
  window.addEventListener("focus", refresh);
  await Promise.all([render(), renderDreaming()]);
}
