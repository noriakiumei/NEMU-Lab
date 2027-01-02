# memory-rethink

- 日時：2027-01-02 08:49 JST
- 作業キー：branch-feature-memory-rethink
- Issue：なし
- 領域：人格・記憶
- AI：Claude Code

<!-- 自動：ここから（dev.mjs record が書き直す。手で直さない） -->
- ブランチ：`feature/memory-rethink`
- 基準：`587355d`（origin/main との分かれ目）
- 変わった場所：app/src-tauri（3）、app/src（2）、docs/decisions（1）
- 領域の仕様：docs/architecture-v2/README.md
- 試験（`dev.mjs test` が残したもの。動かしていないものは通ったことにしない）：
  - 軽いチェック：落ちた（`cead684`、2027-01-02 08:49 JST）
  - フロントエンド：通った（`cead684`、2027-01-02 08:49 JST）
  - アプリ全体（Windows・インストーラー）：落ちた（`cead684`、2027-01-02 08:49 JST）
- 状態：作業中（最終保存 2027-01-02 08:49 JST）
<!-- nemu-tests: [{"job":"light","name":"軽いチェック","sha":"cead6848fd0c6bce8dd6c5f975ebbbd8555e3ea4","result":"failed","dirty":false},{"job":"frontend","name":"フロントエンド","sha":"cead6848fd0c6bce8dd6c5f975ebbbd8555e3ea4","result":"passed","dirty":false},{"job":"windows","name":"アプリ全体（Windows・インストーラー）","sha":"cead6848fd0c6bce8dd6c5f975ebbbd8555e3ea4","result":"failed","dirty":false}] -->
<!-- 自動：ここまで -->

## 目的

記憶の3つのしくみの1つ目。後から分かったことで、前の出来事の見方を足す（決定 105）。設定の改善 `memory-rethink`、はじめはオフ。


## 判断と理由

- 日記は書き換えず、`memory/.dreams/rethink.json` に足す。もとの行は場所と印だけを持ち、行がなくなれば使わないので、「忘れて」・直し・手で消すのどれでも解釈が残らない
- 前の行は言葉の重なりで選ぶ。埋め込みのモデルは足さない
- 推測の記録（#353、暗号化した `guess.rs`）とは別にした。あちらは使う人についての推測、こちらは日記の出来事の読み直しで、重ならない


## 問題と原因

Linux の手元では `clippy -D warnings` が Windows 専用のコードの未使用で落ちる（この変更の前から）。検査は Windows の CI で行う。


## 確かめたこと

- 模擬：作った例文で `cargo test --lib -- memory:: improvements::`（30 件成功、Linux）。「今はこう思う」が足される・日記が変わらない・読めない答えを捨てる・忘れると消える・関係ない行では頭脳を呼ばない
- フロントエンドの試験と型チェックは通った


## 未検証・未解決

実際の AI が意味の変わる組を正しく選ぶか。実機（Windows）での夜の整理。


## 次の再開地点

2 つ目（関係のある記憶が浮かぶ）、3 つ目（大きな出来事）を同じ決定 105 に足す。

