# local-short-reply

- 日時：2026-12-31 04:16 JST
- 作業キー：branch-feature-local-short-reply
- Issue：なし
- 領域：声・音、AI 連携、PC 操作
- AI：

<!-- 自動：ここから（dev.mjs record が書き直す。手で直さない） -->
- ブランチ：`feature/local-short-reply`
- 基準：`654fc53`（origin/main との分かれ目）
- 変わった場所：app/src-tauri（10）、app/src（2）、docs/decisions（1）（コミットしていないもの 13 件）
- 変えた共通の境目：AI のセッションの約束、音声の入出力
- 領域の仕様：docs/voice.md、docs/evals.md、docs/decisions/012-chat-with-cli.md、docs/decisions/007-press-with-ui-automation.md、docs/decisions/016-common-permission.md
- 試験（`dev.mjs test` が残したもの。動かしていないものは通ったことにしない）：
  - 軽いチェック：落ちた（`654fc53`＋コミットしていない変更、2026-12-31 04:15 JST）
  - フロントエンド：通った（`654fc53`＋コミットしていない変更、2026-12-31 04:15 JST）。そのあとに変わった：app/src-tauri/src/hear/gate/tests.rs（今の差分の証拠ではない）
  - アプリ全体（Windows・インストーラー）：落ちた（`654fc53`＋コミットしていない変更、2026-12-31 04:15 JST）
- 状態：作業中（最終保存 2026-12-31 04:16 JST）
<!-- nemu-tests: [{"job":"light","name":"軽いチェック","sha":"654fc5326890d49204e8b8c2cfab5978a95626cb","result":"failed","dirty":true},{"job":"frontend","name":"フロントエンド","sha":"654fc5326890d49204e8b8c2cfab5978a95626cb","result":"passed","dirty":true},{"job":"windows","name":"アプリ全体（Windows・インストーラー）","sha":"654fc5326890d49204e8b8c2cfab5978a95626cb","result":"failed","dirty":true}] -->
<!-- 自動：ここまで -->

## 目的


## 判断と理由


## 問題と原因


## 確かめたこと


## 未検証・未解決


## 次の再開地点

