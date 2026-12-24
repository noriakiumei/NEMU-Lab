// 色のテーマ（DESIGN.md の「ネムの家の時間に合わせて、昼と夜で切り替わる」）。
// - 空の色（--sky-top・--sky-bottom）：時刻から決める。ウィンドウの背景と、家（house.ts）のうしろに出る
// - シートの明るさ（<html data-scheme="light|dark">）：昼は明るく、夜は暗く。設定の「色のテーマ」で固定もできる
// 色そのものは tokens.css（DESIGN.md から作る）にある
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** 設定の「色のテーマ」。ほかのウィンドウも同じ localStorage を読む */
export const THEME_KEY = "nemu.theme";
export type ThemeChoice = "auto" | "light" | "dark";
export type Scheme = "light" | "dark";

export function readTheme(): ThemeChoice {
  const saved = localStorage.getItem(THEME_KEY);
  return saved === "light" || saved === "dark" ? saved : "auto";
}

// ---- 時刻の明るさ ----
const smooth = (a: number, b: number, t: number) => {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return x * x * (3 - 2 * x);
};
/** 0（夜）〜 1（昼）。家の昼の絵を重ねる濃さ。5〜7 時に明るくなり、17〜19 時に暗くなる */
export function daylight(hour: number) {
  return smooth(5, 7, hour) * (1 - smooth(17, 19, hour));
}
/** 朝焼け・夕焼けの強さ（0〜1） */
export function glow(hour: number) {
  const bell = (c: number) => Math.max(0, 1 - Math.abs(hour - c) / 1.2);
  return Math.max(bell(6), bell(18));
}
type Rgb = [number, number, number];
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t) as Rgb;
const css = (c: Rgb) => `rgb(${c.map(Math.round).join(",")})`;
/** 空の色（上・下）。夜と昼は DESIGN.md の sky-top・sky-bottom と同じ色 */
export function sky(hour: number): [string, string] {
  const d = daylight(hour);
  const g = glow(hour);
  const top = mix(mix([15, 19, 48], [120, 190, 245], d), [240, 140, 110], g * 0.6);
  const bottom = mix(mix([39, 42, 85], [205, 233, 255], d), [255, 196, 150], g * 0.7);
  return [css(top), css(bottom)];
}

const clockHour = () => new Date().getHours() + new Date().getMinutes() / 60;
/** 時計の代わりに使う時刻（ブラウザで家の時刻を手で変えたとき。house.ts の setupMock） */
let hourOverride: number | null = null;
let shown = "";

/** いまの時刻と設定から、空の色とシートの明るさを画面に出す */
export function showTheme() {
  const hour = hourOverride ?? clockHour();
  const choice = readTheme();
  const scheme: Scheme = choice === "auto" ? (daylight(hour) >= 0.5 ? "light" : "dark") : choice;
  const [top, bottom] = sky(hour);
  const key = `${scheme}|${top}|${bottom}`;
  if (key === shown) return;
  const root = document.documentElement;
  const changed = root.dataset.scheme !== scheme;
  root.dataset.scheme = scheme;
  root.style.setProperty("--sky-top", top);
  root.style.setProperty("--sky-bottom", bottom);
  shown = key;
  // タイトルバーの色もそろえる（できない環境では、そのまま）
  if (changed && isTauri()) void getCurrentWindow().setTheme(scheme).catch(() => {});
}

/** 家の時刻を手で変えたとき（null で時計に戻す） */
export function setThemeHour(hour: number | null) {
  hourOverride = hour;
  showTheme();
}

/** 画面を開いたときに 1 回呼ぶ。時刻が進んだとき・ほかのウィンドウで設定を変えたときも合わせる */
export function setupTheme() {
  showTheme();
  window.setInterval(showTheme, 60_000);
  window.addEventListener("storage", (event) => {
    if (event.key === THEME_KEY || event.key === null) showTheme();
  });
  window.addEventListener("focus", showTheme);
}

export function setTheme(choice: ThemeChoice) {
  localStorage.setItem(THEME_KEY, choice);
  showTheme();
}
