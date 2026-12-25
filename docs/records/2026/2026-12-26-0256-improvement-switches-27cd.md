# improvement-switches

- 日時：2026-12-26 02:56 JST
- 作業キー：branch-feature-improvement-switches
- Issue：なし
- 領域：人格・記憶、AI 連携、画面、同期
- AI：claude

<!-- 自動：ここから（dev.mjs record が書き直す。手で直さない） -->
- ブランチ：`feature/improvement-switches`
- 基準：`2609826`（origin/main との分かれ目）
- 変わった場所：app（1）、app/src（22）、app/tests（1）、docs/records（1）、docs（1）
- 領域の仕様：docs/architecture-v2/README.md、docs/evals.md、docs/decisions/012-chat-with-cli.md、DESIGN.md、docs/ui.md、docs/decisions/036-cloud-sync.md、server/README.md
- 試験（`dev.mjs test` が残したもの。動かしていないものは通ったことにしない）：
  - 軽いチェック：通った（`0de26af`、2026-12-26 02:59 JST）
  - フロントエンド：通った（`cd46c53`＋コミットしていない変更、2026-12-26 02:57 JST）。そのあとに変わった：app/src-tauri/src/dances.rs、app/src-tauri/src/music/print.rs、app/src/dance/dance.ts ほか 1 件（今の差分の証拠ではない）
  - アプリ全体（Windows・インストーラー）：落ちた（`cd46c53`＋コミットしていない変更、2026-12-26 02:57 JST）
- 状態：作業中（最終保存 2026-12-26 03:00 JST）
<!-- nemu-tests: [{"job":"light","name":"軽いチェック","sha":"0de26af1d87920ad26faa37b42799204840ff457","result":"passed","dirty":false},{"job":"frontend","name":"フロントエンド","sha":"cd46c53fde2277e092a8fdc57a24fedcbf3260c7","result":"passed","dirty":true},{"job":"windows","name":"アプリ全体（Windows・インストーラー）","sha":"cd46c53fde2277e092a8fdc57a24fedcbf3260c7","result":"failed","dirty":true}] -->
<!-- 自動：ここまで -->

## 目的

本人の頼み「ネムアプリ全体の改善点を探して自動で直す。ただし勝手に適用せず、切り替え式でマージして、切り替え式でデバッグできるように」の 1 つ目。切り替えの仕組みと、画面側の改善 14 個を入れる。


## 判断と理由

- スイッチは設定の「デバッグ」→「改善の切り替え」に置いた。使う人向けの設定ではなく、本人が見比べて採用を決めるためのものだから。決まったら、スイッチと使わないほうの動きを消す
- 1 つずつ切り替えられ、はじめは全部オフ。オフのときの動きは変えない。一覧と見るところは `app/src/improvements.json` の 1 か所に書いた
- 選んだものは localStorage に置き、`storage` のイベントで NEMU. のウィンドウにもすぐ効かせた（影・大きさなどの設定と同じ形）
- 「もう一度頼む」は、アプリを開いているあいだの、最後に送ったものへの失敗だけに出す。前の記録の失敗に出すと、どの文への返事だったかを取り違える
- 書きかけを残す改善は、オフにしたら残した文も消す


## 問題と原因

- 「押していい？」のカードは、出た瞬間に「OK、押して」へフォーカスを移していた。打っている途中の Enter で、取り消せない操作を許せてしまう
- `render()` は返事が少し届くたびに全部の発言を作り直し、いつもいちばん下へ動かしていた。読み返せず、選んだ文字も外れる


## 確かめたこと

- 自動テスト：フロントエンド（新しい `improvements.test.mjs` をふくむ）、型チェック、ビルド
- ブラウザ（模擬。Chromium と `npm run dev` のダミーの返事）：14 個を、オンにして 1 つずつ動かした。オフのとき、ボタンが出ない・いちばん下へ動く・OK が選ばれる・ファイルを落としても何も出ない、も見た
- 「もう一度頼む」と作業の結果は、アプリの返事をまねた模擬で確かめた。幅 380・1100・1620px と、昼・夜の見た目も見た


## 未検証・未解決

- 実機（Windows のアプリ）と実際の AI では動かしていない
- どれを採用するかは、本人が見比べて決める


## 次の再開地点

Rust 側の改善（記憶の検索・ルーティン・設定ファイルの残し方）を、同じスイッチに足す。
