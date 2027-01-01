// デスクトップのクリック判定と fps の表示（#677）。設定画面とネムのウィンドウで共有する。
const KEY = "nemu.desktopStatus";

export function saveDesktopStatus(on: boolean) {
  localStorage.setItem(KEY, on ? "on" : "off");
}

/** 初期状態はオフ。別のウィンドウで設定を変更・消去したときも反映する。 */
export function watchDesktopStatus(apply: (on: boolean) => void) {
  const sync = () => apply(localStorage.getItem(KEY) === "on");
  sync();
  window.addEventListener("storage", (event) => {
    if (event.key === KEY || event.key === null) sync();
  });
}
