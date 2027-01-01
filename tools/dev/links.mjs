// 文書の相対リンクの先があるかを見る。外の URL は見ない（つながらないだけで落ちるため）。
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { git, root } from "./lib/sh.mjs";

const top = root(), broken = [];
let count = 0;
for (const f of git(["ls-files", "--cached", "--others", "--exclude-standard", "*.md"], { cwd: top }).split("\n").filter(Boolean)) {
  if (!existsSync(join(top, f)) || /^tools\/kit\/(start\/|AGENTS\.common\.md$)/.test(f)) continue; // ひな形のリンクは、置いた先で見る
  const text = readFileSync(join(top, f), "utf8").replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  for (const [, url] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^([a-z]+:|#|\/)/i.test(url)) continue;
    count++;
    if (!existsSync(join(top, dirname(f), decodeURI(url.split("#")[0])))) broken.push(`${f} → ${url}`);
  }
}
for (const b of broken) console.log(process.env.GITHUB_ACTIONS ? `::error::リンク切れ：${b}` : `✗ ${b}`);
console.log(`文書の相対リンク ${count} 個を調べた。切れているもの ${broken.length} 個`);
if (broken.length) process.exitCode = 1;
