// Skills の正本は .agents/skills/（Codex が読む場所）。Claude Code は .claude/skills/ を読むので、同じ中身の写しを置く。
// 写しは dev.mjs skills が作る。ずれは skills.test.mjs が見つける（Windows では Git のリンクが使えないことがあるので、リンクにしない）。
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const SOURCE = ".agents/skills", COPY = ".claude/skills";
const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
export const list = (top, dir = SOURCE) => existsSync(join(top, dir)) ? readdirSync(join(top, dir), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [];

/** 正本と写しのずれ：[{ name, why }] */
export function drift(top) {
  const a = list(top), b = list(top, COPY);
  return [
    ...a.filter((n) => !b.includes(n) || read(join(top, SOURCE, n, "SKILL.md")) !== read(join(top, COPY, n, "SKILL.md"))).map((name) => ({ name, why: b.includes(name) ? "中身が違う" : "写しがない" })),
    ...b.filter((n) => !a.includes(n)).map((name) => ({ name, why: "正本がない" })),
  ];
}
/** 正本を写す。正本のない写しは消さない（人が手元に置いたものかもしれない。知らせるだけ） */
export function sync(top) {
  const changed = drift(top);
  for (const { name, why } of changed) {
    if (why === "正本がない") continue;
    const to = join(top, COPY, name, "SKILL.md");
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, read(join(top, SOURCE, name, "SKILL.md")));
  }
  return changed;
}
/** SKILL.md の頭（--- で囲んだところ）の「名前: 値」 */
export function front(text) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text.replace(/\r\n/g, "\n"));
  return m ? Object.fromEntries(m[1].split("\n").map((l) => /^([\w-]+):\s*(.*)$/.exec(l)).filter(Boolean).map(([, k, v]) => [k, v])) : null;
}
