// 変わったファイルから、動かすテストを選ぶ。CI（.github/workflows/）と `dev.mjs test` が同じものを使う。
// 迷うファイルは多めに動かす側に倒す。決まりは docs/development/QUALITY.md。
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// ドキュメント・画像など、アプリの動きに関わらないもの
const PLAIN = /\.(md|txt)$|^docs\/|^\.github\/ISSUE_TEMPLATE\//;
const PYTHON = process.platform === "win32" ? "py -3" : "python3";

export const jobs = {
  light: {
    name: "軽いチェック",
    when: () => true,
    local: [
      [".", 'node --test "tools/dev/tests/*.test.mjs"'],
      [".", "node tools/dev/dev.mjs record --check --worktree"],
      [".", "node tools/dev/links.mjs"],
      [".", `${PYTHON} tools/glossary-check/repo.py docs/glossary.md --base origin/main`],
      [".", `${PYTHON} tools/glossary-check/code_map.py docs/glossary.md docs/motions.md app`],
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
    // モデルは、Git LFS から取れて本物がアプリに入ったかを、Windows のビルドで見ている
    when: (f) => f.startsWith("app/src-tauri/") || /^app\/(package(-lock)?\.json|settings\.html|chrome-extension\/.*|public\/[^/]+\.png|public\/models\/.*|tests\/fixtures\/.*|src\/.*\.json)$/.test(f),
    local: [["app", "npm run build"], ["app/src-tauri", "cargo test --locked"], ["app/src-tauri", "cargo clippy --locked --all-targets -- -D warnings"]],
  },
};
// ビルドのしかたそのものを変えるときは、全部を動かす
const EVERYTHING = /^\.github\/workflows\/app-build\.yml$/;

export function plan(files) {
  const all = files.some((f) => EVERYTHING.test(f));
  const real = files.filter((f) => !PLAIN.test(f) || f === "DESIGN.md");
  return Object.fromEntries(Object.entries(jobs).map(([k, j]) => [k, k === "light" || all || real.some((f) => j.when(f))]));
}

// CI から：node tools/dev/ci-plan.mjs --base <元のコミット>（手動の実行は --all）。結果を GITHUB_OUTPUT に書く
if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) {
  const { changedFiles } = await import("./lib/sh.mjs");
  const every = process.argv.includes("--all"), files = every ? [] : changedFiles({ base: process.argv[process.argv.indexOf("--base") + 1], head: "HEAD" });
  const want = every ? Object.fromEntries(Object.keys(jobs).map((k) => [k, true])) : plan(files);
  const text = Object.entries(want).map(([k, v]) => `${k}=${v}`).join("\n");
  console.log(`変わったファイル ${files.length} 件\n${text}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${text}\n`);
}
