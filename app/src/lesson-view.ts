// 設定の「覚えた結果」（決定 098）：ネムが気づいて選んだ反応の結果を、見る・消す・前の日に戻す。中身は src-tauri/src/will/lessons.rs。
// ブラウザで開いたとき（npm run dev）は、見本を見せる。
import { invoke, isTauri } from "@tauri-apps/api/core";
import { onDelete } from "./ask-twice";
import { HEED_LEARN_KEY, learns } from "./heed";
import { element } from "./persona-view";

type Lesson = { id: number; at: string; what: string; react: string; why: string; after: string | null };
type View = { items: Lesson[]; days: string[]; leaning: [string, string][] };

/** 1 度に見せる数 */
const PAGE = 30;
/** 画面を見ているあいだに、読み直す間隔（ミリ秒） */
const REFRESH = 5000;

const mock: View = {
  items: [
    { id: 4, at: "2026-12-26T21:22:00", what: "曲", react: "小さく乗った", why: "いい感じだったから", after: "かまってもらった" },
    { id: 3, at: "2026-12-26T21:18:00", what: "曲", react: "大きく乗った", why: "好きな感じだったから", after: "止められた" },
    { id: 2, at: "2026-12-25T20:40:00", what: "通話", react: "黙ってそばにいた", why: "じゃましたくなかったから", after: null },
    { id: 1, at: "2026-12-24T18:05:00", what: "新しいウィンドウ", react: "ちらっと見た", why: "気になったから", after: null },
  ],
  days: ["2026-12-26", "2026-12-25", "2026-12-24"],
  leaning: [["曲", "少し気になりやすい"], ["曲", "「大きく乗った」は、止められたので控えめ"]],
};

const day = (text: string) => {
  const [, month, date] = text.slice(0, 10).split("-").map(Number);
  return `${month} 月 ${date} 日`;
};

async function read(count: number): Promise<View | null> {
  if (isTauri()) return invoke<View | null>("heed_lessons", { count });
  return { ...mock, items: mock.items.slice(0, count) };
}

async function forget(id: number | null) {
  if (isTauri()) return invoke<void>("heed_forget", { id });
  mock.items = id === null ? [] : mock.items.filter((l) => l.id !== id);
  mock.days = mock.days.filter((d) => mock.items.some((l) => l.at.startsWith(d)));
  if (mock.items.length === 0) mock.leaning = [];
}

async function back(to: string) {
  if (isTauri()) return invoke<void>("heed_back", { day: to });
  mock.items = mock.items.filter((l) => l.at.slice(0, 10) <= to);
  mock.days = mock.days.filter((d) => d <= to);
}

export function setupLessonView() {
  const learn = document.querySelector<HTMLInputElement>("#heed-learn")!;
  const leaning = document.querySelector<HTMLElement>("#heed-leaning")!;
  const lessons = document.querySelector<HTMLElement>("#heed-lessons")!;
  const more = document.querySelector<HTMLButtonElement>("#heed-more")!;
  const all = document.querySelector<HTMLButtonElement>("#heed-forget-all")!;
  const days = document.querySelector<HTMLSelectElement>("#heed-day")!;
  const goBack = document.querySelector<HTMLButtonElement>("#heed-back")!;
  const status = document.querySelector<HTMLElement>("#heed-lesson-status")!;

  const showLearn = () => (learn.checked = learns(localStorage.getItem(HEED_LEARN_KEY)));
  showLearn();
  learn.addEventListener("change", () => {
    localStorage.setItem(HEED_LEARN_KEY, learn.checked ? "on" : "off");
    void render(true);
  });
  window.addEventListener("storage", (event) => {
    if (event.key === HEED_LEARN_KEY || event.key === null) showLearn();
  });

  /** 消す・戻すをして、読み直す */
  const change = async (work: Promise<void>, done: string) => {
    try {
      await work;
      status.textContent = done;
    } catch (error) {
      status.textContent = String(error);
    }
    await render(true);
  };

  const row = (lesson: Lesson) => {
    const item = element("li");
    const text = `${lesson.what}：${lesson.react}`;
    const at = new Date(lesson.at);
    const time = `${at.getHours()}:${String(at.getMinutes()).padStart(2, "0")}`;
    const button = element("button", "button is-text is-small", "消す");
    button.type = "button";
    button.setAttribute("aria-label", `「${text}」を消す`);
    onDelete(button, () => void change(forget(lesson.id), "1 件消しました"));
    item.append(element("span", "memory-text", text), element("small", "", [`${day(lesson.at)} ${time}`, lesson.why, lesson.after].filter(Boolean).join("・")), button);
    return item;
  };

  let count = PAGE;
  let shown = "";
  /** 読み直しの番号。あとから始めたものがあれば、前の答えは使わない */
  let turn = 0;
  // 消すボタンの押し直しを待っているあいだや、日を選んでいるあいだに、作り直さない
  const inUse = () => document.hidden || lessons.contains(document.activeElement) || document.activeElement === days;
  async function render(changed = false) {
    if (!changed && inUse()) return;
    const mine = ++turn;
    const view = await read(count + 1).catch(() => null);
    if (mine !== turn || (!changed && inUse())) return;
    const text = JSON.stringify([view, count, learn.checked]);
    if (!view || (!changed && text === shown)) return;
    shown = text;
    const items = view.items.slice(0, count);
    const list = element("ul", "memory-notes");
    list.append(...items.map(row));
    lessons.replaceChildren(items.length ? list : element("p", "memory-empty", "まだありません。ネムが何かに気づいて反応を選ぶと、増えます。"));
    more.hidden = view.items.length <= count;
    all.hidden = items.length === 0;

    const now = element("ul", "memory-notes");
    for (const [what, how] of view.leaning) {
      const item = element("li");
      item.append(element("span", "memory-text", `${what}：${how}`));
      now.append(item);
    }
    leaning.replaceChildren(...(view.leaning.length && learn.checked ? [element("p", "row-note", "いま、次の選び方に効いていること"), now, element("p", "row-note", "覚えていること（新しい順）")] : []));

    // いちばん新しい日に戻しても、何も変わらない
    const older = view.days.slice(1);
    const chosen = days.value;
    days.replaceChildren(...older.map((d) => new Option(day(d), d)));
    if (older.includes(chosen)) days.value = chosen;
    days.disabled = goBack.disabled = older.length === 0;
  }

  more.addEventListener("click", () => {
    count += PAGE;
    void render(true);
  });
  onDelete(all, () => void change(forget(null), "全部消しました"));
  onDelete(goBack, () => {
    if (days.value) void change(back(days.value), `${day(days.value)}の終わりに戻しました`);
  });
  void render();
  window.setInterval(() => void render(), REFRESH);
  document.addEventListener("visibilitychange", () => void render());
}
