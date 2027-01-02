# memory-assoc

- 日時：2027-01-02 09:03 JST
- 作業キー：branch-feature-memory-assoc
- Issue：なし
- 領域：人格・記憶、AI 連携
- AI：Claude Code

<!-- 自動：ここから（dev.mjs record が書き直す。手で直さない） -->
- ブランチ：`feature/memory-assoc`
- 基準：`587355d`（origin/main との分かれ目）
- 変わった場所：app/src-tauri（5）、app/src（2）、docs/decisions（1）、docs/records（1）
- 変えた共通の境目：AI のセッションの約束
- 領域の仕様：docs/architecture-v2/README.md、docs/evals.md、docs/decisions/012-chat-with-cli.md
- 試験（`dev.mjs test` が残したもの。動かしていないものは通ったことにしない）：
  - 軽いチェック：通った（`f77cc89`、2027-01-02 09:03 JST）
  - フロントエンド：通った（`f77cc89`、2027-01-02 09:03 JST）
  - アプリ全体（Windows・インストーラー）：落ちた（`f77cc89`、2027-01-02 09:03 JST）
- 状態：作業中（最終保存 2027-01-02 09:03 JST）
<!-- nemu-tests: [{"job":"light","name":"軽いチェック","sha":"f77cc899c0d7901fc93848f74f0c22821e6fadeb","result":"passed","dirty":false},{"job":"frontend","name":"フロントエンド","sha":"f77cc899c0d7901fc93848f74f0c22821e6fadeb","result":"passed","dirty":false},{"job":"windows","name":"アプリ全体（Windows・インストーラー）","sha":"f77cc899c0d7901fc93848f74f0c22821e6fadeb","result":"failed","dirty":false}] -->
<!-- 自動：ここまで -->

## 目的

記憶の3つのしくみの2つ目。使う人のことばから、関係のある日記の行が1つ浮かぶ（決定 105）。設定の改善 `memory-assoc`、はじめはオフ。


## 判断と理由

- 埋め込みは足さず、漢字・カタカナ・英単語と日付のつながりで1つ先までたどる。多くの行にあることばほど弱くする（`past.rs` と同じ式）
- 探す道具で出る直接の行より、1つ先の行を先に選ぶ
- 個チャで使う人が話したときだけ添える。言うかは頭脳が決める


## 問題と原因

ひらがなだけのことばはつながらない。


## 確かめたこと

- 模擬：作った例文で、関係のない10の話から浮かんだのは0、関係のある4の話で思った行が浮かんだのは3（`unrelated_talk_brings_back_nothing`）。例文は小さく、実際の日記の割合ではない
- 作った3650行の日記で、選ぶのにかかったのは約8ミリ秒（release、Linux の手元）
- `cargo test --lib -- memory:: improvements::` 34件成功（Linux）


## 未検証・未解決

実際の日記での関係のない記憶の割合。実際の AI が合うときだけ口にするか。Windows の実機。


## 次の再開地点

3つ目（大きな出来事）を同じ決定 105 に足す。

