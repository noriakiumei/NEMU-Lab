/**
 * グラフィックの設定（#346）：アンチエイリアス（ふちのギザギザを消す）。設定画面（settings.ts）が localStorage に書き、
 * NEMU. のウィンドウ（main.ts）が Stage を作るときに読む。描き始めるときにしか決められないので、次に起動したときから変わる。
 * 解像度を下げる設定も試したが、アンチエイリアスを切るほうが軽くてきれいだったのでやめた（PR #348）
 */
export const ANTIALIAS_KEY = "nemu.antialias";

/** アンチエイリアスをかけるか。はじめはオン */
export function readAntialias(): boolean {
  return localStorage.getItem(ANTIALIAS_KEY) !== "off";
}
