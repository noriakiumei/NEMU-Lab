# 曲の名前をネムが決めて渡す

- 日時：2026-12-31 10:27 JST
- 作業キー：branch-feature-song-name-through-brain
- Issue：#345
- 領域：声・音、AI 連携、画面、セキュリティ
- AI：claude

<!-- 自動：ここから（dev.mjs record が書き直す。手で直さない） -->
- ブランチ：`feature/song-name-through-brain`
- 基準：`72a4dfe`（origin/main との分かれ目）
- 変わった場所：app（1）、app/src-tauri（11）、app/src（2）、app/tests（1）、docs/decisions（3）（コミットしていないもの 18 件）
- 変えた共通の境目：Tauri の IPC、AI のセッションの約束、音声の入出力
- 領域の仕様：docs/voice.md、docs/evals.md、docs/decisions/012-chat-with-cli.md、DESIGN.md、docs/ui.md、docs/decisions/037-ai-consent-and-copilot-key.md
- 試験（`dev.mjs test` が残したもの。動かしていないものは通ったことにしない）：
  - 軽いチェック：落ちた（`72a4dfe`＋コミットしていない変更、2026-12-31 10:14 JST）
  - フロントエンド：通った（`72a4dfe`＋コミットしていない変更、2026-12-31 10:14 JST）。そのあとに変わった：app/src-tauri/build.rs、app/src-tauri/capabilities/default.json、app/src-tauri/src/hear/entry.rs ほか 1 件（今の差分の証拠ではない）
  - アプリ全体（Windows・インストーラー）：落ちた（`72a4dfe`＋コミットしていない変更、2026-12-31 10:14 JST）
- 状態：作業中（最終保存 2026-12-31 10:27 JST）
<!-- nemu-tests: [{"job":"light","name":"軽いチェック","sha":"72a4dfee33634cb656b696aaa5e9b04b8bfe87a8","result":"failed","dirty":true},{"job":"frontend","name":"フロントエンド","sha":"72a4dfee33634cb656b696aaa5e9b04b8bfe87a8","result":"passed","dirty":true},{"job":"windows","name":"アプリ全体（Windows・インストーラー）","sha":"72a4dfee33634cb656b696aaa5e9b04b8bfe87a8","result":"failed","dirty":true}] -->
<!-- 自動：ここまで -->

## 目的

曲名を毎回の話しかけに付けるのをやめ、ネムが気にしたときか、使う人がたずねたときだけ AI に渡す（#345、決定 102）。


## 判断と理由

決定 102 に書いた。依頼の文書は see/ears.rs の確かめ方を使う案だったが、ブラウザ自身が曲名を隠して知らせるので、その文を落とす形にした（拡張が要らず、困ることがないので、本人に聞かずに入れた）。


## 問題と原因

手元の Linux では、CI（Windows）と同じ clippy は、前からある Windows 専用コードの未使用の指摘で通らない。CI で確かめる。


## 確かめたこと

受け入れ条件：4/4。cargo test（Linux）825 件中 824 件が通り、落ちた 1 件（新しいコマンドの許可の足し忘れ）を直して、その 1 件を通した。npm test 759 件と tsc が通った。作り物の 1 日（話しかけ 10 回）で、曲名が付いて行くのは 前 6 回 / 後 4 回。Chromium と Firefox のソースで、隠した曲名の文を確かめた。AI は呼んでいない。独立レビュー：同じセッションの別のエージェント、指摘 4 件。言い方の取りちがえと、設定が読めないときにオンになる 2 件は直した。グループの 2 人目と、体で見せられなかった反応の 2 件は、決定 102 に書いて残した。


## 未検証・未解決

実機（Windows）：シークレットウィンドウで曲名が届かないこと、「曲の名前」の切り替え、気にしたあと・たずねたときの返事。Edge などの InPrivate。


## 次の再開地点

本人の実機の結果を待つ。
