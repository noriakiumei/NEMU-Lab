import type { Backend } from "./backend";
import { dummyDesk, dummyGrounds, dummyLedges } from "./dummy-windows";
import type { BodyCommand } from "./messages";

/**
 * ブラウザだけで開いたとき（npm run dev）のダミーのバックエンド。
 * Rust を入れていなくても、3D・動き・吹き出しを確かめられる。
 * 返事のしかたは src-tauri/src/brain.rs と同じにしておく。
 */
/** ブラウザで頭の上の「！」と件数の赤丸を試すための知らせの見本（#418） */
const DEMO_NOTICES = [
  "頼まれてたメールの下書き、できたよ",
  "そろそろ水を飲む時間だよ",
  "明日の 10 時から打ち合わせがあるよ",
];

export function connect(): Backend {
  let toBody: (command: BodyCommand) => void = () => {};
  /** まだ話していない「！」の知らせ。クリックで全部話す（src-tauri/src/routine.rs の deliver と同じ） */
  const notices = [...DEMO_NOTICES];
  /** クリックを試す（pickPoint）で押しに行っている指示の id。押し終わったら、また押す場所を選んでもらう（src-tauri/src/ai/mod.rs の start_manual と同じ） */
  let picking: number | null = null;
  return {
    name: "browser",
    // 埋め込んだページ（発表スライドなど）は <html data-floor-inset="px"> で床を上げられる。座ったときの足が枠の下で切れないように
    stageInfo: async () => {
      const inset = Number(document.documentElement.dataset.floorInset);
      return { floorY: inset > 0 ? window.innerHeight - inset : null };
    },
    // ブラウザではモニターをまたげない
    followCursor: async () => null,
    neighbors: async () => [false, false],
    walkOver: async () => false,
    goHome: async () => false,
    mayGoHome: async () => false,
    async onGoHome() {},
    async onStageMoved() {},
    // ブラウザでは、ページの中の data-nemu-frame を付けたものを枠とみなす（よじ上る動きを試すため）
    findFrames: async () =>
      [...document.querySelectorAll<HTMLElement>("[data-nemu-frame]")].map((e) => {
        const r = e.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, kind: e.dataset.nemuFrame || "other" };
      }),
    // 本物のウィンドウの代わりに、ダミーのウィンドウ（「ダミーのウィンドウ」のボタンで出す）
    ledges: async () => dummyLedges(),
    findGrounds: async () => dummyGrounds(),
    // ダミーのウィンドウは通知を出さないので、ときどき地図を作り直して送る
    async onDesk(handler) {
      setInterval(() => handler({ windows: dummyDesk(), ledges: dummyLedges() }), 200);
    },
    // ブラウザにはタスクバーがない
    async onTaskbarOver() {},
    async onCommand(handler) {
      toBody = handler;
      window.setTimeout(() => toBody({ type: "notice", count: notices.length }), 1500);
    },
    async send(event) {
      // quitFinished のあともブラウザのタブは開いたままにする。
      if (event.type === "clicked") {
        if (notices.length > 0) {
          toBody({ type: "notice", count: 0 });
          toBody({ type: "sayLines", lines: notices.splice(0), emotion: "happy" });
        } else {
          toBody({ type: "say", text: "！", emotion: "surprised" });
        }
      }
      // 押す動き：ブラウザでは本当にはクリックしないので、手が届いたらすぐ戻す
      if (event.type === "touched") {
        toBody({ type: "release", id: event.id });
      }
      // そばの札の「止める」（#434）：止まったので札を消す（src-tauri/src/ai/mod.rs の show_task と同じ）
      if (event.type === "stopTask") {
        toBody({ type: "task", doing: null });
      }
      if (event.type === "picked") {
        picking = 9000;
        toBody({ type: "pressAt", id: picking, x: event.x, y: event.y, adaptive: true });
      }
      if (event.type === "done" && event.id === picking) {
        picking = null;
        toBody({ type: "pickPoint", on: true });
      }
    },
    async onCursor(handler) {
      // ブラウザでは、ボタンを押したまま動かしているあいだを「ドラッグ中」とする
      const send = (e: PointerEvent) => handler(e.clientX, e.clientY, true, (e.buttons & 1) !== 0);
      window.addEventListener("pointermove", send);
      window.addEventListener("pointerdown", send);
      window.addEventListener("pointerup", send);
      document.documentElement.addEventListener("pointerleave", () => handler(0, 0, false, false));
    },
    // ブラウザでは曲を聞いているかが分からないので、何も届かない（「動きを見る」→「曲に乗る」で見られる）
    async onMusic() {},
    async onDances() {},
    // ブラウザには家のウィンドウとの行き来がないので、いつもデスクトップにいる
    async onPlace() {},
    // ブラウザではほかのアプリにクリックを通せないので、ページの中（ダミーのウィンドウ）に通す
    setClickThrough: async (through) => {
      document.body.classList.toggle("click-through", through);
    },
  };
}
