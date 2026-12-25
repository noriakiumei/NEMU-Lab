# improvement-switches-2

- 日時：2026-12-26 03:04 JST
- 作業キー：branch-feature-improvement-switches-2
- Issue：なし
- 領域：人格・記憶、声・音、AI 連携、箱庭、画面、同期、セキュリティ
- AI：claude

<!-- 自動：ここから（dev.mjs record が書き直す。手で直さない） -->
- ブランチ：`feature/improvement-switches-2`
- 基準：`2609826`（origin/main との分かれ目）
- 変わった場所：app（1）、app/src-tauri（14）、app/src（23）、app/tests（1）、docs/records（1）、docs（1）（コミットしていないもの 22 件）
- 変えた共通の境目：Tauri の IPC、音声の入出力
- 領域の仕様：docs/architecture-v2/README.md、docs/voice.md、docs/evals.md、docs/decisions/012-chat-with-cli.md、docs/house-art.md、docs/decisions/021-life-sim.md、DESIGN.md、docs/ui.md、docs/decisions/036-cloud-sync.md、server/README.md、docs/decisions/037-ai-consent-and-copilot-key.md
- 試験（`dev.mjs test` が残したもの。動かしていないものは通ったことにしない）：
  - 選ばれたが動かしていない：軽いチェック、フロントエンド、アプリ全体（Windows・インストーラー）
- 状態：作業中（最終保存 2026-12-26 03:04 JST）
<!-- nemu-tests: [] -->
<!-- 自動：ここまで -->

## 目的

改善の切り替え（PR 202）の続き。バックエンドで効く改善と、待ち時間まわりの改善を 7 個足す。はじめは全部オフ。


## 判断と理由

- 設計：選んだものの正本は、フロントエンドの localStorage の 1 か所のまま。バックエンド（`improvements.rs`）は、NEMU. のウィンドウが起動時と切り替え時に渡した id を覚えるだけで、ファイルには残さない。2 か所に残すと、ずれたときにどちらが正しいか分からなくなるため
- コマンド `improvements_set` を使えるのは、NEMU. のウィンドウだけにした。切り替えられるのは改善だけで、確認や権限の設定には触れない
- 「自分から雑談しない」は、用件のない「話していないとき」だけを待たせる。毎日の時刻・見回り・用件のあるルーティンは変えない
- 記憶の探し方は、探すときに文字をそろえるだけ。記憶のファイルは変えない
- 壊れにくい残し方は、すでにある `folder::write_atomic` を使う。残す場所と中身は変えない。確認と同意の設定は、守りに関わるので触っていない


## 問題と原因

- ルーティンの同期：バックエンドは `routines` のイベントを出していたが、画面で受けているところがなかった。設定を開いたままだと古い一覧が残り、そのまま直すとほかの PC の変更を消す
- チャットの記録：`saveToFile()` は 1 回失敗すると、つないだ Promise が失敗のままになり、そのあとは残さない
- 記憶の検索：`tokens()` は小文字にそろえるだけで、かなと全角を区別していた


## 確かめたこと

- フロントエンドのテスト・型チェック
- Rust：TESTRUST
- ブラウザ（模擬のバックエンド）：考えている時間、Esc で止める、夜の音量、届いたルーティンを出す


## 未検証・未解決

- 実機（Windows）では動かしていない。席を外したかの判定（`typing::idle`）と、2 台での同期は、模擬でも確かめていない
- どれを採用するかは、本人が見比べて決める


## 次の再開地点

本人が決めた改善から、スイッチと使わないほうの動きを消す。
