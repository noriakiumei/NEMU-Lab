// 設定を探す（改善の切り替えの settings-search）。言葉をふくむ欄だけを、タブをまたいで並べる。

import { improved, watchImprovements } from "./improvements";
import { matches } from "./search-text";

/** 欄の中の、探せる文字。改善の切り替えは、ほかの設定の名前を説明にふくむので、改善の名前だけを見る */
function words(section: HTMLElement): string {
  if (section.dataset.ui !== "improvements") return section.textContent ?? "";
  return [...section.querySelectorAll(".card-title, .row-title")].map((x) => x.textContent).join(" ");
}

export function setupSettingsSearch(panels: HTMLElement[]) {
  const view = document.querySelector<HTMLElement>("#settings")!;
  const input = document.querySelector<HTMLInputElement>("#settings-search")!;
  const none = document.createElement("p");
  none.className = "settings-none";
  none.textContent = "見つかりません。別の言葉で探してください。";
  none.hidden = true;
  document.querySelector(".settings-content")!.prepend(none);

  /** 探すために開いた「くわしく」など。探すのをやめたら閉じる */
  const opened = new Set<HTMLDetailsElement>();
  /** 合う言葉が畳んだ中（details）にあれば、開いて見せる */
  function openMatches(query: string) {
    for (const details of opened) details.open = false;
    opened.clear();
    if (query === "") return;
    for (const details of view.querySelectorAll<HTMLDetailsElement>("section[data-ui]:not(.is-miss) details:not([open])")) {
      if (!matches(details.textContent ?? "", query)) continue;
      details.open = true;
      opened.add(details);
    }
  }

  function show() {
    const query = improved("settings-search") ? input.value.trim() : "";
    view.classList.toggle("is-searching", query !== "");
    let found = 0;
    for (const panel of panels) {
      // タブの名前に合えば、そのタブの欄を全部出す
      const whole = query !== "" && matches(panel.dataset.tabLabel ?? "", query);
      let here = 0;
      for (const section of panel.querySelectorAll<HTMLElement>("section[data-ui]")) {
        const hit = query === "" || whole || matches(words(section), query);
        section.classList.toggle("is-miss", !hit);
        if (hit) here++;
      }
      panel.classList.toggle("is-miss", here === 0);
      found += here;
    }
    openMatches(query);
    none.hidden = query === "" || found > 0;
  }
  function clear() {
    input.value = "";
    show();
  }
  input.addEventListener("input", show);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") clear();
  });
  document.querySelector("#settings-tabs")!.addEventListener("click", clear);
  watchImprovements(() => {
    input.hidden = !improved("settings-search");
    show();
  });
}
