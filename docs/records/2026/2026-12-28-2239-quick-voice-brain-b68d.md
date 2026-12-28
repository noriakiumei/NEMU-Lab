# quick-voice-brain

- 日時：2026-12-28 22:39 JST
- 作業キー：branch-feature-voice-quick-brain
- Issue：#312
- 領域：AI 連携、PC 操作、画面、セキュリティ
- AI：claude

<!-- 自動：ここから（dev.mjs record が書き直す。手で直さない） -->
- ブランチ：`feature/voice-quick-brain`
- 基準：`b7772a6`（origin/main との分かれ目）
- 変わった場所：app（3）、app/src-tauri（8）、app/src（1）、docs/decisions（1）（コミットしていないもの 13 件）
- 変えた共通の境目：Tauri の IPC、AI のセッションの約束
- 領域の仕様：docs/evals.md、docs/decisions/012-chat-with-cli.md、docs/decisions/007-press-with-ui-automation.md、docs/decisions/016-common-permission.md、DESIGN.md、docs/ui.md、docs/decisions/037-ai-consent-and-copilot-key.md
- 試験（`dev.mjs test` が残したもの。動かしていないものは通ったことにしない）：
  - 選ばれたが動かしていない：軽いチェック、フロントエンド、アプリ全体（Windows・インストーラー）
- 状態：作業中（最終保存 2026-12-28 22:39 JST）
<!-- nemu-tests: [] -->
<!-- 自動：ここまで -->

## 目的

声で話しかけてから返事が鳴るまでを短くする。文字のチャットと、任せた作業の頭脳は変えない（#312 の 2）。

## 判断と理由

- Sonnet・low を選んだ。はじめの文まで約 1 秒で、Haiku と同じくらい速く、記憶の道具を 2 回とも使った（比較表は #312）
- チャットが Claude Code なら同じ会話の中で替える。比較で、会話を続けたまま 0.1 秒未満で替えられた（3 回中 3 回）
- チャットが Antigravity・Codex なら、別の会話として動かす。同じ置き場所で頭脳を替えると、任せた作業の結果を返す先の会話が消えるため
- 任せた作業には、いま話している頭脳ではなく、チャットで選んだ頭脳（`Agent::chosen`）を渡す
- 声のまま渡すのがオンなら替えない。その道を消さず、広げない

## 問題と原因

元に戻すとき、エフォートを選んでいない（None）と `Agent::change` が断り、起動し直して会話が切れる。モデルだけを替えることにした。

## 確かめたこと

- Linux の `cargo test --locked --lib chat::` 60 件、型の検査、Windows 向けの clippy
- 独立レビュー：書いた本人でない AI、対象 ae4c09a、指摘 8 件（中 5・低 3）。対応：忘れさせたあとの写し・写真の印・任せた作業の結果の伝え合い・起動に失敗したとき・残った先の用意・失敗で消える知らせ・ルーティンのモデルを直した。グループと箱庭の知らせは、伝え合わないことにして決定 094 に書いた

- main（#315・#317・#318・#319）を取り込んだあと、`cargo test --locked --lib -- chat:: hear::` 176 件と、Windows 向けの clippy。#319 の「内緒の話」の番号と、日記に残すことばは、声の会話だけの頭脳にもそのまま使う。もう一方の頭脳に伝えた内緒の話も、記憶に書く前に `diary::hidden` が止める

## 未検証・未解決

- NEMU. に入れた形での実際の速さと、返事の質。頭脳だけの速さは、本人の PC で測った
- 頭脳を 2 つ動かすときのメモリー

## 次の再開地点

マージのあと、本人の PC で「返事の速さと食い違い」の数を、替える前と比べる。
