# nori-from-dance

- 日時：2026-12-24 16:09 JST
- 作業キー：branch-feature-nori-from-dance
- Issue：なし
- 領域：3D・動き、画面
- AI：

<!-- 自動：ここから（dev.mjs record が書き直す。手で直さない） -->
- ブランチ：`feature/nori-from-dance`
- 基準：`3a43fe8`（origin/main との分かれ目。手元の origin/main は 11 コミット先）
- 変わった場所：app/src-tauri（2）、app/src（11）、app/tests（1）、docs（1）、docs/records（1）
- 変えた共通の境目：メッセージの形
- 領域の仕様：docs/motions.md、app/src/behavior-record/README.md、DESIGN.md、docs/ui.md
- 試験（`dev.mjs test` が残したもの。動かしていないものは通ったことにしない）：
  - 軽いチェック：通った（`bed9c3f`、2026-12-24 17:04 JST）。そのあとに変わった：app/src/actor/groove.ts、app/src/characters/face.ts、app/tests/groove.test.mjs（今の差分の証拠ではない）
  - フロントエンド：通った（`bed9c3f`、2026-12-24 17:04 JST）。そのあとに変わった：app/src/actor/groove.ts、app/src/characters/face.ts、app/tests/groove.test.mjs（今の差分の証拠ではない）
  - 選ばれたが動かしていない：アプリ全体（Windows・インストーラー）
- 状態：作業中（最終保存 2026-12-24 17:10 JST）
<!-- nemu-tests: [{"job":"light","name":"軽いチェック","sha":"bed9c3fe584c6221974ee6abad3b7dbfc3b3b5b1","result":"passed","dirty":false},{"job":"frontend","name":"フロントエンド","sha":"bed9c3fe584c6221974ee6abad3b7dbfc3b3b5b1","result":"passed","dirty":false}] -->
<!-- 自動：ここまで -->

## 目的

「踊る」の振り付けを分解して、いくつかを「曲にノル」の乗り方にする（本人、2026-12-24。今後もこの方向で増やす）。


## 判断と理由

- 動きのデータは `dance/watched.ts` のものをそのまま切り出す（`actor/groove-parts.ts`）。同じ動きを 2 回書かない。増やすときは `PARTS` に 1 行
- 選んだもの：「心予報」から手をひらいて合わせる・抱きしめて揺れる、「快晴」から胸で交差・ヘッドホンに手・ギターのまね
- 「心予報」の両手の人差し指は、PR 145 の `point` と同じ振り付けなので切り出さない（`point` のほうが腕が大きく開く）
- 外したもの：足の運びや跳ぶのが主役のもの、ハートの振り付け（くり返しでなく流れで見せる）、顔の横で手をたたく（NEMU. では袖が顔を隠し、手も合わない）
- 足は床から動かさない。踊りの足の運びと跳ぶのは使わず、脚の形は `groove-pose.ts` の `standLegs` で一度に決める
- 「踊っている」（`inDance`）には数えない。「曲にノル」なので、決めていない曲でも出る


## 問題と原因

脚の形を 2 回に分けて足すと、仮の体で足が 2〜4 mm 浮いた。曲げた角度どうしは単純に足せないため。1 回にまとめて直した。


## 確かめたこと

- 動きの試験（groove・dance・headphones・transition）115 件が通った。`dev.mjs test --only light,frontend` も通った（レビューの直しの前）
- ブラウザ（模擬）の NEMU. の体：5 つとも、つま先のずれ 3.2 mm 以下、1 コマの動き 47 mm 以下。コマを正面から見た
- 雰囲気ごとの出やすさの試験がたまに落ちたので、切り出した乗り方も合う雰囲気に数えるようにした（12 回測って、基準 1.5 倍に 5.7 倍以上・1.2 倍に 1.35 倍以上）
- 独立レビュー：別の Claude（読むだけ）、指摘 3 件、すべて直した。100〜117 BPM の曲で倍の速さを選び、手が急に速くなる（元の 1.15 倍を超えるときは半分の速さにし、70〜150 BPM の試験を足した）／静かな乗り方でも目を輝かせる（切り出した乗り方では輝かせない）／話しているあいだの説明の抜け


## 未検証・未解決

- Rust は手元でビルドしていない（空き容量が少ないため。CI で確かめる）
- 実機のアプリ・実際の曲

## 次の再開地点

PR の CI を確かめる。本人の感想で、選ばれやすさ（`PARTS`）と切り出すところを直す。
