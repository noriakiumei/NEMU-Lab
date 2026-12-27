# ask-before-outside

- 日時：2026-12-27 14:46 JST
- 作業キー：branch-fix-ask-before-outside
- Issue：なし
- 領域：AI 連携、PC 操作、画面
- AI：Claude Code（Opus 5.6）

<!-- 自動：ここから（dev.mjs record が書き直す。手で直さない） -->
- ブランチ：`fix/ask-before-outside`
- 基準：`0be37f5`（origin/main との分かれ目）
- 変わった場所：app（2）、app/src-tauri（11）、app/src（2）、docs/decisions（1）、docs（1）
- 変えた共通の境目：AI のセッションの約束、Tauri の IPC
- 領域の仕様：docs/evals.md、docs/decisions/012-chat-with-cli.md、docs/decisions/007-press-with-ui-automation.md、docs/decisions/016-common-permission.md、DESIGN.md、docs/ui.md
- 試験（`dev.mjs test` が残したもの。動かしていないものは通ったことにしない）：
  - 軽いチェック：落ちた（`a8d3f50`、2026-12-27 14:40 JST）
  - フロントエンド：通った（`a8d3f50`、2026-12-27 14:40 JST）。そのあとに変わった：app/src-tauri/src/ai/launch.rs、app/src-tauri/src/ai/mod.rs、app/src-tauri/src/chat/agent.rs ほか 4 件（今の差分の証拠ではない）
  - アプリ全体（Windows・インストーラー）：落ちた（`a8d3f50`、2026-12-27 14:40 JST）
- 状態：作業中（最終保存 2026-12-27 14:46 JST）
<!-- nemu-tests: [{"job":"light","name":"軽いチェック","sha":"a8d3f50fe9419c5e04bc344ce8b6763b08f57680","result":"failed","dirty":false},{"job":"frontend","name":"フロントエンド","sha":"a8d3f50fe9419c5e04bc344ce8b6763b08f57680","result":"passed","dirty":false},{"job":"windows","name":"アプリ全体（Windows・インストーラー）","sha":"a8d3f50fe9419c5e04bc344ce8b6763b08f57680","result":"failed","dirty":false}] -->
<!-- 自動：ここまで -->

## 目的

使う人が問題点をまとめてほしかっただけなのに、ネムが確認なしで、関係のないリポジトリ（study-plan）に Issue を作った。外に書き込む前に、置き場所と中身を見せて、許しを得るようにする。

## 判断と理由

- フルアクセスモード（既定オン）は残し、外への書き込み（GitHub・メッセージの送信・投稿など）だけを外した。手元の作業まで聞くと、決定 016 の「いちいち聞かない」を壊すため。範囲は AI が決めた。
- 判定は `outward.rs`、聞くかは今までどおり `policy.rs` の 1 か所。
- Claude Code は ask の決まりを `--settings` で渡す。使う人の設定の allow や bypassPermissions より先に効く。
- チャットの Codex は `never` をやめて `untrusted` にした。`never` と `on-request` は、サンドボックスなしだとコマンドを聞いてこない。
- 頼み方の文にも「まとめては Issue にしない」「置き場所を推測で決めない」を足した。

## 問題と原因

フルアクセスモードでは、どの道具も聞かずに許していた（`policy::decide` の最初で Allow、任せる作業は bypassPermissions、Codex は承認なし）。頼み方の文にも、外に書き込む前に聞く決まりがなかった。このとき実際にどの頭脳・どの道具で作られたかは、記録を見ていないので分からない。

## 確かめたこと

- Linux で `cargo test --lib` 534 件合格（2 回目のレビューの直しの前）。直したあとは outward・policy・confirm の 17 件合格。`tsc` 合格。
- 模擬の AI サーバーと実際の CLI（Claude Code 2.1.358、codex-cli 0.180.0 の app-server）で、gh の Issue 作成とコネクタの create_issue が先に聞かれ、断ると動かないこと、読むだけのものは通ることを確かめた（使う人の設定が bypassPermissions でも）。NEMU. のアプリを通した試しではない。
- 独立レビュー：Claude のサブエージェント 2 回、指摘 9 件と 4 件。引用符・置き場所の切れ方・聞きすぎ・CAPTCHA の検査の巻きこみなどを直した。Python などスクリプトの中の書き込みは見分けず、決定 016 に限界として書いた。

## 未検証・未解決

- Windows の実機での確認カードの見た目と、実際の AI での動き。
- 用語辞書の「フルアクセスモード」の意味は、今の動きと少しずれた（外への書き込みの前だけは聞く）。定義は本人が決めるので、直していない。
- `codex exec`（任せる作業の Codex）・Antigravity・画面のボタンからの書き込みは、頼み方の文でだけ止めている。

## 次の再開地点

マージ後の最新版で「問題点をまとめて」と「Issue を作って」を頼み、前は作らず、後はカードが出ることを確かめる。採用されたら lab-skill。
