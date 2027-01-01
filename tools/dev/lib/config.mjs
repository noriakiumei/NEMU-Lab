// 開発領域・ラベルの設定（areas.json）を読む。領域を足すときは areas.json だけを直す。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const AREA_PREFIX = "領域:";

export function parseConfig(text) {
  const c = JSON.parse(text);
  const seen = new Set();
  for (const a of c.areas) {
    if (!a.key || !a.name || !/^[0-9a-f]{6}$/i.test(a.color ?? "")) throw new Error(`areas.json: ${a.key ?? "?"} の key・name・color（6 桁）を直す`);
    for (const id of [`key:${a.key}`, `name:${a.name}`]) {
      if (seen.has(id)) throw new Error(`areas.json: ${id} が重なっている`);
      seen.add(id);
    }
    a.label = AREA_PREFIX + a.name;
    a.paths ??= [];
    a.docs ??= [];
  }
  return c;
}

export const config = parseConfig(readFileSync(fileURLToPath(new URL("../areas.json", import.meta.url)), "utf8"));

/** GitHub に要るラベルの一覧 */
export const allLabels = (c = config) => [
  ...c.labels.map(({ name, color, description }) => ({ name, color, description })),
  ...c.areas.map((a) => ({ name: a.label, color: a.color, description: `開発領域：${a.name}` })),
];

/** 変わったファイルから、関係する領域を出す */
export const areasOf = (files, c = config) => c.areas.filter((a) => files.some((f) => a.paths.some((p) => f.startsWith(p))));
