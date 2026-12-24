// 変わったファイルから、動かすテストを選ぶ。CI（.github/workflows/）と `dev.mjs test` が同じものを使う。
// 迷うファイルは多めに動かす側に倒す。どの検査にも当たらず、「軽いチェックで足りる」とも分かっていないファイルは、全部を動かす。
// 決まりは docs/development/QUALITY.md。検査の一覧など、リポジトリごとに違うものは local.mjs。
import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { CI_ONLY, EVERYTHING, GATE_FILES, LIGHT_ONLY, PLAIN_BUT_CODE, jobs } from "./local.mjs";
import { isRuntimeFile } from "./lib/runtime-files.mjs";

export { CI_ONLY, GATE_FILES, LIGHT_ONLY, jobs };

// ドキュメント・画像など、アプリの動きに関わらないもの。ただし実行に効く文書（lib/runtime-files.mjs）は除かない
const PLAIN = /\.(md|txt)$|^docs\/|^\.github\/ISSUE_TEMPLATE\//;
const plain = (f) => PLAIN.test(f) && !PLAIN_BUT_CODE.includes(f) && !isRuntimeFile(f);

const all = () => Object.fromEntries(Object.keys(jobs).map((k) => [k, true]));

/** 1 つ 1 つのファイルが、どの検査に当たるか。files が null（比べる元が分からない）なら、全部 */
export function classify(files) {
  if (files === null || files === undefined) return { want: all(), unknown: [], everything: [], reason: "変わったファイルが分からない（比べる元を読めない）" };
  const everything = files.filter((f) => EVERYTHING.test(f)), unknown = [], want = { light: true };
  for (const f of files) {
    if (plain(f)) continue;
    const hit = Object.keys(jobs).filter((k) => k !== "light" && jobs[k].when(f));
    for (const k of hit) want[k] = true;
    if (!hit.length && !EVERYTHING.test(f) && !LIGHT_ONLY.some((r) => r.test(f))) unknown.push(f);
  }
  if (everything.length || unknown.length) return { want: all(), unknown, everything, reason: everything.length ? "ビルドのしかたが変わった" : "どの検査に当たるか分からないファイルがある" };
  return { want: Object.fromEntries(Object.keys(jobs).map((k) => [k, !!want[k]])), unknown, everything, reason: null };
}

export const plan = (files) => classify(files).want;

/** 2 つの判定の和。片方でも動かすものは動かす（PR の側で選び方を弱めても、main の選び方より少なくならない） */
export function union(a, b) {
  return Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, !!a[k] || !!b[k]]));
}

/** 「名前=true/false」の行を読む。1 つも読めなければ null */
export function parseOutput(text) {
  const out = {};
  for (const [, k, v] of (text ?? "").matchAll(/^(\w+)=(true|false)\s*$/gm)) out[k] = v === "true";
  return Object.keys(out).length ? out : null;
}

// CI から：node tools/dev/ci-plan.mjs --base <元のコミット> [--also <main の ci-plan.mjs>]（手動の実行は --all）。結果を GITHUB_OUTPUT に書く
if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) {
  const { changedFiles } = await import("./lib/sh.mjs");
  const arg = (k) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : null);
  const every = process.argv.includes("--all"), base = arg("--base");
  const files = every ? [] : base ? changedFiles({ base, head: "HEAD" }) : null;
  const c = every ? { want: all(), unknown: [], everything: [], reason: "手で全部を選んだ" } : classify(files);
  let want = c.want;
  const notes = [];
  if (c.reason) notes.push(`全部を動かす：${c.reason}`);
  for (const f of c.unknown.slice(0, 20)) notes.push(`  分からないファイル：${f}`);
  const also = arg("--also");
  if (also && !every) {
    // main の選び方でも選び、和を取る。main の側が動かせない・読めないときは、全部を動かす
    const r = spawnSync(process.execPath, [also, "--base", base], { encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: "" } });
    const other = r.status === 0 ? parseOutput(r.stdout) : null;
    if (!other) { want = all(); notes.push(`全部を動かす：main の選び方を動かせなかった（${(r.stderr || r.error?.message || "出力なし").trim().slice(0, 200)}）`); }
    else {
      const more = Object.keys(other).filter((k) => other[k] && !want[k]);
      if (more.length) notes.push(`main の選び方で足したもの：${more.join("、")}`);
      want = union(want, other);
      for (const k of Object.keys(want)) if (!(k in jobs)) delete want[k];
    }
  }
  const text = Object.entries(want).map(([k, v]) => `${k}=${v}`).join("\n");
  console.log(`変わったファイル ${files?.length ?? "不明"} 件\n${notes.length ? `${notes.join("\n")}\n` : ""}${text}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${text}\n`);
}
