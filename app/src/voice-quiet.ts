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

/** 「聞く」を押したとき、その行（row）のすぐ下に知らせる。音が出るようになったら消す */
export async function noticeQuiet(row: Element) {
  if (!isTauri()) return;
  const note = document.querySelector<HTMLElement>("#voice-quiet")!;
  if (row.nextElementSibling !== note) row.after(note);
  const look = async () => {
    window.clearTimeout(timer);
    const text = quietNote(await invoke<Quiet>("voice_quiet").catch(() => null));
    if (note.textContent !== text) note.textContent = text;
    note.hidden = !text;
    window.clearTimeout(timer);
    // 設定を閉じている（見えていない）あいだは、見に行くだけ飛ばす
    const again = () => (document.hidden ? (timer = window.setTimeout(again, RECHECK)) : void look());
    if (text) timer = window.setTimeout(again, RECHECK);
  };
  await look();
}
