# nemu-camera-face

- 日時：2027-01-02 13:26 JST
- 作業キー：branch-feature-nemu-camera-face
- Issue：なし
- 領域：AI 連携、画面、セキュリティ
- AI：

<!-- 自動：ここから（dev.mjs record が書き直す。手で直さない） -->
- ブランチ：`feature/nemu-camera-face`
- 基準：`cbc4d91`（origin/main との分かれ目）
- 変わった場所：app（1）、app/src-tauri（9）、app/src（8）、app/tests（3）、docs/decisions（3）、docs/records（1）
- 変えた共通の境目：Tauri の IPC、AI のセッションの約束
- 領域の仕様：docs/evals.md、docs/decisions/012-chat-with-cli.md、DESIGN.md、docs/ui.md、docs/decisions/037-ai-consent-and-copilot-key.md
- 要件の ID：SHA-256（`dev.mjs trace <ID>` で文書・テストを探す）
- 試験（`dev.mjs test` が残したもの。動かしていないものは通ったことにしない）：
  - 選ばれたが動かしていない：軽いチェック、フロントエンド、アプリ全体（Windows・インストーラー）
- 状態：作業中（最終保存 2027-01-02 13:26 JST）
<!-- nemu-tests: [] -->
<!-- 自動：ここまで -->

## 目的

ふだんはカメラの顔の動きを PC の中で読み、決まった短いことばだけをネムに渡す（本人が選んだ形）。


## 判断と理由

チャットのウィンドウの中で MediaPipe Face Landmarker を動かす（透ける体のウィンドウでは、許可を押せない）。モデルは配り直さず、Google の配布元から取って SHA-256 を確かめる（決定 110）。ネムの反応の選び方（heed）には、まだ渡さない。


## 問題と原因

レビューで 8 件：通話の前に読んだ分が残る、失敗すると開き直さない、抜けたカメラに気づかない、「撮って見せる」と同じカメラを取り合う、小さくすると間引かれる、顔がない間も長さを数える、長く下を向くとうなずきになる、開いている途中のオフ。どれも直した。


## 確かめたこと

- 独立レビュー：Claude の別のエージェント、指摘 8 件、8 件とも直した
- 画面の試験 772 件、型チェック、ビルド、Linux の `cargo test --locked --lib` 866 件が通った
- クラウド（CPU 4 個、GPU なしの Chrome 159、公式の見本の顔写真を 320×240 で 120 回）：読み込み 0.2 秒、1 回の読み取りは中央値 25 ミリ秒・95% が 33 ミリ秒まで、Chrome のメモリは約 130 MB 増
- 取ったモデルの MD5 が、配布元の応答の `x-goog-hash` と合った


## 未検証・未解決

本人の PC（WebView2）、実際のカメラと許可の画面、暗い部屋、横向き、眼鏡、しきい値の合い方は確かめていない。


## 次の再開地点

本人の PC で試したあと、しきい値を直す。目を合わせる・手を振る・相づちの手がかり（heed への出来事）は、その次。

