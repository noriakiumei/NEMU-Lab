// 作業中の画面（#187）。AI に任せているあいだ、NEMU. が操作している画面を小さく見せる。
// 画面はバックエンドの src-tauri/src/preview.rs が preview-frame で流す（専用の Chrome の画面と、最後に押した場所）。
// ほかのアプリを操作しているときは、アプリの名前とタイトルだけを出す。「代わりにやる」で AI を止め、使う人が続きをする。
// ブラウザで開いたとき（npm run dev の /preview.html）は、ダミーの画面を出す。

import "./fonts";
import { setupTheme } from "./theme";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

setupTheme();

type Frame = { image: string | null; title: string; app: string; press: [number, number] | null };

const what = document.querySelector<HTMLSpanElement>("#what")!;
const shot = document.querySelector<HTMLImageElement>("#shot")!;
const press = document.querySelector<HTMLSpanElement>("#press")!;
const appName = document.querySelector<HTMLParagraphElement>("#app")!;
const takeover = document.querySelector<HTMLButtonElement>("#takeover")!;

function show(frame: Frame) {
  what.textContent = frame.title || frame.app || "作業中";
  what.title = frame.title;
  if (frame.image) {
    shot.src = `data:image/jpeg;base64,${frame.image}`;
    shot.hidden = false;
    appName.hidden = true;
  } else {
    shot.hidden = true;
    appName.hidden = false;
    appName.textContent = `${frame.app || "アプリ"} を操作中`;
  }
  // 最後に押した場所に印を出す（画像の中の割合）
  press.hidden = !(frame.image && frame.press);
  if (frame.image && frame.press) {
    press.style.left = `${frame.press[0] * 100}%`;
    press.style.top = `${frame.press[1] * 100}%`;
  }
}

takeover.addEventListener("click", async () => {
  takeover.disabled = true;
  what.textContent = "止めて、Chrome を前に出すね";
  if (isTauri()) await invoke("ai_takeover").catch(console.error);
});

if (isTauri()) {
  void listen<Frame>("preview-frame", (event) => show(event.payload));
} else {
  // ブラウザで見た目を確かめる用のダミー
  const canvas = document.createElement("canvas");
  canvas.width = 480;
  canvas.height = 300;
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, 480, 300);
  g.fillStyle = "#4285f4";
  g.font = "bold 40px sans-serif";
  g.fillText("Google", 170, 120);
  g.strokeStyle = "#ccc";
  g.strokeRect(90, 150, 300, 36);
  const image = canvas.toDataURL("image/jpeg").split(",")[1];
  show({ image, title: "明日の天気 - Google 検索", app: "chrome.exe", press: [0.5, 0.56] });
}
