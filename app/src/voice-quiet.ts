// Windows の音量が 0 かミュートのとき、押した「聞く」の下に 1 行で知らせる（NEMU-Lab #76）
import { invoke, isTauri } from "@tauri-apps/api/core";

export type Quiet = "muted" | "zero" | null;

/** 出しているあいだ、直ったかを見に行く間隔（ミリ秒） */
const RECHECK = 2000;

export function quietNote(quiet: Quiet): string {
  if (quiet === "muted") return "Windows の音がミュートになっているので、声は聞こえません。タスクバーのスピーカーから、ミュートを外してください。";
  if (quiet === "zero") return "Windows の音量が 0 なので、声は聞こえません。タスクバーのスピーカーから、音量を上げてください。";
  return "";
}

let timer = 0;
let note: HTMLElement | null = null;

/** 「聞く」を押したとき、その行（row）のすぐ下に知らせる。音が出るようになったら消す */
export async function noticeQuiet(row: Element) {
  if (!isTauri()) return;
  const look = async () => {
    window.clearTimeout(timer);
    const text = quietNote(await invoke<Quiet>("voice_quiet").catch(() => null));
    window.clearTimeout(timer);
    // 知らせがないあいだは、行の並び（区切り線・余白）に何も足さない
    if (!text) return note?.remove();
    if (!note) {
      note = document.createElement("p");
      note.id = "voice-quiet";
      note.className = "row-note is-error";
      note.setAttribute("role", "alert");
    }
    if (note.textContent !== text) note.textContent = text;
    if (row.nextElementSibling !== note) row.after(note);
    timer = window.setTimeout(() => void look(), RECHECK);
  };
  await look();
}
