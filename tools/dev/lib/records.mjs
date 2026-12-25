// 開発記録（docs/records/）のひな形・自動で入れる事実・更新漏れのチェック。決まりは docs/development/RECORDS.md。
// CI・Claude Code と Codex のフック・手元の `dev.mjs record --check` が、同じものを使う。
// - コードが変わるのに、この作業の記録がなければ落とす。実行に効く文書（runtime-files.mjs）もコードとして数える
// - 記録に、要る見出しと中身があるかを見る（中身の良し悪しは見ない）
// - 足した行に、PC ごとの絶対パス（文書だけ）や、認証情報の形をした文字があれば落とす
// - 「開発記録：不要（理由）」は、コミットに書けばそのコミットの変更だけ、PR の本文に書いても、記録の要る変更には効かない（あとから足したコードまで免除しないように）
// 事実（Issue・ブランチ・基準・試験と SHA）は、道具が「自動」の欄に入れる。判断・原因・未検証・再開地点は AI が書く。
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { git } from "./sh.mjs";
import { CODE } from "../local.mjs";
import { isRuntimeFile } from "./runtime-files.mjs";

export const RECORD = /^docs\/records\/\d{4}\/\d{4}-\d{2}-\d{2}-\d{4}-[a-z0-9-]+\.md$/;
const NOT_CODE = /\.(md|txt)$/;
const DOCS = /^(docs\/|AGENTS\.md$|CLAUDE\.md$)/;
export const SECTIONS = ["目的", "判断と理由", "問題と原因", "確かめたこと", "未検証・未解決", "次の再開地点"];
const WAIVER = /開発記録\s*[：:]\s*不要\s*[（(]\s*([^）)\s][^）)]*)[）)]/;
const NAME = "[A-Za-z0-9\\u3040-\\u30ff\\u3400-\\u9fff][\\w.$\\u3040-\\u30ff\\u3400-\\u9fff-]*", END = "\\s\\x60'\"<>|（）「」、。";
/**
 * PC ごとの場所。Windows の利用者のフォルダ（区切りは \ と /）、C のほかのドライブ、ネットワークの場所、/home・/Users。
 * 数えないもの：C:\\Program Files など、どの PC でも同じ場所。<名前>・…・$USER のような説明の書き方。URL の中。
 * // で始まるネットワークの場所と、区切りが \\\\ のネットワークの場所の一部は、URL・コメント・文字列の書き方と見分けられないので見ない
 */
export const LOCAL_PATH = new RegExp([
  String.raw`(?<!https?:\/\/\S*)[A-Za-z]:[\\/]+Users[\\/]+(?!(?:Public|Default)\b|[<%{$*…])(?:[\w.-]+(?: [\w.-]+){1,2}(?=[\\/])|[^\\/${END}]+)`,
  String.raw`(?<![A-Za-z0-9])[ABD-Zabd-z]:[\\/]+(?![\\/<%{$*…])(?:[^${END}]| (?=[\w. -]{1,40}[\\/]))+`,
  String.raw`(?<![\\\w.%})>\]])(?:\\\\${NAME}\\(?!\\)|\\{4}${NAME}\\\\(?!\\))${NAME}[^${END}]*`,
  String.raw`(?<!https?:\/\/\S*)(?<![\w.})~-])(?:\/(?:mnt\/)?[A-Za-z])?\/(?:home|Users)\/(?!(?:runner|claude)\b)[A-Za-z][\w.-]*(?=[/${END}:,;)]|$)`,
].join("|"));
export const SECRET = /(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{20,}|sk_[a-f0-9]{40,}|xox[a-z]-[A-Za-z0-9%-]{10,}|xapp-\d-[A-Za-z0-9-]{10,}|gl(?:pat|dt|rt|ptt|cbt|agent|soat|ft|imt|oas)-[\w-]{20,})|AIza[\w-]{35}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|discord(?:app)?\.com\/api\/webhooks\/\d+|hooks\.slack\.com\/(?:services|workflows|triggers)\/\w+|-----BEGIN [A-Z ]*PRIVATE KEY/;
/** GitHub に載せる本文（PR・Issue・コメント）にある、PC ごとの場所と認証情報の形 */
export const bodyErrors = (body) => [
  ...(LOCAL_PATH.test(body) ? ["PR の本文に、PC ごとの絶対パスがある。リポジトリの中の相対パスにする"] : []),
  ...(SECRET.test(body) ? ["PR の本文に、認証情報の形をした文字がある（値は出さない）。消したうえで、その認証情報を無効にする"] : []),
];
export const AUTO_START = "<!-- 自動：ここから（dev.mjs record が書き直す。手で直さない） -->";
export const AUTO_END = "<!-- 自動：ここまで -->";

