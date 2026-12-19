// 変わったファイルから、動かすテストを選ぶ。CI（.github/workflows/）と `dev.mjs test` が同じものを使う。
// 迷うファイルは多めに動かす側に倒す。どの検査にも当たらず、「軽いチェックで足りる」とも分かっていないファイルは、全部を動かす。
// 決まりは docs/development/QUALITY.md。
import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isRuntimeFile } from "./lib/runtime-files.mjs";

// ドキュメント・画像など、アプリの動きに関わらないもの。ただし実行に効く文書（lib/runtime-files.mjs）は除かない
const PLAIN = /\.(md|txt)$|^docs\/|^\.github\/ISSUE_TEMPLATE\//;
const plain = (f) => PLAIN.test(f) && f !== "DESIGN.md" && !isRuntimeFile(f);

// 軽いチェック（どの PR でも動く）だけで足りると分かっている場所。ここにもなく、どの検査にも当たらないファイルは「分からない」
export const LIGHT_ONLY = [
  /^docs\//, /^tools\//, /^prototypes\//, /^\.(agents|claude|codex)\//, /^[^/]+\.md$/, /^\.gitignore$/,
  /^\.github\/(ISSUE_TEMPLATE\/|pull_request_template\.md$|workflows\/(check|glossary-issue)\.yml$)/,
  /^app\/evals\//, // 評価は実際の AI が要るので、CI では動かさない（docs/evals.md）
  /^(app|server)\/[^/]+\.md$/, /^app\/src\/behavior-record\/README\.md$/, /^app\/scripts\/links\/README\.md$/,
];

export const jobs = {
  light: {
    name: "軽いチェック",
    when: () => true,
    local: [
      [".", 'node --test "tools/dev/tests/*.test.mjs"'],
      [".", "node tools/dev/dev.mjs record --check --worktree"],
      [".", "node tools/dev/links.mjs"],
      [".", "node tools/dev/supply.mjs pointers"],
      [".", "python3 tools/glossary-check/repo.py docs/glossary.md --base origin/main"],
      [".", "python3 tools/glossary-check/code_map.py docs/glossary.md docs/motions.md app"],
    ],
  },
  frontend: {
    name: "フロントエンド",
    // バックエンドと共有するファイル（messages・ui.json など）も app/src にある。Rust だけの変更では動かさない
    when: (f) => f === "DESIGN.md" || (f.startsWith("app/") && !f.startsWith("app/src-tauri/") && !f.startsWith("app/evals/")) || f === "app/src-tauri/src/messages.rs",
    local: [["app", "npm test"], ["app", "npm run build"]],
  },
  server: {
    name: "同期サーバー",
    when: (f) => f.startsWith("server/"),
    local: [["server", "npm run typecheck"]],
  },
  core: {
    name: "記憶・人格の中核（Windows）",
    when: (f) => f.startsWith("app/src-tauri/experience/"),
    local: [
      ["app/src-tauri/experience", "cargo fmt --check"],
      ["app/src-tauri/experience", "cargo test --locked --features mock-sync,codex-mock"],
      ["app/src-tauri/experience", "cargo clippy --locked --all-targets --features mock-sync,codex-mock -- -D warnings"],
    ],
  },
  windows: {
    name: "アプリ全体（Windows・インストーラー）",
    // Rust のコードが include_str! などで読む、画面側のファイルも含める（漏れは tests/plan.test.mjs が見つける）。
    // モデル（Git LFS）・外から取るもの（supply.json）は、取れたものが期待と合い、アプリに入ったかを Windows のビルドで見ている
    when: (f) => f.startsWith("app/src-tauri/") || f === ".gitattributes" || /^tools\/dev\/supply\.(mjs|json)$/.test(f) || /^app\/(package(-lock)?\.json|settings\.html|chrome-extension\/.*|public\/[^/]+\.png|public\/models\/.*|tests\/fixtures\/.*|src\/.*\.json)$/.test(f),
    local: [[".", "node tools/dev/supply.mjs models"], ["app", "npm run build"], ["app/src-tauri", "cargo test --locked"], ["app/src-tauri", "cargo clippy --locked --all-targets -- -D warnings"]],
  },
};
// CI だけが確かめ、手元の `dev.mjs test --all` では動かないもの（CI の代わりにしたときは、記録の「未検証」に書く）
export const CI_ONLY = [
  "sherpa-onnx を取り、期待の SHA-256 と合うか（supply.mjs fetch）",
  "2 つのモデルがアプリに埋め込まれ、インストーラーに入ったか（supply.mjs embedded）",
  "インストーラー（NSIS）を作れるか",
  "PR のタイトル・本文の用語と、開発記録の免除の書き方",
];
// ビルドのしかたそのものを変えるときは、全部を動かす
const EVERYTHING = /^\.github\/workflows\/app-build\.yml$/;

// 検査そのもの（何を・どう確かめるか）と、AI の権限（フック・止める条件・決まり）を決めるファイル。
// 変える PR は、AI だけでマージしない（QUALITY.md「検査を変える PR」）。
// 道具のフォルダは丸ごと入れ、外すものだけを書く（新しいファイルを足したときに漏れないように）
export const GATE_FILES = [
  /^\.github\/workflows\//, /^\.(agents|claude|codex)\//, /^\.mcp\.json$/, /^(AGENTS|CLAUDE)\.md$/,
  /^docs\/development\/(?!(README|ROADMAP|WRITING|CURRENT_STATE|FOUNDATION|ISSUE-PLAN)\.md$)/, // 外すのは、案内・書き方・過去の資料
  /^tools\/dev\/(?!map\/|tests\/(map|zukan|perf|demo))/, // 外すのは、見るだけの Issue マップ・図鑑と、測るだけのもの
  /^tools\/glossary-check\//,
];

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
