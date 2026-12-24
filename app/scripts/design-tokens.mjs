// DESIGN.md（リポジトリのいちばん上）の YAML から、CSS 変数のファイル src/tokens.css を作る。
// 使い方（app/ で）：npm run design（作る）、node scripts/design-tokens.mjs --check（ずれていたら落ちる。npm run build が呼ぶ）
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const source = fileURLToPath(new URL("../../DESIGN.md", import.meta.url));
const target = fileURLToPath(new URL("../src/tokens.css", import.meta.url));

const text = readFileSync(source, "utf8").replace(/\r\n/g, "\n");
const front = /^---\n([\s\S]*?)\n---\n/.exec(text);
if (!front) throw new Error("DESIGN.md の先頭に YAML（--- で囲んだところ）がない");
const tokens = parse(front[1]);

/** 昼と夜で変わる色のまとまりの名前（DESIGN.md の colors.light・colors.dark） */
const SCHEMES = ["dark", "light"];
const vars = (entries) => entries.map(([name, value]) => `  ${name}: ${value};`).join("\n");

const shared = [];
for (const [name, value] of Object.entries(tokens.colors)) {
  if (!SCHEMES.includes(name)) shared.push([`--color-${name}`, value]);
}
for (const [name, value] of Object.entries(tokens.rounded)) shared.push([`--radius-${name}`, value]);
for (const [name, value] of Object.entries(tokens.spacing)) shared.push([`--space-${name}`, value]);
for (const [name, t] of Object.entries(tokens.typography)) {
  // 文字の種類はアプリに入れた LINE Seed JP だけ。読めないときの代わりの文字は fonts.css の --font-ui が決める
  if (t.fontFamily !== "LINE Seed JP") throw new Error(`typography.${name} の fontFamily は LINE Seed JP にする`);
  shared.push([`--type-${name}`, `${t.fontWeight} ${t.fontSize}/${t.lineHeight} var(--font-ui)`]);
}
for (const [name, value] of Object.entries(tokens.elevation)) shared.push([`--shadow-${name}`, value]);
for (const [name, m] of Object.entries(tokens.motion)) {
  shared.push([`--motion-${name}`, `${m.duration} ${m.timingFunction}`]);
  shared.push([`--motion-${name}-duration`, m.duration]);
}

const scheme = (name) => vars(Object.entries(tokens.colors[name]).map(([k, v]) => [`--color-${k}`, v]));
const css = `/* DESIGN.md の YAML から作ったファイル。手で書きかえない。値を変えるときは DESIGN.md を変えて、app/ で npm run design */
:root {
${vars(shared)}
}

/* 夜（暗いシート）。昼か夜かは theme.ts が <html data-scheme> に書く。書く前は夜 */
:root,
:root[data-scheme="dark"] {
  color-scheme: dark;
${scheme("dark")}
}

/* 昼（明るいシート） */
:root[data-scheme="light"] {
  color-scheme: light;
${scheme("light")}
}
`;

if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(target, "utf8").replace(/\r\n/g, "\n");
  } catch {}
  if (current !== css) {
    console.error("src/tokens.css が DESIGN.md と合っていない。app/ で npm run design を実行して、両方をコミットする");
    process.exit(1);
  }
} else {
  writeFileSync(target, css);
  console.log("src/tokens.css を作った");
}
