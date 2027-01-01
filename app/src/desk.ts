import type { Ledge } from "./actor/sit";

// 画面の地図：デスクトップに出ているウィンドウ（見えている枠と重なりの順）。
// Tauri のアプリでは、ウィンドウが動いた・前に出たなどのたびにバックエンドが `desk` で知らせる（src-tauri/src/desk.rs）。
// 腰かけるふち（ledges）も同じ知らせで届く。

/** デスクトップに出ているウィンドウ（NEMU. のウィンドウの左上からの CSS ピクセル）。src-tauri/src/desk.rs の WindowCss と同じ形 */
export interface DeskWindow {
  /** ウィンドウを見分ける番号（腰かけるふちの id と同じ） */
  id: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  title: string;
  /** 最前面のウィンドウ */
  topmost: boolean;
  /** タスクバー */
  taskbar: boolean;
}

/** バックエンドが知らせる画面の地図。windows は前にあるものから順に */
export interface DeskMap {
  windows: DeskWindow[];
  ledges: Ledge[];
}

/** いまの地図（前にあるウィンドウから順に） */
let current: DeskWindow[] = [];

export function setDesk(windows: readonly DeskWindow[]) {
  current = [...windows];
}

export function deskWindows(): readonly DeskWindow[] {
  return current;
}
