# local-short-reply

- 日時：2026-12-31 04:16 JST
- 作業キー：branch-feature-local-short-reply
- Issue：なし
- 領域：声・音、AI 連携、PC 操作
- AI：claude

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

相づち・あいさつ・お礼などの短い声かけを AI に送らず PC の中で返し、AI に送る回数を減らす（本人が確認カードで「作り始める」を選んだ範囲）。


## 判断と理由

- 決定 099（`docs/decisions/099-answer-short-words-on-this-pc.md`）。設定は改善の切り替え `local-reply`（はじめはオフ）。
- 迷うものは AI に渡す側に寄せる。そのため、NEMU. の返事に「どう」「何」などがあれば 3 分は PC で返さない。


## 問題と原因

- 独立レビューで、知らせが問いの待ちを消す、「？」のない誘いを見落とす、返事の途中で話し始めた声を済ませる、呼び直しが手前の見分けで捨てられる、などが見つかり、直した。


## 確かめたこと

- Linux で `cargo test --lib -- local:: hear::gate words_answered waits improvements hear::who`：54 件通過。例文 114（PC で返してよい 50、AI に渡すべき 64）で、AI に送る回数は前 111 → 後 61（先に考え始めた分は前 105 → 後 55）。作った例文での数で、ふだんの減り方ではない。本物の AI は呼んでいない。
- Linux で `cargo test --locked` 全部：797 件通過、21 件は対象外。手元の clippy と models は落ちる（Windows 専用の部分が使われない警告と、LFS の実体がないため）。Windows の CI で確かめる。
- 独立レビュー：Claude の別のエージェント、指摘 10 件、9 件を直した。見送り 1 件（判断待ちの作業が残るあいだ働かないのは、頼まれた条件どおり）。


## 未検証・未解決

- 実機（Windows）での聞き取り・うなずき・声は未確認。
- `hear.rs` のつなぎ（`answered_here` など）を動かす自動の試験はない。
- 画面側が自分で出すひとこと（`told` を通らない）への「うん」は、PC で済むことがある。


## 次の再開地点

PR の CI が通ったらマージする。本人が実機で試し、困ったことばを形から外す。採用されたら lab-skill。

