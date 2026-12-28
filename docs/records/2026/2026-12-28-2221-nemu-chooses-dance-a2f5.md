# 踊る・乗る・やめる・断るを、ネムが会話の中で決める

- 日時：2026-12-28 22:21 JST
- 作業キー：branch-feature-nemu-chooses-dance
- Issue：#311
- 領域：人格・記憶、声・音、AI 連携、3D・動き、セキュリティ
- AI：claude

<!-- 自動：ここから（dev.mjs record が書き直す。手で直さない） -->
- ブランチ：`feature/nemu-chooses-dance`
- 基準：`b7772a6`（origin/main との分かれ目）
- 変わった場所：app（1）、app/src-tauri（12）、app/src（6）、app/tests（3）、docs/decisions（1）、docs（1）（コミットしていないもの 24 件）
- 変えた共通の境目：Tauri の IPC、AI のセッションの約束、音声の入出力、メッセージの形
- 領域の仕様：docs/architecture-v2/README.md、docs/voice.md、docs/evals.md、docs/decisions/012-chat-with-cli.md、docs/motions.md、app/src/behavior-record/README.md、docs/decisions/037-ai-consent-and-copilot-key.md
- 試験（`dev.mjs test` が残したもの。動かしていないものは通ったことにしない）：
  - 軽いチェック：落ちた（`b7772a6`＋コミットしていない変更、2026-12-28 22:20 JST）
  - フロントエンド：通った（`b7772a6`＋コミットしていない変更、2026-12-28 22:20 JST）。そのあとに変わった：app/src-tauri/src/will/body.rs、app/tests/dance-choice.test.mjs（今の差分の証拠ではない）
  - アプリ全体（Windows・インストーラー）：落ちた（`b7772a6`＋コミットしていない変更、2026-12-28 22:20 JST）
- 状態：作業中（最終保存 2026-12-28 22:21 JST）
<!-- nemu-tests: [{"job":"light","name":"軽いチェック","sha":"b7772a65f98f45f20acd130b1711b52d48bdaee5","result":"failed","dirty":true},{"job":"frontend","name":"フロントエンド","sha":"b7772a65f98f45f20acd130b1711b52d48bdaee5","result":"passed","dirty":true},{"job":"windows","name":"アプリ全体（Windows・インストーラー）","sha":"b7772a65f98f45f20acd130b1711b52d48bdaee5","result":"failed","dirty":true}] -->
<!-- 自動：ここまで -->

## 目的

ネムが自分の体のことを知り、踊る・曲に乗る・やめる・断るを、会話の中で自分で決められるようにする（#311 の 1 段め）。

## 判断と理由

- 決定 093 に書いた。頭脳は「何をするか」だけ、体は「いつ・どう動くか」を決める
- 「やめて」は、頭脳の道具を待たずにアプリが止める。頭脳が道具を使わなくても止まるようにするため
- 鼻歌（2 段め・3 段め）は、この変更に入れない

## 問題と原因

- 「曲に乗るのもうやめて」を聞き逃した。間のことばの「も」を「もう」より先に取っていた。試験で見つけて直した

## 確かめたこと

- 受け入れ条件：3/5（鼻歌の 2 つは、別の段）
- 模擬：試験で、強い順・返事のあとに始める・曲が替わったらやめる・できない理由・「やめて」の聞き取り・頭脳に渡す文を確かめた
- Linux で Rust の試験を全部通した。clippy は Linux では、Windows だけのコードが使われないと出て落ちる（変えたところの指摘はない）。Windows の CI で見る
- 手元で落ちたほかの軽いチェックは、3D モデルの実体（LFS）を取っていないため

## 未検証・未解決

- 実機と実際の AI では動かしていない。頼まれたとき、どれくらい応じるか・断るかの割合と、言い方は分からない
- 「やめて」の聞き取りは、決めた言い方だけ。ほかの言い方は、頭脳が道具で止める

## 次の再開地点

PR の Windows の CI とレビューの指摘を見て、マージする。そのあと、最新版で「曲に乗れる？」「いま何してる？」「踊って」「やめて」を試す。鼻歌の見本を本人に選んでもらう。
