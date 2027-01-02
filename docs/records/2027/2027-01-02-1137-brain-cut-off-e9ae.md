# brain-cut-off

- 日時：2027-01-02 11:37 JST
- 作業キー：branch-feature-brain-cut-off
- Issue：なし
- 領域：人格・記憶、声・音、AI 連携、PC 操作、画面、セキュリティ
- AI：

<!-- 自動：ここから（dev.mjs record が書き直す。手で直さない） -->
- ブランチ：`feature/brain-cut-off`
- 基準：`8f38ae6`（origin/main との分かれ目）
- 変わった場所：app（1）、app/src-tauri（16）、app/src（2）、app/tests（1）、docs/decisions（2）、docs/records（1）
- 変えた共通の境目：Tauri の IPC、AI のセッションの約束、音声の入出力
- 領域の仕様：docs/architecture-v2/README.md、docs/voice.md、docs/evals.md、docs/decisions/012-chat-with-cli.md、docs/decisions/007-press-with-ui-automation.md、docs/decisions/016-common-permission.md、DESIGN.md、docs/ui.md、docs/decisions/037-ai-consent-and-copilot-key.md
- 試験（`dev.mjs test` が残したもの。動かしていないものは通ったことにしない）：
  - 選ばれたが動かしていない：軽いチェック、フロントエンド、声のワーカー（Python）、アプリ全体（Windows・インストーラー）
- 状態：作業中（最終保存 2027-01-02 11:37 JST）
<!-- nemu-tests: [] -->
<!-- 自動：ここまで -->

## 目的

頭脳に、止めたところ・時刻と周り・声の違いを届ける。


## 判断と理由

[決定 107](../../decisions/107-cut-off-time-and-tone.md)。


## 問題と原因

どれも PC の中では分かっていたが、頭脳に渡していなかった。


## 確かめたこと

クラウドの Linux で、Rust の lib の試験 863 件と、声のワーカーの試験 212 件（1 件はこの OS で飛ばす）が通った。画面の型検査と see の試験が通った。Windows の検査は CI で行う。

独立レビュー：lab-reviewer の指示に従う別の AI（Sonnet）、指摘 8 件。返事番号でネムの個チャの返事だけに限る・忘れた後と失敗の知らせを捨てる・書き直しで聞こえた文を消さない・通話はその場で調べる・設定を取り出すときも見る・ログに返事のことばを残さない、と直した。打った文字で止めたときは、知らせを 0.2 秒まで待つ。見送り：先の用意が始まったあとに初めて止まった声の返事は、次の話しかけに添わる（ふつうは声がかぶった時点で先に止まる）。


## 未検証・未解決

実機で止めたときの文、実際の AI の返事（声の違いで決めつけが増えるか）、返事の遅れ、設定の画面の見た目。添える文は 1 つ 60〜170 字ほど。


## 次の再開地点

順の 5（声そのもの）と、笑いと歌の手順。
