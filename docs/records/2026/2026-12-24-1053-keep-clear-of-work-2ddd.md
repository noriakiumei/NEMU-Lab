# 使う人が作業している場所に、自分から近づかない

- 日時：2026-12-24 10:53 JST
- 作業キー：branch-chore-keep-clear-of-work
- Issue：なし
- 領域：声・音、3D・動き、画面
- AI：claude

<!-- 自動：ここから（dev.mjs record が書き直す。手で直さない） -->
- ブランチ：`chore/keep-clear-of-work`
- 基準：`e17a579`（origin/main との分かれ目）
- 変わった場所：app（1）、app/src-tauri（4）、app/src（6）、app/tests（4）、docs/decisions（3）、docs（1）、docs/records（1）
- 変えた共通の境目：音声の入出力、Tauri の IPC
- 領域の仕様：docs/voice.md、docs/motions.md、app/src/behavior-record/README.md、DESIGN.md、docs/ui.md
- 試験（`dev.mjs test` が残したもの。動かしていないものは通ったことにしない）：
  - 軽いチェック：落ちた（`d80a0f8`、2026-12-24 11:13 JST）
  - フロントエンド：通った（`d80a0f8`、2026-12-24 11:08 JST）
  - 選ばれたが動かしていない：アプリ全体（Windows・インストーラー）
- 状態：作業中（最終保存 2026-12-24 11:14 JST）
<!-- nemu-tests: [{"job":"light","name":"軽いチェック","sha":"d80a0f822dff7f337a69f34b840e474719bc1a57","result":"failed","dirty":false},{"job":"frontend","name":"フロントエンド","sha":"d80a0f822dff7f337a69f34b840e474719bc1a57","result":"passed","dirty":false}] -->
<!-- 自動：ここまで -->

## 目的

本人の「改善点めも」12・13 番：作業中の場所、カーソル、開いたタブ、文字を入れている場所に NEMU. が来て邪魔になる。別の画面や iPad のためのモードは、別の作業。

## 判断と理由

- 避けるところ・時間・よけ方は、決定 [049](../../decisions/049-keep-clear-of-work.md)
- 文字を入れている場所は `GetGUIThreadInfo` だけで見る。UI Automation は打っているアプリを止めるので使わない
- `chore/typing-lag` の上に作った（打っているかの知らせを使う）

## 問題と原因

- 新しく開いたタブを「気になるもの」として、近くまで見に行く決まりになっていた（決定 027）。見るだけに変えた

## 確かめたこと

- 模擬：`keep-clear`・`links`・`stroll`・`user-work` の試験、`tsc`
- ブラウザ（画面を出さない Edge、開発用のページ。レビューの指摘を直す前の版）：前のウィンドウに重なって立たせ、打っている印を入れると、画面の端へ歩いてよけた。打っていないあいだは動かなかった
- Rust：clippy（`-D warnings`、`--all-targets`）。`cargo test` は手元で動かしていない（CI で動く）
- 独立レビュー：別の Claude（lab-reviewer の役）、指摘 9 件（中 3・低 6）。`main.ts` のつなぎの試験を除いて直した。直したのは、となりの画面で作業しているとき、キーボードだけで作業しているとき、考えながら打つ手を止めたとき、遠くのクリック、画面の端の判定など

## 未検証・未解決

- 実際のアプリで、近づかない・よけるか。文字を入れている場所が、どのアプリで分かるか（多くのブラウザは知らせないので、前のウィンドウを避けることで代わりにする）
- 自分から歩いている途中に、行き先で作業が始まったとき、歩ききってからよける
- 手元の `dev.mjs test` の「軽いチェック」のうち 2 件が落ちた。1 件は時間の上限 2 秒を 0.02 秒超えたもの、1 件は手元の改行（CRLF）で `discord.yml` を読めないもの。どちらもこの変更で触っていないファイル

## 次の再開地点

本人が、ふだんの作業をしながら 1 日ほど試す。よけすぎる・近いと感じたら `keep-clear.ts` の `PAD`・`STEP_AFTER`・`STEP_GAP` を変える。
