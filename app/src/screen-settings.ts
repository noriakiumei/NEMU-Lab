// 設定の「ふだんいる画面」（決定 050）。設定はバックエンド（src-tauri/src/screens.rs）が screen-settings.json に残す。
// ブラウザで開いたとき（npm run dev）は、選べるだけで何も残さない。
import { invoke, isTauri } from "@tauri-apps/api/core";

type Usual = "main" | "away";
interface ScreenMode {
  usual: Usual;
  other: boolean;
}

export async function setupScreenSettings() {
  const radios = [...document.querySelectorAll<HTMLInputElement>("#usual-screen input")];
  const status = document.querySelector<HTMLElement>("#usual-screen-status")!;

  const show = (mode: ScreenMode) => {
    for (const radio of radios) radio.checked = radio.value === mode.usual;
    status.textContent =
      mode.usual === "away" && !mode.other ? "いまは画面が 1 つなので、メインの画面にいます。別の画面をつなぐと、そちらへ移ります。" : "";
  };
  const refresh = async () => {
    if (!isTauri()) return show({ usual: "main", other: false });
    try {
      show(await invoke<ScreenMode>("screen_mode"));
    } catch (error) {
      console.error(error);
      status.textContent = "ふだんいる画面の設定を読めませんでした";
    }
  };
  await refresh();
  if (!isTauri()) return;
  // 画面をつないだ・外したあとに設定へ戻ってきたら、見直す
  window.addEventListener("focus", () => void refresh());

  for (const radio of radios) {
    radio.addEventListener("change", async () => {
      if (!radio.checked) return;
      try {
        await invoke("set_screen_mode", { usual: radio.value });
        await refresh();
      } catch (error) {
        console.error(error);
        await refresh();
        status.textContent = "ふだんいる画面を変えられませんでした";
      }
    });
  }
}
