// 「実行に効く文書」の一覧。拡張子が .md・.txt でも、アプリ・AI・CI が読んで動きが変わるものは「コード」として数える。
// 記録の検査（records.mjs）と、テストの選び方（ci-plan.mjs。INF-006、#38）が使う。一覧はここ 1 か所だけに置く。
// 漏れは tests/runtime-files.test.mjs が見つける（include_str! などで読まれる .md・.txt が、ここに入っているか）。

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

/** 実行に効くファイルなら、その理由。違えば null */
export const runtimeReason = (file) => RUNTIME_FILES.find((r) => r.path.test(file))?.why ?? null;
export const isRuntimeFile = (file) => runtimeReason(file) !== null;
