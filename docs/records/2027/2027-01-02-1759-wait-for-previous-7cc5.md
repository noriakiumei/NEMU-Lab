# wait-for-previous

- 日時：2027-01-02 17:59 JST
- 作業キー：branch-feature-wait-for-previous
- Issue：なし
- 領域：声・音、AI 連携
- AI：

<!-- 自動：ここから（dev.mjs record が書き直す。手で直さない） -->
- ブランチ：`feature/wait-for-previous`
- 基準：`f0dddf0`（origin/main との分かれ目）
- 変わった場所：app/src-tauri（5）、docs（1）、docs/decisions（1）（コミットしていないもの 7 件）
- 変えた共通の境目：AI のセッションの約束、音声の入出力
- 領域の仕様：docs/voice.md、docs/evals.md、docs/decisions/012-chat-with-cli.md
- 試験（`dev.mjs test` が残したもの。動かしていないものは通ったことにしない）：
  - 軽いチェック：落ちた（`f0dddf0`＋コミットしていない変更、2027-01-02 17:51 JST）
  - アプリ全体（Windows・インストーラー）：落ちた（`f0dddf0`＋コミットしていない変更、2027-01-02 17:51 JST）
- 状態：作業中（最終保存 2027-01-02 17:59 JST）
<!-- nemu-tests: [{"job":"light","name":"軽いチェック","sha":"f0dddf06348801115c4c75edc3a70ca555e69c61","result":"failed","dirty":true},{"job":"windows","name":"アプリ全体（Windows・インストーラー）","sha":"f0dddf06348801115c4c75edc3a70ca555e69c61","result":"failed","dirty":true}] -->
<!-- 自動：ここまで -->

## 目的


## 判断と理由


## 問題と原因


## 確かめたこと


## 未検証・未解決


## 次の再開地点

