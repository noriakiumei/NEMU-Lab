import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Ledge } from "./actor/sit";
import type { Backend, FrameRect, Music, Place, StageInfo } from "./backend";
import type { DeskMap } from "./desk";
import type { BodyCommand } from "./messages";

/** Rust のバックエンド（src-tauri/）につなぐ */
export function connect(): Backend {
  const win = getCurrentWindow();
  return {
    name: "tauri",
    stageInfo: () => invoke<StageInfo>("stage_info"),
    followCursor: () => invoke<{ x: number; y: number } | null>("stage_follow_cursor").catch(() => null),
    neighbors: () => invoke<[boolean, boolean]>("stage_neighbors").catch(() => [false, false] as [boolean, boolean]),
    walkOver: (dir) => invoke<boolean>("stage_walk_over", { dir }).catch(() => false),
    goHome: () => invoke<boolean>("stage_go_home").catch(() => false),
    mayGoHome: () => invoke<boolean>("stage_may_go_home").catch(() => false),
    async onGoHome(handler) {
      await listen<boolean>("stage-go-home", ({ payload }) => handler(payload));
    },
    async onStageMoved(handler) {
      await listen("stage-moved", () => handler());
    },
    // バックエンドがまだ知らない（古い版）・調べられないときは、ふちなし（タスクバーにだけ腰かける）
    ledges: () => invoke<Ledge[]>("window_ledges").catch(() => []),
    async onDesk(handler) {
      await listen<DeskMap>("desk", ({ payload }) => handler(payload));
    },
    async onTaskbarOver(handler) {
      await listen<boolean>("taskbar-over", ({ payload }) => handler(payload));
    },
    async onCommand(handler) {
      await listen<BodyCommand>("body-command", ({ payload }) => handler(payload));
    },
    send: (event) => invoke("body_event", { event }),
    async onCursor(handler) {
      await listen<{ x: number; y: number; inside: boolean; button: boolean }>("cursor", ({ payload }) =>
        handler(payload.x, payload.y, payload.inside, payload.button),
      );
    },
    async onMusic(handler) {
      await listen<Music>("music", ({ payload }) => handler(payload));
    },
    async onDances(handler) {
      await listen<unknown[]>("dances", ({ payload }) => handler(payload));
      handler(await invoke<unknown[]>("dances_list").catch(() => []));
    },
    setClickThrough: (through) => win.setIgnoreCursorEvents(through),
    findFrames: () => invoke<FrameRect[]>("find_frames"),
    // バックエンドがまだ知らない（古い版）ときは、ウィンドウの中の地面なし
    findGrounds: () => invoke<Ledge[]>("find_grounds").catch(() => []),
    async onPlace(handler) {
      await listen<Place>("nemu-place", ({ payload }) => handler(payload));
      handler(await invoke<Place>("nemu_place"));
    },
  };
}
