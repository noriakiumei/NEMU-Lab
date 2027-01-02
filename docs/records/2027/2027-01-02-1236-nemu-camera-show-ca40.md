# nemu-camera-show

- 日時：2027-01-02 12:36 JST
- 作業キー：branch-feature-nemu-camera-show
- Issue：なし
- 領域：AI 連携、画面、セキュリティ
- AI：

<!-- 自動：ここから（dev.mjs record が書き直す。手で直さない） -->
- ブランチ：`feature/nemu-camera-show`
- 基準：`35fdbbe`（origin/main との分かれ目）
- 変わった場所：app（1）、app/src-tauri（7）、app/src（6）、app/tests（2）、docs/decisions（2）
- 変えた共通の境目：Tauri の IPC、AI のセッションの約束
- 領域の仕様：docs/evals.md、docs/decisions/012-chat-with-cli.md、DESIGN.md、docs/ui.md、docs/decisions/037-ai-consent-and-copilot-key.md
- 試験（`dev.mjs test` が残したもの。動かしていないものは通ったことにしない）：
  - 軽いチェック：落ちた（`d0c8621`、2027-01-02 12:36 JST）
  - フロントエンド：通った（`d0c8621`、2027-01-02 12:36 JST）
  - アプリ全体（Windows・インストーラー）：落ちた（`d0c8621`、2027-01-02 12:36 JST）
- 状態：作業中（最終保存 2027-01-02 12:36 JST）
<!-- nemu-tests: [{"job":"light","name":"軽いチェック","sha":"d0c86213b0c9c969f342ecab774ffe0b57d1d00f","result":"failed","dirty":false},{"job":"frontend","name":"フロントエンド","sha":"d0c86213b0c9c969f342ecab774ffe0b57d1d00f","result":"passed","dirty":false},{"job":"windows","name":"アプリ全体（Windows・インストーラー）","sha":"d0c86213b0c9c969f342ecab774ffe0b57d1d00f","result":"failed","dirty":false}] -->
<!-- 自動：ここまで -->

## 目的

PC のカメラで撮った 1 枚を、ネムに見せられるようにする（はじめはオフ）。


## 判断と理由

写真は見る係（道具なし・会話を保存しない）だけに渡し、撮るのは使う人が映りを見て押したとき（決定 108）。通話の見分けは、前からあるマイクの使用中を使った。


## 問題と原因

はじめの実装は、開いてよいかを聞いているあいだに閉じても、そのあとカメラが開いた（閉じた回数を見直していなかった）。ウィンドウを開く前の「カメラで見て」の知らせも落ちた。どちらも直した。


## 確かめたこと

- 独立レビュー：Claude の別のエージェント、指摘 6 件、6 件とも直した
- 画面の試験と型チェック、ビルドが通った
- Linux で `cargo test --locked --lib` が 864 件通った（clippy は Linux では前からの指摘が出るので、Windows の CI で確かめる）


## 未検証・未解決

実際のカメラ、WebView2 の許可の画面、本物の AI の返事と返事までの時間は確かめていない。


## 次の再開地点

本人が選んだ形（ふだんは PC の中で MediaPipe で表情と顔の向きを読み、短いことばだけを渡す。写真は「これ見て」のときだけ）を、次の PR で作る。

