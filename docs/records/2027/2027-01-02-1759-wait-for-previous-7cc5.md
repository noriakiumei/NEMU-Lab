# wait-for-previous

- 日時：2027-01-02 17:59 JST
- 作業キー：branch-feature-wait-for-previous
- Issue：#369
- 領域：声・音、AI 連携
- AI：claude

<!-- 自動：ここから（dev.mjs record が書き直す。手で直さない） -->
- ブランチ：`feature/wait-for-previous`
- 基準：`f0dddf0`（origin/main との分かれ目）
- 変わった場所：app/src-tauri（5）、docs（1）、docs/decisions（1）（コミットしていないもの 7 件）
- 変えた共通の境目：AI のセッションの約束、音声の入出力
- 領域の仕様：docs/voice.md、docs/evals.md、docs/decisions/012-chat-with-cli.md
- 試験（`dev.mjs test` が残したもの。動かしていないものは通ったことにしない）：
  - 軽いチェック：落ちた（`f0dddf0`＋コミットしていない変更、2027-01-02 17:51 JST）
  - アプリ全体（Windows・インストーラー）：落ちた（`f0dddf0`＋コミットしていない変更、2027-01-02 17:51 JST）
- 状態：作業中（最終保存 2027-01-02 17:59 JST）
<!-- nemu-tests: [{"job":"light","name":"軽いチェック","sha":"f0dddf06348801115c4c75edc3a70ca555e69c61","result":"failed","dirty":true},{"job":"windows","name":"アプリ全体（Windows・インストーラー）","sha":"f0dddf06348801115c4c75edc3a70ca555e69c61","result":"failed","dirty":true}] -->
<!-- 自動：ここまで -->

## 目的

前の返事を待つ時間を減らす（#369）。待った理由を数え、声が鳴る前の言い足しは合わせて答え直す。


## 判断と理由

決定 112。読み上げを途中でやめる形は、数が出てから本人に聞くので入れていない。返事を短くする指示の変更も、数を見てから。


## 問題と原因

クラウドの Linux では GTK の開発ライブラリと sherpa-onnx の DLL を手で置いて試験した。clippy の警告は Linux でだけ出る未使用コード。


## 確かめたこと

模擬（クラウドの Linux）：app/src-tauri で cargo test --locked 883 件通過。
独立レビュー：Claude のサブエージェント、指摘 6 件。1（返し終えたあとの取り下げ）・3（知らせる先）・4（指示の言い回し）・5（文書の字数）は直した。2（声を作っているだけの間）は対象外として決定 112 に書いた。6（試験の不足）は取り下げられる期間の試験を足した。
受け入れ条件：2/3（本人の PC での前後比較が未実施）。


## 未検証・未解決

実機・実際の AI では動かしていない。止めたあとの Claude Code・Codex が直前のことばを覚えているか、まわりの音で取り違えないか、待ちが何回減るか。


## 次の再開地点

本人の PC の hear/pace/log.jsonl で、why・behind・queued・taken_back を数える。読み上げ中が多ければ、数を付けて本人にカードで聞く。
