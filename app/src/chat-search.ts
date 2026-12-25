// 会話の中を探す（改善の切り替えの chat-search）。いま開いている部屋の発言から、言葉をふくむものへ動く。chat.ts から使う。

import { improved, watchImprovements } from "./improvements";
import { matches } from "./search-text";

/** 発言の中の、探せる文字（ボタンの名前と、数式の読み上げ用の文字は除く） */
function words(message: HTMLElement): string {
  const body = message.querySelector(":scope > :is(p, .md, .files)")?.cloneNode(true);
  if (!(body instanceof HTMLElement)) return "";
  for (const extra of body.querySelectorAll(".copy-button, .retry, .reactions, .katex-mathml")) extra.remove();
  return body.textContent ?? "";
}

export function setupChatSearch(list: HTMLElement) {
  const $ = <T extends HTMLElement>(id: string) => document.querySelector<T>(`#${id}`)!;
  const box = $("chat-search");
  const input = $<HTMLInputElement>("chat-search-text");
  const count = $("chat-search-count");
  const opener = $("open-chat-search");
  let found: HTMLElement[] = [];
  /** 見ている発言（found の中の番号） */
  let at = -1;

  const mark = () => {
    found.forEach((item, i) => item.classList.toggle("is-found", i === at));
    count.textContent = input.value.trim() === "" ? "" : found.length === 0 ? "見つかりません" : `${at + 1} / ${found.length}`;
  };
  const collect = () => {
    for (const item of list.querySelectorAll(".is-found")) item.classList.remove("is-found");
    const query = input.value.trim();
    found = query === "" ? [] : [...list.querySelectorAll<HTMLElement>(".message:not(.thinking)")].filter((item) => matches(words(item), query));
  };
  const show = () => {
    mark();
    found[at]?.scrollIntoView({ block: "center" });
  };
  function step(by: 1 | -1) {
    if (found.length === 0) return;
    at = (at + by + found.length) % found.length;
    show();
  }
  function open() {
    box.hidden = false;
    input.focus();
    input.select();
  }
  function close() {
    if (box.hidden) return;
    box.hidden = true;
    input.value = "";
    collect();
    at = -1;
    mark();
  }
  function leave() {
    close();
    document.querySelector<HTMLTextAreaElement>("#input")!.focus();
  }

  input.addEventListener("input", () => {
    collect();
    // いちばん新しいものから見せる
    at = found.length - 1;
    show();
  });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      step(event.shiftKey ? 1 : -1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      leave();
    }
  });
  $("chat-search-older").addEventListener("click", () => step(-1));
  $("chat-search-newer").addEventListener("click", () => step(1));
  $("chat-search-close").addEventListener("click", leave);
  opener.addEventListener("click", () => (box.hidden ? open() : leave()));
  document.addEventListener("keydown", (event) => {
    if (event.key.toLowerCase() !== "f" || !event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!improved("chat-search") || !list.offsetParent) return;
    event.preventDefault();
    open();
  });
  watchImprovements(() => {
    opener.hidden = !improved("chat-search");
    if (opener.hidden) close();
  });

  return {
    /** 探しているあいだ（発言が増えても、いちばん下へ動かさない） */
    get open() {
      return !box.hidden && input.value.trim() !== "";
    },
    close,
    /** 発言を描き直したあと、見ていた発言に印を付け直す。新しい発言は後ろに増えるので、番号は変わらない */
    refresh() {
      if (box.hidden) return;
      collect();
      at = Math.min(at, found.length - 1);
      mark();
    },
  };
}
