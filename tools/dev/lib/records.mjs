// 開発記録（docs/records/）のひな形と、更新漏れのチェック。決まりは docs/development/RECORDS.md。
// CI・Claude Code と Codex のフック・手元の `dev.mjs record --check` が、同じものを使う。
// - コードが変わるのに、新しい記録がなければ落とす
// - 記録に、要る見出しと中身があるかを見る（中身の良し悪しは見ない）
// - 足した行に、PC ごとの絶対パス（文書だけ）や、認証情報の形をした文字があれば落とす
// 記録が要らない変更は、コミットメッセージか PR の本文に「開発記録：不要（理由）」と書く。形だけの記録を書かせないため。
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { git } from "./sh.mjs";

export const RECORD = /^docs\/records\/\d{4}\/\d{4}-\d{2}-\d{2}-\d{4}-[a-z0-9-]+\.md$/;
const CODE = /^(app|server|tools|prototypes|\.github\/workflows|\.claude|\.codex)\//;
const NOT_CODE = /\.(md|txt)$/;
const DOCS = /^(docs\/|AGENTS\.md$|CLAUDE\.md$)/;
export const SECTIONS = ["目的", "判断と理由", "問題と原因", "確かめたこと", "未検証・未解決", "次の再開地点"];
const WAIVER = /開発記録\s*[：:]\s*不要\s*[（(]\s*([^）)\s][^）)]*)[）)]/;
const LOCAL_PATH = /[A-Za-z]:\\+Users\\+[^\\\s`'"<%]+|\/(?:home|Users)\/(?!runner\b|claude\b|<)[a-z][\w.-]+\//;
const SECRET = /sk-[A-Za-z0-9_-]{20,}|sk_[a-f0-9]{40,}|AIza[\w-]{35}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|discord(?:app)?\.com\/api\/webhooks\/\d+|-----BEGIN [A-Z ]*PRIVATE KEY/;

const jst = (d) => new Date(d.getTime() + 9 * 36e5).toISOString();
export function template({ slug, title, issue, areas = [], ai = "", now = new Date() }) {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) throw new Error("名前は、短い英語をハイフンでつなぐ（例：chat-scroll）");
  const t = jst(now);
  const path = `docs/records/${t.slice(0, 4)}/${t.slice(0, 10)}-${t.slice(11, 13)}${t.slice(14, 16)}-${slug}.md`;
  const text = `# ${title || slug}

- 日時：${t.slice(0, 10)} ${t.slice(11, 16)} JST
- Issue：${issue ? `#${issue}` : "なし"}
- 領域：${areas.join("、")}
- AI：${ai}

${SECTIONS.map((s) => `## ${s}\n\n`).join("\n")}`;
  return { path, text };
}

export function sections(text) {
  const found = {};
  for (const part of text.replace(/\r\n/g, "\n").split(/^(?=## )/m).filter((p) => p.startsWith("## "))) {
    const [head, ...rest] = part.split("\n");
    found[head.slice(3).trim()] = rest.join("\n").replace(/<!--[\s\S]*?-->/g, "").trim();
  }
  return found;
}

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

/** 直すことの一覧を返す。空なら合格。records は { パス: 今の中身 } */
export function check({ files, added, texts, records = {} }) {
  const errors = [];
  for (const [path, lines] of Object.entries(added)) {
    for (const line of lines) {
      if (DOCS.test(path) && LOCAL_PATH.test(line)) errors.push(`${path}: PC ごとの絶対パスがある。リポジトリの中の相対パスにする：${line.trim().slice(0, 80)}`);
      if (SECRET.test(line)) errors.push(`${path}: 認証情報の形をした文字がある（値は出さない）。消してから、もう一度コミットする`);
    }
  }
  for (const f of files) if (/^docs\/records\/.+\.md$/.test(f) && f !== "docs/records/README.md" && !RECORD.test(f)) errors.push(`${f}: 記録の名前は docs/records/<年>/<年-月-日>-<時分>-<短い英語>.md にする（dev.mjs record で作る）`);
  for (const [path, text] of Object.entries(records)) {
    const s = sections(text);
    const empty = SECTIONS.filter((name) => !s[name]);
    if (empty.length) errors.push(`${path}:「${empty.join("」「")}」が空か、ない。書くことがなければ「なし」と書く`);
  }
  const code = files.filter((f) => CODE.test(f) && !NOT_CODE.test(f));
  if (code.length && !Object.keys(records).length && !waiver(texts)) {
    errors.push(`コードが変わった（${code.slice(0, 3).join("、")}${code.length > 3 ? ` ほか ${code.length - 3} 件` : ""}）のに、開発記録がない。「node tools/dev/dev.mjs record <短い英語>」で作って書く。要らない変更なら、コミットメッセージか PR の本文に「開発記録：不要（理由）」と書く`);
  }
  return errors;
}

/** worktree: コミットしていない変更と、Git に入れていない新しいファイルも見る */
export function collect({ base = "origin/main", body, worktree = false, cwd = process.cwd() } = {}) {
  const top = git(["rev-parse", "--show-toplevel"], { cwd });
  const at = { cwd: top };
  const from = git(["merge-base", base, "HEAD"], at);
  const range = worktree ? [from] : [from, "HEAD"];
  const files = git(["diff", "--name-only", ...range], at).split("\n").filter(Boolean);
  const added = addedLines(git(["diff", "-U0", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", ...range], at));
  if (worktree) {
    for (const f of git(["ls-files", "--others", "--exclude-standard"], at).split("\n").filter(Boolean)) {
      files.push(f);
      if (/\.(md|mjs|js|ts|rs|json|ya?ml|toml|py|html|css|txt)$/.test(f)) added[f] = readFileSync(join(top, f), "utf8").split("\n");
    }
  }
  const records = {};
  for (const f of files.filter((f) => RECORD.test(f))) {
    const text = worktree ? (existsSync(join(top, f)) ? readFileSync(join(top, f), "utf8") : null) : git(["show", `HEAD:${f}`], { ...at, quiet: true });
    if (text !== null) records[f] = text;
  }
  const texts = [git(["log", "--format=%B", `${from}..HEAD`], at)];
  if (body) texts.push(readFileSync(body, "utf8"));
  return { files, added, texts, records };
}

/** 新しい記録から n 件。名前が日時で始まるので、名前の順がそのまま新しさになる */
export function latest(top, n = 3) {
  const dir = join(top, "docs", "records"), list = [];
  if (!existsSync(dir)) return list;
  for (const year of readdirSync(dir).filter((y) => /^\d{4}$/.test(y)).sort().reverse()) {
    for (const f of readdirSync(join(dir, year)).filter((f) => f.endsWith(".md")).sort().reverse()) {
      const text = readFileSync(join(dir, year, f), "utf8");
      list.push({ path: `docs/records/${year}/${f}`, title: /^# (.+)/m.exec(text)?.[1].trim() ?? f, next: sections(text)["次の再開地点"] ?? "" });
      if (list.length === n) return list;
    }
  }
  return list;
}
