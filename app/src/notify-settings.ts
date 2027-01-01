// 設定の「通知」（#621）：デスクトップ通知を オフ・重要なものだけ・すべて から選ぶ。
// 設定はバックエンド（src-tauri/src/notify.rs）が notify-settings.json に残す。チャットの画面を閉じていても通知を出すため。
// ブラウザで開いたとき（npm run dev）は、localStorage に置くだけ（通知は出ない）。
import { invoke, isTauri } from "@tauri-apps/api/core";
import { setupToast } from "./ui";

type NotifyLevel = "off" | "important" | "all";

const MOCK_KEY = "nemu.notify.mock";
const LEVELS: readonly NotifyLevel[] = ["off", "important", "all"];
const NOTES: Record<NotifyLevel, string> = {
  off: "通知を出しません。返事や知らせは、チャットと NEMU. の頭の「！」で見られます。",
  important:
    "返事や確認が要るものだけ通知します：取り消せない操作の確認、AI に任せた作業の結果（できた・できなかった・確かめたいこと）、ルーティンの「！」。",
  all: "重要なものに加えて、チャットの返事と、箱庭からネムとネルカがグループに送る LINE・写真も通知します（LINE・写真は音を鳴らしません）。続けて届いたものは 1 つにまとめます。",
};

function isLevel(value: unknown): value is NotifyLevel {
  return LEVELS.includes(value as NotifyLevel);
}

async function readLevel(): Promise<NotifyLevel> {
  if (!isTauri()) {
    const saved = localStorage.getItem(MOCK_KEY);
    return isLevel(saved) ? saved : "important";
  }
  const level = await invoke<string>("notify_level").catch(() => "important");
  return isLevel(level) ? level : "important";
}

export async function setupNotifySettings() {
  const radios = [...document.querySelectorAll<HTMLInputElement>("#notify-level input")];
  const note = document.querySelector<HTMLElement>("#notify-level-note")!;
  const tryButton = document.querySelector<HTMLButtonElement>("#notify-try")!;
  const status = document.querySelector<HTMLElement>("#notify-status")!;
  setupToast(status);

  const show = (level: NotifyLevel) => {
    for (const radio of radios) radio.checked = radio.value === level;
    note.textContent = NOTES[level];
  };
  let current = await readLevel();
  show(current);

  for (const radio of radios) {
    radio.addEventListener("change", async () => {
      if (!radio.checked || !isLevel(radio.value)) return;
      const next = radio.value;
      try {
        if (isTauri()) await invoke("set_notify_level", { level: next });
        else localStorage.setItem(MOCK_KEY, next);
        current = next;
        show(next);
      } catch (error) {
        console.error(error);
        show(current);
        status.textContent = "通知の設定を変えられませんでした";
      }
    });
  }

  tryButton.disabled = !isTauri();
  tryButton.addEventListener("click", async () => {
    try {
      await invoke("notify_try");
      status.textContent = "通知を出しました";
    } catch (error) {
      console.error(error);
      status.textContent = "通知を出せませんでした";
    }
  });
}
