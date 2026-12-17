// 開発記録の更新漏れを見つける。CI（.github/workflows/dev-record.yml）と Claude Code のフック（hook.mjs）から使う。
// - コード（app/・server/・tools/・.github/workflows/ など）が変わるのに docs/architecture-v2/PROGRESS.md に新しい記録がなければ落とす
// - 新しい記録に、日時（JST）と必要な項目があるかを見る（中身の良し悪しは見ない）
// - 足した行に、PC ごとの絶対パスや認証情報の形をした文字があれば落とす
// 記録が要らない変更（誤字の直しなど）は、コミットメッセージか PR の本文に「開発記録：不要（理由）」と書く。形だけの記録を書かせないため。
//
// 使い方: node tools/dev-record/check.mjs --base origin/main [--body <PR の本文のファイル>] [--worktree]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const PROGRESS = "docs/architecture-v2/PROGRESS.md";
const CODE = /^(app|server|tools|prototypes|\.github\/workflows|\.claude)\//;
const NOT_CODE = /\.(md|txt)$/;
const DOCS = /^(docs\/|AGENTS\.md$|CLAUDE\.md$)/;
/** 記録の 1 件に要る項目。見出しでも太字でも表でもよい */
export const FIELDS = ["目的", "変更", "テスト", "未検証", "次"];
const WAIVER = /開発記録\s*[：:]\s*不要\s*[（(]\s*([^）)\s][^）)]*)[）)]/;
const WHEN = /20\d\d-\d\d-\d\d[^\n]{0,12}\d\d:\d\d\s*JST/;
const LOCAL_PATH = /[A-Za-z]:\\+Users\\+[^\\\s`'"<%]+|\/(?:home|Users)\/(?!runner\b|claude\b|<)[a-z][\w.-]+\//;
const SECRET = /sk-[A-Za-z0-9_-]{20,}|sk_[a-f0-9]{40,}|AIza[\w-]{35}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|discord(?:app)?\.com\/api\/webhooks\/\d+|-----BEGIN [A-Z ]*PRIVATE KEY/;

export function waiver(texts) {
  for (const text of texts) {
    // ひな形の説明（コメント）に書いた例は、理由として数えない
    const hit = WAIVER.exec(text.replace(/<!--[\s\S]*?-->/g, ""));
    if (hit) return hit[1].trim();
  }
  return null;
}

/** git diff -U0 から { ファイル: 足した行[] } を作る */
export function addedLines(diff) {
  const added = {};
  let path = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) path = line.startsWith("+++ b/") ? line.slice(6).trim() : null;
    else if (path && line.startsWith("+")) (added[path] ??= []).push(line.slice(1));
  }
  return added;
}

/** 直すこと（エラーの文）の一覧を返す。空なら合格 */
export function check({ files, added, texts }) {
  const errors = [];
  for (const [path, lines] of Object.entries(added)) {
    for (const line of lines) {
      if (DOCS.test(path) && LOCAL_PATH.test(line)) errors.push(`${path}: PC ごとの絶対パスがある。リポジトリの中の相対パスにする：${line.trim().slice(0, 80)}`);
      if (SECRET.test(line)) errors.push(`${path}: 認証情報の形をした文字がある（値は出さない）。消してから、もう一度コミットする`);
    }
  }
  const code = files.filter((f) => CODE.test(f) && !NOT_CODE.test(f));
  if (!code.length || waiver(texts)) return errors;
  const record = (added[PROGRESS] ?? []).join("\n");
  if (!record.trim()) {
    errors.push(`コードが変わった（${code.slice(0, 3).join("、")}${code.length > 3 ? ` ほか ${code.length - 3} 件` : ""}）のに、${PROGRESS} に記録がない。先頭に 1 件足す。記録が要らない変更なら、コミットメッセージか PR の本文に「開発記録：不要（理由）」と書く`);
    return errors;
  }
  if (!WHEN.test(record)) errors.push(`${PROGRESS}: 新しい記録に日時がない（例：2026-12-17 14:30 JST）`);
  const missing = FIELDS.filter((f) => !record.includes(f));
  if (missing.length) errors.push(`${PROGRESS}: 新しい記録に「${missing.join("」「")}」がない（ひな形は AGENTS.md の「開発記録」）`);
  return errors;
}

const git = (...args) => execFileSync("git", ["-c", "core.quotepath=off", ...args], { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] });

export function collect({ base, body, worktree = false }) {
  const from = git("merge-base", base, "HEAD").trim();
  const range = worktree ? [from] : [from, "HEAD"];
  const files = git("diff", "--name-only", ...range).split("\n").filter(Boolean);
  const added = addedLines(git("diff", "-U0", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", ...range));
  const texts = [git("log", "--format=%B", `${from}..HEAD`)];
  if (body) texts.push(readFileSync(body, "utf8"));
  return { files, added, texts };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
  const input = collect({ base: arg("--base") ?? "origin/main", body: arg("--body"), worktree: process.argv.includes("--worktree") });
  const errors = check(input);
  for (const e of errors) console.log(process.env.GITHUB_ACTIONS ? `::error::${e}` : `✗ ${e}`);
  const why = waiver(input.texts);
  if (!errors.length) console.log(why ? `開発記録のチェック：記録は不要とされている（${why}）` : "開発記録のチェック：問題なし");
  process.exit(errors.length ? 1 : 0);
}