/** 記録が要る変更か。コードのフォルダの .md・.txt は除くが、実行に効くものは数える */
export const needsRecord = (f) => !RECORD.test(f) && ((CODE.test(f) && !NOT_CODE.test(f)) || isRuntimeFile(f));

export const issueOfBranch = (branch = "") => { const n = /^[\w-]+\/(\d+)(?:-|$)/.exec(branch ?? "")?.[1]; return n ? Number(n) : null; };
/** 作業キー。Issue があれば issue-<番号>、なければブランチの名前から。main・切り離された HEAD では null */
export function workKey({ issue, branch } = {}) {
  if (issue) return `issue-${Number(issue)}`;
  if (!branch || branch === "main" || branch === "HEAD") return null;
  return `branch-${branch.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
}

const jst = (d) => new Date(d.getTime() + 9 * 36e5).toISOString();
export const jstText = (iso) => (iso ? `${jst(new Date(iso)).slice(0, 16).replace("T", " ")} JST` : "不明");

/** 記録のファイル名。Issue の番号か、作業キーの短いハッシュを入れて、同じ時刻・同じ短い名前でもぶつからないようにする */
export function recordName({ slug = "", issue, key, now = new Date() }) {
  if (slug && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) throw new Error("名前は、短い英語をハイフンでつなぐ（例：chat-scroll）");
  let name = slug;
  if (issue) name = slug.startsWith(`${issue}-`) || slug === String(issue) ? slug : [issue, slug].filter(Boolean).join("-");
  else if (key) name = `${slug || "work"}-${createHash("sha256").update(key).digest("hex").slice(0, 4)}`;
  if (!name) throw new Error("名前は、短い英語をハイフンでつなぐ（例：chat-scroll）");
  const t = jst(now);
  return `docs/records/${t.slice(0, 4)}/${t.slice(0, 10)}-${t.slice(11, 13)}${t.slice(14, 16)}-${name}.md`;
}

export function template({ slug, title, issue, key, areas = [], ai = "", now = new Date(), auto = "" }) {
  const path = recordName({ slug, issue, key, now });
  const t = jst(now);
  const text = `# ${title || slug || (issue ? `#${issue} の作業` : "作業")}

- 日時：${t.slice(0, 10)} ${t.slice(11, 16)} JST
${key ? `- 作業キー：${key}\n` : ""}- Issue：${issue ? `#${issue}` : "なし"}
- 領域：${areas.join("、")}
- AI：${ai}
${auto ? `\n${auto}\n` : ""}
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

/** 記録の頭の「- 名前：値」 */
export function field(text, name) {
  return new RegExp(`^- ${name}[：:]\\s*(.*)$`, "m").exec(text.replace(/\r\n/g, "\n").split(/^## /m)[0])?.[1].trim() ?? null;
}
/** この作業の記録か。作業キーがあればそれで、前の形の記録（作業キーなし）は Issue の番号で見る */
export function belongsTo(text, { key, issue }) {
  const k = field(text, "作業キー");
  if (k) return k === key;
  return !!issue && new RegExp(`#${issue}(?!\\d)`).test(field(text, "Issue") ?? "");
}

/** 自動の欄を入れ替える。なければ最初の見出しの前に入れる。ほかのところは変えない */
export function applyAuto(text, block) {
  const body = `${AUTO_START}\n${block.trim()}\n${AUTO_END}`;
  const s = text.indexOf(AUTO_START), e = text.indexOf(AUTO_END);
  if (s >= 0 && e > s) return text.slice(0, s) + body + text.slice(e + AUTO_END.length);
  const at = text.search(/^## /m);
  return at < 0 ? `${text.trimEnd()}\n\n${body}\n` : `${text.slice(0, at)}${body}\n\n${text.slice(at)}`;
}
/** 自動の欄に入れた試験（機械が読む形） */
export function autoTests(text) {
  const m = /<!-- nemu-tests: (\[.*?\]) -->/.exec(text);
  try { return m ? JSON.parse(m[1]) : []; } catch { return []; }
}

export function waiver(texts) {
  for (const text of texts) {
    // ひな形の説明（コメント）に書いた例は、理由として数えない
    const hit = WAIVER.exec(String(text ?? "").replace(/<!--[\s\S]*?-->/g, ""));
    if (hit) return hit[1].trim();
  }
  return null;
}

/** 免除の効くファイル：免除のあるコミットだけが変えたもの。免除のないコミット・コミットしていない変更が触ったものは外す */
export function waivedFiles(commits = [], uncommitted = []) {
  const yes = new Set(), no = new Set(uncommitted);
  for (const c of commits) for (const f of c.files) (waiver([c.message]) ? yes : no).add(f);
  return new Set([...yes].filter((f) => !no.has(f)));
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

/**
 * 直すことの一覧を返す。空なら合格。
 * records：{ パス: 今の中身 }。commits：[{ sha, message, files }]（マージのコミットは除く）。body：PR の本文。
 * uncommitted：コミットしていない変更。issue：このブランチの Issue（あれば、その記録があるかも見る）。
 * gone：消した（名前を変えた）ファイル。移動は、前と後の両方の名前で数える（記録の要る場所から出しても、記録が要る）。
 */
export function check({ files, added, records = {}, commits = [], body = "", uncommitted = [], gone = [], issue = null }) {
  const errors = [];
  errors.push(...bodyErrors(body));
  for (const [path, lines] of Object.entries(added)) {
    for (const line of lines) {
      if (DOCS.test(path) && LOCAL_PATH.test(line)) errors.push(`${path}: PC ごとの絶対パスがある。リポジトリの中の相対パスにする：${line.trim().slice(0, 80)}`);
      if (SECRET.test(line)) errors.push(`${path}: 認証情報の形をした文字がある（値は出さない）。消してから、もう一度コミットする`);
    }
  }
  for (const f of files) if (!gone.includes(f) && /^docs\/records\/.+\.md$/.test(f) && f !== "docs/records/README.md" && !RECORD.test(f)) errors.push(`${f}: 記録の名前は docs/records/<年>/<年-月-日>-<時分>-<短い英語>.md にする（dev.mjs record で作る）`);
  for (const [path, text] of Object.entries(records)) {
    const s = sections(text);
    const empty = SECTIONS.filter((name) => !s[name]);
    if (empty.length) errors.push(`${path}:「${empty.join("」「")}」が空か、ない。書くことがなければ「なし」と書く`);
  }
  const code = files.filter(needsRecord);
  if (code.length && !Object.keys(records).length) {
    const waived = waivedFiles(commits, uncommitted), left = code.filter((f) => !waived.has(f));
    const some = code.length - left.length;
    if (left.length) errors.push(`コードが変わった（${left.slice(0, 3).join("、")}${left.length > 3 ? ` ほか ${left.length - 3} 件` : ""}）のに、開発記録がない。「node tools/dev/dev.mjs record <短い英語>」で作って書く。要らない変更なら、そのコミットのメッセージに「開発記録：不要（理由）」と書く${waiver([body]) ? "（PR の本文の免除は、記録の要る変更には効かない）" : ""}${some ? `（コミットの免除は、そのコミットが変えたファイルだけに効く。免除されたのは ${some} 件）` : ""}`);
  }
  if (issue && code.length && Object.keys(records).length && !Object.values(records).some((t) => belongsTo(t, { key: workKey({ issue }), issue }))) {
    errors.push(`このブランチは #${issue} の作業なのに、#${issue} の記録がない（入っている記録：${Object.keys(records).join("、")}）。「dev.mjs record」で、この作業の記録を作るか続きを書く`);
  }
  return errors;
}

/** 止めはしないが知らせること：記録に書いた試験のあとに、コードが変わった */
export function warnings({ records = {}, staleTests = {} }) {
  const out = [];
  for (const path of Object.keys(records)) for (const t of staleTests[path] ?? []) {
    out.push(`${path}: 「${t.name}」は \`${t.sha.slice(0, 7)}\` で通したが、そのあとに変わった（${t.files.slice(0, 3).join("、")}${t.files.length > 3 ? ` ほか ${t.files.length - 3} 件` : ""}）。今の差分の証拠にはしない。もう一度動かすか、「未検証」に書く`);
  }
  return out;
}

const commitLog = (from, at) => {
  const out = git(["log", "--no-merges", "--format=%x1e%H%x1f%B%x1f", "--name-only", "--no-renames", `${from}..HEAD`], at) ?? "";
  return out.split("\x1e").filter((x) => x.trim()).map((chunk) => {
    const [sha, message, names = ""] = chunk.split("\x1f");
    return { sha: sha.trim(), message, files: names.split("\n").map((s) => s.trim()).filter(Boolean) };
  });
};

/** worktree: コミットしていない変更と、Git に入れていない新しいファイルも見る */
export function collect({ base = "origin/main", body, worktree = false, cwd = process.cwd(), branch } = {}) {
  const top = git(["rev-parse", "--show-toplevel"], { cwd });
  const at = { cwd: top };
  const from = git(["merge-base", base, "HEAD"], at);
  const range = worktree ? [from] : [from, "HEAD"];
  const files = git(["diff", "--name-only", "--no-renames", ...range], at).split("\n").filter(Boolean);
  const gone = git(["diff", "--name-only", "--no-renames", "--diff-filter=D", ...range], at).split("\n").filter(Boolean);
  const added = addedLines(git(["diff", "-U0", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", ...range], at));
  const uncommitted = [];
  if (worktree) {
    uncommitted.push(...git(["diff", "--name-only", "--no-renames", "HEAD"], at).split("\n").filter(Boolean));
    for (const f of git(["ls-files", "--others", "--exclude-standard"], at).split("\n").filter(Boolean)) {
      files.push(f);
      uncommitted.push(f);
      if (/\.(md|mjs|js|ts|rs|json|ya?ml|toml|py|html|css|txt)$/.test(f)) added[f] = readFileSync(join(top, f), "utf8").split("\n");
    }
  }
  const records = {};
  for (const f of files.filter((f) => RECORD.test(f))) {
    const text = worktree ? (existsSync(join(top, f)) ? readFileSync(join(top, f), "utf8") : null) : git(["show", `HEAD:${f}`], { ...at, quiet: true });
    if (text !== null) records[f] = text;
  }
  const commits = commitLog(from, at);
  // 記録に書いた試験の SHA から今までに、コードが変わったか
  const staleTests = {};
  for (const [path, text] of Object.entries(records)) {
    for (const t of autoTests(text).filter((t) => t.result === "passed" && /^[0-9a-f]{7,40}$/.test(t.sha ?? ""))) {
      const since = git(["diff", "--name-only", "--no-renames", t.sha, ...(worktree ? [] : ["HEAD"])], { ...at, quiet: true });
      const changed = since === null ? ["（その SHA が見つからない）"] : [...since.split("\n"), ...(worktree ? uncommitted : [])].filter((f) => f && needsRecord(f));
      if (changed.length) (staleTests[path] ??= []).push({ ...t, files: [...new Set(changed)] });
    }
  }
  // CI は切り離された HEAD なので、ブランチの名前は GITHUB_HEAD_REF から読む
  const head = branch ?? (git(["branch", "--show-current"], { ...at, quiet: true }) || process.env.GITHUB_HEAD_REF || "");
  return { files, added, records, commits, body: body ? readFileSync(body, "utf8") : "", uncommitted, issue: issueOfBranch(head), staleTests, gone };
}

/** この作業の記録を探す。files：このブランチで変わったファイル。まずブランチの中、なければ main にある同じ作業の記録（参考） */
export function findRecords({ top, key, issue, files = [] }) {
  const read = (f) => { try { return readFileSync(join(top, f), "utf8"); } catch { return null; } };
  const mine = files.filter((f) => RECORD.test(f)).sort().filter((f) => { const t = read(f); return t !== null && belongsTo(t, { key, issue }); });
  const earlier = [];
  if (issue) {
    const dir = join(top, "docs", "records");
    for (const year of existsSync(dir) ? readdirSync(dir).filter((y) => /^\d{4}$/.test(y)) : []) for (const f of readdirSync(join(dir, year))) {
      const path = `docs/records/${year}/${f}`;
      if (!mine.includes(path) && RECORD.test(path) && belongsTo(read(path) ?? "", { key, issue })) earlier.push(path);
    }
  }
  return { mine, earlier: earlier.sort() };
}

/** 新しい記録から n 件。名前が日時で始まるので、名前の順がそのまま新しさになる */
export function latest(top, n = 3) {
  const dir = join(top, "docs", "records"), list = [];
  if (!existsSync(dir)) return list;
  for (const year of readdirSync(dir).filter((y) => /^\d{4}$/.test(y)).sort().reverse()) {
    for (const f of readdirSync(join(dir, year)).filter((f) => f.endsWith(".md")).sort().reverse()) {
      const text = readFileSync(join(dir, year, f), "utf8");
      list.push({ path: `docs/records/${year}/${f}`, title: /^# (.+)/m.exec(text)?.[1].trim() ?? f, next: sections(text)["次の再開地点"] ?? "", key: field(text, "作業キー"), issue: field(text, "Issue") });
      if (list.length === n) return list;
    }
  }
  return list;
}
