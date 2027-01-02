// 設定の画面の「ネムの推測」：ネムが決めつけたことと、指摘されて外れたもの・自信を下げたものを見る。
// 記録はバックエンドの src-tauri/src/talk/guess.rs（この PC の中だけ）。設定の「デバッグ」でオンにしたときか、記録があるときだけ出す。

import { invoke, isTauri } from "@tauri-apps/api/core";
import { onDelete } from "./ask-twice";
import { watchImprovements } from "./improvements";

type Guess = { id: number; what: string; basis: string; kind: string; who: string; confidence: number; state: "open" | "right" | "wrong" | "recheck"; scene: string; lowered: boolean; at: string };
type Guesses = { on: boolean; counts: { pointed: number; lowered: number; restored: number; rechecked: number; proved: number }; items: Guess[] };

const STATES = { open: "未確認", right: "合っていた", wrong: "外れた", recheck: "確かめ直し" };

export function setupGuessView(status: HTMLElement) {
  if (!isTauri()) return;
  const card = document.querySelector<HTMLElement>("#guess-card")!;
  const list = document.querySelector<HTMLElement>("#guess-list")!;
  const counts = document.querySelector<HTMLElement>("#guess-counts")!;

  const button = (text: string, label: string) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "button is-text";
    b.textContent = text;
    b.setAttribute("aria-label", label);
    return b;
  };

  async function run(command: string, id: number) {
    try {
      await invoke(command, { id });
      await render();
    } catch (error) {
      status.textContent = String(error);
    }
  }

  async function render() {
    try {
      const data = await invoke<Guesses>("guess_list");
      card.hidden = !data.on && data.items.length === 0;
      counts.textContent = `指摘 ${data.counts.pointed} 回・下げた ${data.counts.lowered} 件・戻した ${data.counts.restored} 件・確かめ直し ${data.counts.rechecked} 件・後で合っていた ${data.counts.proved} 件`;
      list.replaceChildren(
        ...data.items.map((g) => {
          const row = document.createElement("div");
          row.className = "row";
          const text = document.createElement("span");
          text.className = "row-text";
          const title = document.createElement("span");
          title.className = "row-title";
          title.textContent = g.what;
          const note = document.createElement("span");
          note.className = "row-note";
          note.textContent = `${STATES[g.state]}・自信 ${g.confidence}%${g.lowered ? "（指摘で下げた）" : ""}・${g.who}の${g.kind}・根拠は${g.basis}${g.scene ? `・場面は${g.scene}` : ""}・${g.at}`;
          text.append(title, note);
          row.append(text);
          if (g.state === "wrong" || g.lowered) {
            const right = button("合ってた", `${g.what}は合ってた`);
            right.addEventListener("click", () => void run("guess_right", g.id));
            row.append(right);
          }
          const forget = button("忘れる", `${g.what}を忘れる`);
          onDelete(forget, () => void run("guess_forget", g.id));
          row.append(forget);
          return row;
        }),
      );
    } catch (error) {
      status.textContent = String(error);
    }
  }

  // 開き直したとき・切り替えたときに読み直す
  window.addEventListener("focus", () => void render());
  watchImprovements(() => void render());
  void render();
}
