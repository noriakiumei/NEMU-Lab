import { mkdirSync } from "node:fs";
import { join } from "node:path";

// このリポジトリだけの設定。道具の中身（dev.mjs・hook.mjs・lib/・map/・ci-plan.mjs）は、親の study-plan が正本で、どのリポジトリでも同じ。
// 違うものは、ここと areas.json だけに書く。このファイルは親から写さない。

// 軽いチェック（どの PR でも動く）だけで足りると分かっている場所。ここにもなく、どの検査にも当たらないファイルは「分からない」
export const LIGHT_ONLY = [
  /^docs\//, /^tools\//, /^prototypes\//, /^\.(agents|claude|codex)\//, /^[^/]+\.md$/, /^\.gitignore$/,
  /^\.github\/(ISSUE_TEMPLATE\/|pull_request_template\.md$|workflows\/(check|glossary-issue|discord)\.yml$)/,
  /^app\/evals\//, // 評価は実際の AI が要るので、CI では動かさない（docs/evals.md）
  /^(app|server)\/[^/]+\.md$/, /^app\/src\/behavior-record\/README\.md$/, /^app\/scripts\/links\/README\.md$/,
];

/** .md でも、文書だけの変更とみなさないもの */
export const PLAIN_BUT_CODE = ["DESIGN.md", "app/tests/requirements.txt"];

