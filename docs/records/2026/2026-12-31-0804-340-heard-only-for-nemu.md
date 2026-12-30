# heard-only-for-nemu

- 日時：2026-12-31 08:04 JST
- 作業キー：issue-340
- Issue：#340
- 領域：声・音、AI 連携、画面
- AI：Claude Code

<!-- 自動：ここから（dev.mjs record が書き直す。手で直さない） -->
- ブランチ：`claude/340-heard-only-for-nemu`
- 基準：`935e22e`（origin/main との分かれ目）
- 変わった場所：app（1）、app/src-tauri（8）、app/src（1）、app/tests（1）、docs/decisions（3）（コミットしていないもの 14 件）
- 変えた共通の境目：AI のセッションの約束、音声の入出力
- 領域の仕様：docs/voice.md、docs/evals.md、docs/decisions/012-chat-with-cli.md、DESIGN.md、docs/ui.md
- 試験（`dev.mjs test` が残したもの。動かしていないものは通ったことにしない）：
  - 軽いチェック：落ちた（`935e22e`＋コミットしていない変更、2026-12-31 08:04 JST）
  - フロントエンド：通った（`935e22e`＋コミットしていない変更、2026-12-31 08:04 JST）
  - アプリ全体（Windows・インストーラー）：落ちた（`935e22e`＋コミットしていない変更、2026-12-31 08:04 JST）
- 状態：作業中（最終保存 2026-12-31 08:04 JST）
<!-- nemu-tests: [{"job":"light","name":"軽いチェック","sha":"935e22e450d2845e683ad4ade0ef128d9e996d86","result":"failed","dirty":true},{"job":"frontend","name":"フロントエンド","sha":"935e22e450d2845e683ad4ade0ef128d9e996d86","result":"passed","dirty":true},{"job":"windows","name":"アプリ全体（Windows・インストーラー）","sha":"935e22e450d2845e683ad4ade0ef128d9e996d86","result":"failed","dirty":true}] -->
<!-- 自動：ここまで -->

## 目的

待ち受けで、本人がネムに話しかけたと判断したことばだけを、チャットと AI に出す（#340 の段階 1）。


## 判断と理由

- 決まりは [100](../../decisions/100-only-words-said-to-nemu.md)。宛てかは `gate.rs`、少しのあいだ覚えること（まわりの気配・流した本人のことば）は `entry.rs`、チャットに出す順番は `chat/pending.rs` に分けた
- 聞き取りの自信の値は取れるが、境を決める実機の値がないので使わない


## 問題と原因

会話の続きの時間（0.2＋0.35）だけで境の 0.5 を超えていた。`chat::send_heard` が、AI に頼む前にチャットの記録へ入れていた。


## 確かめたこと

- 受け入れ条件：5/6（残りは段階 2 の黙った反応）
- Linux で `cargo test --lib`（805 件）と画面の `npm test`・型チェックが通った。Windows だけのコードは CI で確かめる
- clippy の Linux の指摘は、Windows だけで使うコードのもので、変更の前からある


## 未検証・未解決

実機・人の声・通話・車の中・実際の AI では確かめていない。自分の行が出るまでの遅れは測っていない。流したことばが画面に出ないことは、入口・`Pending`・記録の残し方の試験で、`hear.rs` のつなぎは Windows のコンパイルで確かめる。


## 次の再開地点

段階 2（「気にする」の黙った反応）。実機で試したあと、聞き取りの自信の境を決める。

