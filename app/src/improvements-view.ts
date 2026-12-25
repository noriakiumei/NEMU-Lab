// 設定の「デバッグ」の「改善の切り替え」：改善を 1 つずつオン・オフする（improvements.ts）。

import { IMPROVEMENT_AREAS, IMPROVEMENTS, improved, type Improvement, setImprovements, watchImprovements } from "./improvements";

export function setupImprovementsView(status: HTMLElement) {
  const list = document.querySelector<HTMLElement>("#improvements")!;
  const count = document.querySelector<HTMLElement>("#improvements-count")!;
  const switches = new Map<Improvement, HTMLInputElement>();

  for (const area of IMPROVEMENT_AREAS) {
    const title = document.createElement("h4");
    title.className = "improvement-area";
    title.textContent = area.label;
    const rows = document.createElement("div");
    for (const item of IMPROVEMENTS.filter((x) => x.area === area.id)) {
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
    list.append(title, rows);
  }
  document.querySelector("#improvements-all")!.addEventListener("click", () => {
    setImprovements(IMPROVEMENTS.map((x) => x.id));
    status.textContent = "改善を全部オンにしました";
  });
  document.querySelector("#improvements-none")!.addEventListener("click", () => {
    setImprovements([]);
    status.textContent = "改善を全部オフにしました（いままでどおり）";
  });
  watchImprovements(() => {
    for (const [item, input] of switches) input.checked = improved(item.id);
    count.textContent = `${IMPROVEMENTS.length} 個のうち ${IMPROVEMENTS.filter((x) => improved(x.id)).length} 個がオンです。`;
  });
}
