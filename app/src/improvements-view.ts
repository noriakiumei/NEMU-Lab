// 設定の「デバッグ」の「改善の切り替え」：改善を 1 つずつオン・オフする（improvements.ts）。

import { invoke } from "@tauri-apps/api/core";
import { IMPROVEMENT_AREAS, IMPROVEMENTS, improved, type Improvement, setImprovements, watchImprovements } from "./improvements";

export function setupImprovementsView(status: HTMLElement) {
  const list = document.querySelector<HTMLElement>("#improvements")!;
  const count = document.querySelector<HTMLElement>("#improvements-count")!;
  const switches = new Map<Improvement, HTMLInputElement>();
  /** 場所ごとの見出しの、オンの数を書き直す */
  const titles: (() => void)[] = [];

  for (const area of IMPROVEMENT_AREAS) {
    const items = IMPROVEMENTS.filter((x) => x.area === area.id);
    const group = document.createElement("details");
    group.className = "fold-group";
    const title = document.createElement("summary");
    const rows = document.createElement("div");
    titles.push(() => (title.textContent = `${area.label}（${items.length} 個のうち ${items.filter((x) => improved(x.id)).length} 個がオン）`));
    for (const item of items) {
      const row = document.createElement("label");
      row.className = "row";
      const words = document.createElement("span");
      words.className = "row-text";
      for (const [className, text] of [["row-title", item.label], ["row-note", `いま：${item.now}`], ["row-note", item.look]]) {
        const line = document.createElement("span");
        line.className = className;
        line.textContent = text;
        words.append(line);
      }
      const input = document.createElement("input");
      input.type = "checkbox";
      input.className = "switch";
      input.id = `improvement-${item.id}`;
      input.setAttribute("role", "switch");
      input.setAttribute("aria-label", item.label);
      input.addEventListener("change", () => {
        setImprovements([...switches].filter(([, s]) => s.checked).map(([x]) => x.id));
        status.textContent = `「${item.label}」を${input.checked ? "オンにしました" : "オフにしました（いままでどおり）"}`;
      });
      switches.set(item, input);
      row.append(words, input);
      rows.append(row);
    }
    group.append(title, rows);
    list.append(group);
  }
  document.querySelector("#improvements-all")!.addEventListener("click", () => {
    setImprovements(IMPROVEMENTS.map((x) => x.id));
    status.textContent = "改善を全部オンにしました";
  });
  document.querySelector("#improvements-none")!.addEventListener("click", () => {
    setImprovements([]);
    status.textContent = "改善を全部オフにしました（いままでどおり）";
  });
  const nods = document.querySelector<HTMLElement>("#nod-counts")!;
  document.querySelector("#nod-counts-show")!.addEventListener("click", async () => {
    const counts = await invoke<[string, number][]>("hear_nods").catch(() => null);
    if (!counts) {
      nods.textContent = "回数を読めませんでした。";
      return;
    }
    nods.textContent = counts.length ? counts.map(([what, times]) => `${what} ${times} 回`).join("、") : "起動してから、相づちを打つところはまだありません。";
  });
  watchImprovements(() => {
    for (const [item, input] of switches) input.checked = improved(item.id);
    for (const show of titles) show();
    count.textContent = `${IMPROVEMENTS.length} 個のうち ${IMPROVEMENTS.filter((x) => improved(x.id)).length} 個がオンです。`;
  });
}