export const jobs = {
  light: {
    name: "軽いチェック",
    when: () => true,
    local: [
      [".", 'node --test "tools/dev/tests/*.test.mjs"'],
      [".", "node tools/kit/kit.mjs check"],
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
    when: (f) => f === "DESIGN.md" || (f.startsWith("app/") && !f.startsWith("app/src-tauri/") && !f.startsWith("app/evals/")) || f === "app/src-tauri/src/messages.rs"
      || /^app\/src-tauri\/voice\/(delivery|patterns)\.py$/.test(f), // 画面のテスト（face・voice-engine）が、同じ値かを見る
    local: [["app", "npm test"], ["app", "npm run build"]],
  },
  voice: {
    name: "声のワーカー（Python）",
    // 飛ばしたテストがあれば落ちる（app/tests/run_voice.py）。CI では「フロントエンド」のジョブの中で動く
    when: (f) => /^(app\/src-tauri|tools)\/voice\//.test(f) || /^app\/tests\/([^/]+\.py|requirements\.txt)$/.test(f),
    local: [[".", "python3 app/tests/run_voice.py"]],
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
export const EVERYTHING = /^\.github\/workflows\/app-build\.yml$/;

// 検査そのもの（何を・どう確かめるか）と、AI の権限（フック・止める条件・決まり）を決めるファイル。
// 変える PR は、AI だけでマージしない（QUALITY.md「検査を変える PR」）。
// 道具のフォルダは丸ごと入れ、外すものだけを書く（新しいファイルを足したときに漏れないように）
export const GATE_FILES = [
  /^\.github\/workflows\//, /^\.(agents|claude|codex)\//, /^\.mcp\.json$/, /^(AGENTS|CLAUDE)\.md$/,
  /^docs\/development\/(?!(README|ROADMAP|WRITING|CURRENT_STATE|FOUNDATION|ISSUE-PLAN)\.md$)/, // 外すのは、案内・書き方・過去の資料
  /^tools\/dev\/(?!map\/|tests\/(map|zukan|perf|demo))/, // 外すのは、見るだけの Issue マップ・図鑑と、測るだけのもの
  /^tools\/(glossary-check|kit|discord)\//,
  /^app\/tests\/(run_voice\.py|requirements\.txt)$/, // 声のテストの合否の決まりと、外から取るもの（numpy）の期待値
];

// jobs の検査と、GitHub Actions のジョブの名前（check run の name）。core は Windows の、voice はフロントエンドのジョブの中で動く
export const CHECK_NAMES = { plan: "動かすものを選ぶ", light: "check", frontend: "フロントエンド", voice: "フロントエンド", server: "同期サーバー", windows: "Windows のインストーラー", core: "Windows のインストーラー" };
// 検査がどのワークフローで動くか（書いていないものは check.yml）。同じ名前でも、ほかのワークフローの結果は採らない
const APP_BUILD = ".github/workflows/app-build.yml";
export const CHECK_WORKFLOWS = { plan: APP_BUILD, frontend: APP_BUILD, voice: APP_BUILD, server: APP_BUILD, windows: APP_BUILD, core: APP_BUILD };
// ジョブの中のステップで動く検査。ジョブが通っていても、このステップが飛んでいれば合格にしない
export const CHECK_STEPS = { core: "記憶・人格の中核のテストと clippy", voice: "声のワーカーのテスト" };

// Git が無視するもののうち、このリポジトリだけの、ビルドで作り直せるもの。finish が worktree を片づけるときに見る。評価の結果（app/evals/runs/）は作り直せないので入れない
export const REBUILDABLE = [/^app\/src-tauri\/(gen|sherpa-dlls)\//, /^app\/src-tauri\/permissions\/autogenerated\//];

/** 記録が要る「コード」の場所 */
export const CODE = /^(app|server|tools|prototypes|\.github\/workflows|\.claude|\.codex)\//;

/** 約束ごとに、それを決めているファイル。違うファイルでも、同じ約束を 2 つの作業が変えていれば調整が要る */
export const CONTRACTS = [
  { key: "sqlite-schema", name: "SQLite のスキーマ", paths: [/^app\/src-tauri\/experience\/src\/schema[^/]*\.sql$/, /^app\/src-tauri\/experience\/src\/db\.rs$/, /^server\/migrations\//] },
  { key: "tauri-ipc", name: "Tauri の IPC", paths: [/^app\/src-tauri\/src\/lib\.rs$/, /^app\/src\/backend(-tauri|-mock)?\.ts$/, /^app\/src-tauri\/capabilities\//] },
  { key: "messages", name: "メッセージの形", paths: [/^app\/src\/messages\.ts$/, /^app\/src-tauri\/src\/messages\.rs$/] },
  { key: "sync", name: "同期のプロトコル", paths: [/^app\/src-tauri\/src\/sync\//, /^server\/src\//, /^app\/src-tauri\/experience\/src\/mock_sync\.rs$/] },
  { key: "ai-session", name: "AI のセッションの約束", paths: [/^app\/src-tauri\/experience\/src\/(session|codex_protocol|provider)\.rs$/, /^app\/src-tauri\/src\/ai\//, /^app\/src-tauri\/src\/chat\//] },
  { key: "voice-io", name: "音声の入出力", paths: [/^app\/src\/(voice|lip-sync)\.ts$/, /^app\/src-tauri\/src\/(voice\.rs|hear)/, /^app\/src-tauri\/voice\//] },
  { key: "dev-data", name: "開発 CLI のデータの形", paths: [/^tools\/dev\/lib\/(model|github|records)\.mjs$/, /^tools\/dev\/areas\.json$/] },
  { key: "claims", name: "着手の予約の形", paths: [/^tools\/dev\/lib\/claims\.mjs$/] },
  { key: "ci", name: "CI の合否の条件", paths: [/^\.github\/workflows\//, /^tools\/dev\/(ci-plan|local)\.mjs$/, /^docs\/development\/QUALITY\.md$/] },
];

export const RUNTIME_FILES = [
  // アプリが中に取り込んで読む（include_str! など）
  { path: /^app\/src-tauri\/src\/chat\/nemu-character\.md$/, why: "会話の人格（include_str! で読む）" },
  // アプリに入れて配る・画面が読む
  { path: /^app\/public\//, why: "アプリに入れて配るもの" },
  // 評価のときに AI に渡す入力
  { path: /^app\/evals\/(cases|fixtures|hidden)\//, why: "評価で AI に渡す入力" },
  // AI が毎回読む決まり・権限・フック
  { path: /^(AGENTS|CLAUDE)\.md$/, why: "AI が毎回読む決まり" },
  { path: /^docs\/development\/(WORKFLOW|CLAIMS|QUALITY|RECORDS)\.md$/, why: "AI が従う手順・権限・マージの条件" },
  { path: /^\.(agents|claude|codex)\//, why: "AI の設定・フック・Skills" },
  // CI の設定は、拡張子にかかわらず
  { path: /^\.github\/workflows\//, why: "CI の設定" },
];

/** 壊すと取り返しにくいところ。小さな変更でも「重い」にする */
export const CRITICAL = [
  [/^app\/src-tauri\/experience\/src\/(schema[^/]*\.sql|db\.rs)$|^server\/migrations\//, "保存するデータの形"],
  [/^app\/src-tauri\/(capabilities\/|src\/consent)|^app\/src\/consent/, "権限・同意"],
  [/^(app\/src-tauri\/src\/sync|server\/src)\//, "同期・外への送信"],
  [/^tools\/discord\/(discord\.mjs|channels\.json)$|^\.github\/workflows\/discord\.yml$/, "Discord への送信"],
];

/** start が最後に出す案内 */
export const GUIDE = "新しい worktree で app/ を動かすときは、はじめに app/ で npm ci。";

/** 書き込みを止める先（読むだけにする GitHub の持ち主） */
export const TEAM_OWNERS = ["OyasumiDopaTec", "p2hacks2026"];
/** 外に届く道具のうち、この場所の仕事として使ってよいもの（なければ null） */
export const ALLOWED_TOOLS = null;
/** main に直接入れてよいファイル（なければ空。すべて PR にする） */
export const DIRECT = [];

/** このリポジトリだけの操作：名前 → { help, run } */
export const COMMANDS = {
  zukan: {
    help: "zukan [--port 番号] [--no-open]   NEMU. 図鑑（動き・できること・進み具合）を、この PC だけで開く",
    async run({ opt, say, root, stateDir }) {
      say("ブラウザ版の NEMU. を作っている（1 分ほど）");
      const { serveZukan } = await import("../nemu-zukan/serve.mjs"), out = join(stateDir(), "zukan");
      mkdirSync(out, { recursive: true });
      say(`${(await serveZukan({ top: root(), out, port: Number(opt.port ?? 4176), open: !opt["no-open"] })).url}（この PC だけ。Ctrl+C で終わる）`);
    },
  },
};
