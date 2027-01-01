// 長い画面を畳む（DESIGN.md の「畳む」）。設定の欄（カード）を見出しだけにするのと、長い一覧のはじめだけを見せるの。
// 隠すのは CSS（settings.css の .is-folded・.is-short）。設定を探しているあいだ（.is-searching）は、畳んだ中身も全部見せる。

import { icon } from "./icons";

export const FOLD_KEY = "nemu.settings-folds";
/** 欄がこの数以上あるタブは、はじめは全部畳んでおく */
export const MANY_CARDS = 4;
/** 長い一覧で、はじめに見せる数 */
export const SHORT_ROWS = 5;

/** 保存した「欄の id → 開いているか」。読めないものは捨てる */
export function readFolds(text: string | null): Record<string, boolean> {
  try {
    const saved: unknown = JSON.parse(text ?? "{}");
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
    return Object.fromEntries(Object.entries(saved).filter(([, open]) => typeof open === "boolean"));
  } catch {
    return {};
  }
}

/** 欄を開いておくか。自分で開け閉めした欄はそのまま、ほかは、欄の多いタブだけ畳む */
export function startsOpen(saved: boolean | undefined, cards: number, always: boolean): boolean {
  return saved ?? (always || cards < MANY_CARDS);
}

/** はじめに隠す行の数。1 行だけなら、ボタンを出すより見せる */
export function hiddenRows(count: number): number {
  return count > SHORT_ROWS + 1 ? count - SHORT_ROWS : 0;
}

/**
 * タブの中の欄を、見出しを押すと開け閉めできるようにする。
 * 欄が 1 つだけのタブと、見出しのない欄・スライダーだけの欄（どちらも短い）はそのまま。
 * はじめから開いておきたい欄には、settings.html で data-fold="open" を付ける
 */
export function setupCardFolds(panels: HTMLElement[]) {
  const folds = readFolds(localStorage.getItem(FOLD_KEY));
  for (const panel of panels) {
    const sections = panel.querySelectorAll<HTMLElement>(":scope > section[data-ui]");
    const cards = [...sections].filter((section) => section.querySelector(":scope > .card-title"));
    if (sections.length < 2 || cards.length === 0) continue;

    const all = document.createElement("button");
    all.type = "button";
    all.className = "button is-text is-small fold-all";
    const isOpen = (card: HTMLElement) => !card.classList.contains("is-folded");
    const showAll = () => (all.textContent = cards.some((card) => !isOpen(card)) ? "全部開く" : "全部畳む");

    const sets = cards.map((card) => {
      const title = card.querySelector<HTMLElement>(":scope > .card-title")!;
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "card-toggle";
      const name = document.createElement("span");
      name.append(...title.childNodes);
      toggle.append(name, icon("chevron"));
      title.append(toggle);
      const set = (open: boolean) => {
        card.classList.toggle("is-folded", !open);
        toggle.setAttribute("aria-expanded", String(open));
      };
      const id = card.dataset.ui!;
      set(startsOpen(folds[id], sections.length, card.dataset.fold === "open"));
      const choose = (open: boolean) => {
        set(open);
        folds[id] = open;
      };
      toggle.addEventListener("click", () => {
        // 探しているあいだは、合う欄を全部開いて見せているので、開け閉めしない
        if (card.closest(".is-searching")) return;
        choose(!isOpen(card));
        localStorage.setItem(FOLD_KEY, JSON.stringify(folds));
        showAll();
      });
      return choose;
    });
    all.addEventListener("click", () => {
      const open = cards.some((card) => !isOpen(card));
      for (const choose of sets) choose(open);
      localStorage.setItem(FOLD_KEY, JSON.stringify(folds));
      showAll();
    });
    showAll();
    sections[0].before(all);
  }
}

/** 全部見せている一覧の名前。描き直しても、開いたままにする */
const openLists = new Set<string>();

/**
 * 長い一覧を、はじめの SHORT_ROWS 行だけにして、すぐ下に「あと ◯ 件を見る」を置く。list は、もう親の中に入れてあること。
 * 行が増えたら（使う人が足したときなど）、足したものが隠れないように全部見せる
 */
export function foldList(list: HTMLElement, name: string) {
  const more = document.createElement("button");
  more.type = "button";
  more.className = "button is-text is-small list-more";
  let count = list.childElementCount;
  const show = () => {
    const hidden = hiddenRows(count);
    const open = openLists.has(name);
    list.classList.toggle("is-short", hidden > 0 && !open);
    more.hidden = hidden === 0;
    more.textContent = open ? `はじめの ${SHORT_ROWS} 件だけにする` : `あと ${hidden} 件を見る`;
    more.setAttribute("aria-expanded", String(open));
  };
  more.addEventListener("click", () => {
    if (!openLists.delete(name)) openLists.add(name);
    show();
  });
  new MutationObserver(() => {
    const before = count;
    count = list.childElementCount;
    if (before > 0 && count > before) openLists.add(name);
    show();
  }).observe(list, { childList: true });
  show();
  list.after(more);
}
