# V2 ローカル実装状況

> 2026-12-17 までの実装状況の記録。いまの状況は `node tools/dev/dev.mjs status` と Issue マップで見る。ここには足さない。

## 2026-12-17　NEMU-Lab への統合（いまの状態）

|機能|状態|根拠と残作業|
|---|---|---|
|記憶（保存・日本語検索・想起・訂正・撤回・削除・バックアップと復元）|TESTED|中核 76 件、隔離した実機。想起は頭脳に渡る文まで確認|
|忘れたことばを、チャットの記録・日記からも消す|TESTED|V2-021 を直し、保存先の全ファイルに残らないことを実機で確認|
|人格・感情・関係性|TESTED（計算と保存）／実AI での自然さは NOT_STARTED|中核の試験、頭脳に渡る前置き|
|行動選択（ActionIntent）|TESTED（出力まで）|体の動き・箱庭にはつないでいない（未実装）|
|会話の短期記憶・自発発言の見直し（V2.1）|TESTED|受入 14 件。前の版の実機の結果は下の記録|
|設定の「記憶・人格」|TESTED|幅 380・760・1620 ではみ出しなし。全 10 タブが開く。夜の配色は、今回は切り替わらず未確認|
|既存チャット・箱庭との互換|TESTED（模擬の頭脳）|部屋の表示、`life_now`、チャットの送受信。画面のエラー 0|
|隔離プロファイル|TESTED|`NEMU_DEV_ROOT` と identifier の変更（`docs/setup.md`）。デバッグビルドだけ|
|前の開発版の専用画面・単発の Codex 接続・`NEMU-V2-*.bat`|移していない|`pre-06` の `integration/nemu-v2-local` に残る。参照だけ|
|声（speech.cpp）|NOT_STARTED|[VOICE](VOICE.md)|
|実AI、日本語入力の実機、インストーラーを入れての起動、macOS|NOT_STARTED|本人の確認待ち|


## 2026-12-17　V2.1 会話の連続性　428a90d

|機能|状態|根拠と残作業|
|---|---|---|
|部屋ごとの短期記憶（発言・話題・質問・事実・拒否・気持ち）|TESTED|Test 01〜14、隔離した実機。再起動後も維持|
|自発発言の候補と3段階の見直し|TESTED|作る前・できたとき・見せる直前。報告された流れを実機で再現し、2件とも出ない|
|重要な知らせを止めない|TESTED|Test 06・11、実機で強制終了しても残る|
|雑談を考えている途中の割り込み|TESTED|実機で、話しかけてから返事まで約2秒（模擬応答）|
|沈黙と ActionIntent（Listen）|TESTED|実機で SILENT のあとに intent を出力。経験には記録しない|
|診断（talk_debug）|TESTED|判断・理由・更新番号・期限。会話の本文は返さない|
|実AIでの自然さ、最後の1行（話題・目的）の守られ方|NOT_STARTED|模擬応答だけで確認。行がなくても本文から判断する|
|macOS|IMPLEMENTED|短期記憶をファイルに残さず、起動ごとに空から始まる。未確認|

### V2.1 最終報告（2026-12-17）

- **修正前の会話**　「1番だったんだけどなあ」→ 共感 →「結果どうだった？」「結果って出た？」が続けて出る。
- **修正後の会話**　「1番だったんだけどなあ」→ 共感 → 質問は出ない。「準優勝だった」と伝えたあとは、結果は聞かず「どんなところを評価されたの？」だけが出る。
- **画面**　構成は変更なし。
- **動きが変わったところ**
  - 雑談の「！」は、会話が進むと引っこむことがある。待っている雑談は「！」の数に入れない。
  - 使う人の反応がないまま作る雑談は3件まで。話すと数え直す。
  - 前の日からの知らせには、届いた日時を添える。
  - つらそうな相手には、笑顔ではなく穏やかな表情で話す。
  - ルーティンを考えている途中に送信しても、エラーにせず順番を待つ。雑談なら中断して返事を先にする。
- **未確認**　実AIでの自然さ、日本語IME、音声、インストーラー。CPU の目標 +0.1pt 以下は、測定のばらつきが大きく証明できていない。
- **リモート**　Push・PR・マージなし。チームの承認はまだ。

## 2026-12-17　リモート最新版への追加統合　1bb1f9b

|機能|状態|根拠と残作業|
|---|---|---|
|好み・「覚えて」・経験の保存、検索、訂正、削除|TESTED|隔離した実機で、模擬応答を使って確認。強制終了のあとの再起動でも残る|
|ネム・ネルカ・グループの区別、内緒の話を残さない|TESTED|実機とRust試験|
|感情・関係性・思い出したことの返事への反映|IMPLEMENTED|頭脳に渡る文まで確認。実AIの言い方の自然さは未確認|
|ActionIntent|TESTED|イベントとコマンドで出力。体の動きにはつないでいない|
|設定画面の「記憶・人格」|TESTED|幅1200の昼、幅380の夜。ほかの設定タブは統合前と画像が一致|
|バックアップと復元|TESTED|削除より前のバックアップには戻さないことも確認|
|日本語IME、音声、Ctrl+Alt+N、箱庭とアニメーションの目視、インストーラー|NOT_STARTED|コードは変更なし。手での確認は未実施|

## 2026-12-17　通常画面の復元　64d33e6

|機能|状態|根拠と残作業|
|---|---|---|
|元の画面、設定（見た目・声・頭脳・記憶・デバッグ）|TESTED|隔離プロファイルの実機で開閉、昼夜、幅380・760・1620を確認|
|V2の操作と診断|TESTED|既定で非表示。V2ボタン、設定、Escで開閉|
|ネム・ネルカの呼び出しと帰還|TESTED|透明背景、1体のみ、連打、右クリックでの帰還、呼び出し中の終了（終了コード0）。手でのドラッグは未確認。移動APIの呼び出しは成功|
|チャット、記憶の保存・検索・訂正・再起動後の維持|TESTED|端末ルールと模擬応答。IMEは変換イベントの模擬で、実際の日本語IMEは未確認|
|端末内の声|IMPLEMENTED|設定の表示まで確認。音の再生は未確認。初期値はオフ。ElevenLabsは使わない|
|通常チャットからのLuna|IMPLEMENTED|接続の承認画面まで確認。修正後の実応答は未確認|
|統合版の専用exe|NOT_STARTED|target/debug で検証済み。NEMU-V2-Start.bat 側は本人による更新が必要|

V2の設定に入れていないもの：ElevenLabs、聞き取り、PC間の同期、AIによるPC操作、ルーティン、カンペ、通知、影とアイコン、散歩。通常版のデータ・認証・全画面の舞台に依存するため。

## 2026-12-16　通知と再開の修正　1b9408a

|機能|状態|根拠|
|---|---|---|
|旧版の実機試験|NEEDS_IMPROVEMENT|本人の試験で1件目成功、2件目は6,926 ms、thread mismatch。消費2/5。旧版の起動と実接続まで到達|
|通知識別・ID照合・既存予約保護|IMPLEMENTED|6854391 をローカルマージ。新しいWindowsバイナリでの実行は未確認|
|再開画面と入力データの回帰|TESTED|Nodeの画面テスト・模擬通知の形式と順序・行動表示、Rust整形チェックが合格。Rust受信側の実行結果とは分離|
|統合版のネイティブ試験|BLOCKED|V2-013。オフライン更新にRustの通知13件と台帳再開検査を追加。型検査・Viteも結果未確認|
|残りの実AI試験|NOT_STARTED|3〜5件のみ。2件目を再実行しない。自然さの評価は未確認|

## 2026-12-16　integration/nemu-v2-local　d664cd0

|機能|状態|根拠と残作業|
|---|---|---|
|復旧地点と統合|TESTED|main 654a465 と feature/local-memory-lab 8328a08 を 5889af3 でマージ。履歴・祖先・作業ツリーを確認|
|開発用本体チャット、箱庭、永続DB、診断、ActionIntent、単発Luna|IMPLEMENTED|専用起動。通常版データの切替・移行なし。統合後のWindows動作未確認|
|フロント、既存のSQL・表示・IME回帰|TESTED|型検査、Vite、SQLite、4,096操作とモード表示が合格。詳細は [DEBUG_LOG](DEBUG_LOG.md) 末尾|
|指定CLIの初期化と設定読取|TESTED|未ログインの隔離環境で実CLIの初期化と空スレッドまで。会話生成は含まない|
|統合版Rust、WebView2、再起動|BLOCKED|V2-013。初回準備に試験を組み込み。旧実行ファイルで代用しない|
|実AIの5件と感情・記憶・意図の評価|BLOCKED|専用認証が必要。実送出0/5。契約残量の再照会、自然さ、実応答負荷は未確認|

以下は各時点の記録。最新版の状態を優先する。

2026-12-15　feature/local-memory-lab。試作の既存検証結果と今回の検証を分ける。対象は開発版のみ。

|暫定決定|運用|
|---|---|
|D01|確定した節の選択保存と手動固定。秘密は保持しない|
|D02|現用年50 MBを目標、70 MBを超える見込みなら原因調査。無断削除なし|
|D03|端末のWindowsアカウントに結び付けたDPAPIで鍵を保護|
|D04|外部AIなし、室間共有OFF、既定はLocalRules。診断では模擬応答も可|
|D05|公式設定は固定し、後天的な投影と分ける|

状態は NOT_STARTED / IN_PROGRESS / IMPLEMENTED / TESTED / BLOCKED / NEEDS_IMPROVEMENT。TESTEDは記載したケースの範囲のみ。

## 2026-12-16　日常運用準備・追加差分（Windowsコア75件＋長期1件合格）

|項目|状態|確認範囲|
|---|---|---|
|Windows --pilot|TESTED|本人の結果で前版Rustビルドとプロセス間5件＋異常8件合格。画面目視は省略・未検証|
|Codex直接接続①|IN_PROGRESS|[11節](AI_INTERFACE.md)。--luna を実装。型検査とVite合格。新版Rust、実CLIは未検証。承認待ち|
|専用フロントと模擬サーバー単体|TESTED|型、Vite、UI模擬、架空5件・異常8種の送出を確認。前版Rustとの疎通は本人報告で合格|
|接続条件|IN_PROGRESS|本人が枠・追加課金防止・モデル選択を確認。gpt-6-luna、low、Standard。CLIの実効設定、実消費とキャッシュは未確認|
|固定入力・送信前検査|TESTED|5件の定義と本文を照合、改変50件・条件不一致11件を拒否。検証用Node子プロセスの読取・書込・起動を拒否|
|模擬通信と回数管理|TESTED|同一試験台帳で再起動、競合、破損、上限、28件の異常系を検証。実送信・実推論は0。詳細は [記録](DEBUG_LOG.md) 末尾|
|模擬A・Bの主観評価|NOT_STARTED|本人の指示で今回省略。未検証。自然さ・ネムらしさ・意図との整合は実AI接続後に人が評価する|
|実接続・日常運用|BLOCKED|[承認条件](AI_INTERFACE.md) 11節参照。CLI内の再送・隔離の限界を本人に提示済み。開発枠を優先し、自動課金、追加購入、常時接続、自発推論を禁止。実接続の承認なし|
|初回5往復の予約部品|TESTED|同じ試験フォルダで使用済み番号・6回目・条件不足を拒否。実送信を許可したCLIは未登録。実サービスの課金制御は未確認|
|声の調子・整合・復帰|TESTED|感情による表現と傾聴優先度の違い、矛盾文拒否、模擬上限・端末復帰・不正応答・切断・模擬再接続、再起動後の保持を確認|
|診断の表示用データ|TESTED|TypeScript型検査とNodeで実推論・模擬・未取得・参照件数等の表示を確認。実トークン・実モデル速度は未測定|

追加・変更は app/src-tauri/experience/src の voice.rs、provider.rs、conversation.rs、codex_protocol.rs、同 tests/ai_behavior.rs、app/src-tauri/src/memory_lab.rs、app/memory-chat.html、app/src/memory-chat.ts、app/src/memory-inspector.ts、app/tests/memory-v2-behavior.mjs。既存の保存形式、通常版のCLI起動処理、既存アニメーションは今回の変更対象外。詳細は [接続条件とコスト](AI_INTERFACE.md)、[比較方法](ACCEPTANCE.md)、[現在地](PROGRESS.md) を参照。

## 2026-12-16　模擬AIとActionIntent（前回版）

|範囲|状態|確認内容|
|---|---|---|
|個室の会話パケットと応答検査|TESTED|架空の会話で現在の根拠、訂正、削除、失効、別室、切断・作話・不正キーを確認。時刻と版が変わった応答を採用しない|
|行動意図の採点|TESTED|4モード、睡眠時の抑制、期限・世代・部屋・版、共同作業の根拠、関係の違い、未実行時の履歴不変をRustで確認|
|診断の表示項目|TESTED|Nodeで表示用データの4モード、未実行表示、経路と根拠を確認|
|本体開発画面と箱庭|TESTED|利用者のWindowsでIPC、模擬A、不正な応答、切断、履歴非保存、好みの撤回、再起動、正常終了に合格。自発意図の全種類の画面観察は未実施|
|実Codex|BLOCKED|通常版調査済み。別途承認が必要。ツール隔離、実プロトコル適合、残量、実費、品質、遅延は未確認|
|行動実行器と行動記録|NOT_STARTED|今回の範囲外。意図の生成・表示で止める|

**差分**　app/src-tauri/experience/src の behavior.rs、conversation.rs、codex_protocol.rs を追加。lib.rs、provider.rs、model.rs、diagnostics.rs、goals.rs を拡張。app/src-tauri/src/memory_lab.rs、app/memory-chat.html、app/src/memory-chat.ts、app/src/memory-inspector.ts を接続。回帰は app/src-tauri/experience/tests/ai_behavior.rs、app/tests/memory-v2-behavior.mjs、app/scripts/verify-memory-lab.mjs。今回の応答・意図にスキーマ変更や依存追加はない。

**試す場所**　下の入口で合格ビルドを起動し、ネム個室の「診断」→「応答テスト」。[試験例](ACCEPTANCE.md)・[意図の出力例](PERSONALITY.md)・[実AI接続条件](AI_INTERFACE.md)を参照。診断を閉じると端末ルールに戻る。模擬の表示文は再起動時に復元されない。人格・記憶は端末内の既存投影から復元。

## 開発用の入口

通常権限のWindows端末。ネットワークを切った状態で、既存依存がある場合だけ実行。新規取得、通常版の起動、個人データ入力は禁止。

```powershell
# 前の開発版 pre-06 のフォルダの直下で実行する（NEMU-Lab にはこのスクリプトを入れていない）
node .\app\scripts\verify-memory-lab.mjs --v2
# PASS NEMU INTEGRATION / CLEAN SHUTDOWN の後だけ実行
node .\app\scripts\open-memory-v2.mjs
```

- 検証は型、メモリ上のSQLite契約、Rustの単体・統合、架空DBの長期試験、Vite、開発用Rust、独立した3起動のドライバ、引継ぎの2起動、実験室と本体各2起動の順。Rust試験240秒、別枠の長期試験360秒、アプリビルド360秒、各画面45秒。停止時は最初の失敗工程とエラー種別を記録。依存不足時にオンライン再試行しない。
- 実機検証が成功したビルドのSHA-256とソース更新日時を照合して nemu.exe --memory-profile を起動。検証の工程ログは %TEMP%\NEMU-local-check。自動試験用プロファイルは毎回分離。手動用は %LOCALAPPDATA%\NEMU\MemoryV2-Dev\chat。旧TEMPのデータは自動で移さない。
- 普段のアプリを切り替えていない。隔離版だけを閉じると作業終了。通常版のMarkdown・同期・認証・頭脳を初期化しない経路。既存の試作DBも移行しない。同じWindowsアカウント・同じ管理領域の別名DBに限り明示的に復旧。削除前の復元を拒否。詳細は [MIGRATION](MIGRATION.md) 5節。

## 12月16日の修正

- TESTED　V2-004 現在の好みの索引、005 撤回、006 通過結果、007 操作履歴、008 矛盾する過去申告の保留。2026-12-16 08:51:28 JST、Windowsの --v2 でコア・ドライバ・引き継ぎ・本体画面・再起動・正常終了まで合格。開発版のスキーマ番号は6。旧5番から索引を追加し、同じ部屋の同一タグに複数の現行IDが見つかったら移行を中止。通常版は変更しない。v6の専用DBを旧バイナリで開かない。
- TESTED　旧版の3日再生・参加訂正・再起動、SQLの移行契約・性能、TypeScript型、操作の履歴・記録用抜粋の単体試験とRust整形。V2-004 の計測条件は DEBUG_LOG。
- BLOCKED　別途用意した診断負荷測定、過去照会の追加ドライバ、日本語20例の追加試験は結果未取得。自動レビューの記録は DEBUG_LOG を参照。同じ操作の再送禁止。実AI、未知の自由会話の精度、長期実運用、通常版への導入は未検証。
- 手動確認時は通過の初回 Recorded、同じ案件で再操作すると Unchanged、案件がないと Clarify。診断の開閉と時計の自動更新は直前の判断を上書きしない。翌日へ、検索など明示操作では現在と直前を見比べる。別室移動、秘密指定、失効時には古い操作の表示を消す。

## 12月15日検証時点の進捗と証拠の範囲

|工程・要件|状態|変更点と残作業|
|---|---|---|
|M0 分離・台帳 R04/10|IMPLEMENTED|専用プロファイルと識別子、D01〜05、架空ケース。A20の未公開最終評価セットは未作成|
|M1 SQL R02/05/09|TESTED|schema-v5、preference.rsのSQLをNodeメモリDBで照合。対象別閉鎖、同時刻、部屋、制約、引用の連鎖削除、旧値が自動復活しないこと、FKと整合性。Rustコア工程も合格|
|M1 端末保存 R02〜05/09|TESTED|暗号化した節、対象MAC、原受付と節番号、操作の衝突、好みの撤回、閉じた過去の明示引用、復旧時の識別。tests/v2.rsで再起動・秘密・訂正・復旧を検査。コア工程合格、画面は別判定|
|M2 日本語 R01/06|NEEDS_IMPROVEMENT|一人称の明示申告、並列・過去・今、質問と未確定を区別。検索は既存の原文境界、FTS、候補採点を再利用。複合語語彙と一部の固定文に依存。完全な自由文・任意時点の訂正には未対応|
|M2 診断・根拠 R04/06/11|TESTED|memory_lab.rs と diagnostics.rs、memory-inspector.ts。明示表示中の操作だけ採取。異室に切替時はリセット。候補最大96、変化16、原因と訂正各12。表示中の記憶本文・IDは抜粋に含めない。原因一覧は最近の関連事象であり全履歴の因果証明ではない|
|M2 型・抜粋|TESTED|tsc --noEmit、Nodeスクリプト構文、抜粋の許可リスト、差分、エラー分類。rustfmt --checkは構文・整形のみ|
|M3 人格・生活 R07/08|IN_PROGRESS|既存personality、goals、生活・時刻・欲求・派生取消を利用。感情8軸・関係8軸ほかの変化を表示。人格全般の自伝的学習、既存100体再生を超えるV2固有の長期評価は未完|
|M4 Windows自動画面のシナリオ|TESTED|15:31:47 JST に --v2 完走。本体と実験室の初回・再起動・終了合格、警告0。手操作での使い勝手、長期運用、実AIは別|
|M4 資源|NEEDS_IMPROVEMENT|診断にプロセスCPU・RAM、DB・WAL・バックアップ、操作時間。SQLite単独の計測はDEBUG_LOG参照。WebView全体、通常との差分、年間50 MB・10年のV2実負荷は未測定|
|M5 実AI・移行・製品導入|NOT_STARTED|今回の範囲外。ローカルの選択規則のみ。外部送信、同期、旧個人データ、マージは承認対象外|

## 操作ガイド

1. 「診断」を開く。最初は比較用CPU試料がない。次の操作から1コア換算。記憶の「検索」結果は候補であり、回答の根拠は「採用ID」。抜粋のみ台帳に転記する。毎フレーム収集なし。
2. 「紅茶もゼリーも好き」→「紅茶は好き？」。二つのIDのうち一つだけが採用される。「今は紅茶が苦手」→「前は紅茶が好きだった？」→「紅茶は好き？」で時期を比較。「記憶」からゼリーの「この好みは誤り」を確定。再起動後にゼリーだけ未確定か確認。
3. 「プリンが好き」→「記憶」で「おやつ」を検索。日記の宿題のプリントは対象外。「忘れる」で本人のプリンだけを選び、日記を消さない。架空の日記が現れる日は手動利用時には一定しない。
4. チャットに「テスト落ちた」「一緒に調べよう」「二人で調べた。直ったね」を順に送信。続いて画面上部の **「模擬テスト通過」ボタンを押す**。この文言はチャットに入力しない。翌日以降に別件でも繰り返し「また落ちた」。他の経験がない状態で支持度0.500→0.667→0.750を想定。参加の訂正後に支持度と根拠を比較。箱庭の欲求は「翌日へ」でも変化。
5. 未対応の自由文は保留。明示記録は「覚えて：架空の水槽」。保存禁止は送信前に必ず「内緒」を選ぶ。言い換えだけで秘密を完全に判定できない。開発版のため本物の情報は入力しない。

## 観察を残す

画面で「診断」→「記録用の抜粋を表示」。抜粋1行だけをコピーし、別の通常権限ターミナルで下記のように分類と重要度を指定する。起動後の質問に抜粋を貼り付ける。90秒で入力を打ち切る。本文、秘密、ID、スクリーンショットを貼らない。

```powershell
node .\app\scripts\record-memory-v2.mjs RETRIEVAL P1
```

DEBUG_LOG.md に未確認の観察を追記する。期待動作と架空の再現手順を補い、再現したら同じIDで KNOWN_ISSUES.md に対応を記す。秘密・誤削除などP0では該当操作を中断。設計上の懸念は IMPROVEMENTS.md に分離。比較試験は `node app/scripts/compare-memory-v2.mjs`。合格した開発版を前提に、新規の架空データで診断OFFとONを比較する。

## 差分の所在

- app/src-tauri/experience/src/ の lib.rs、model.rs、preference.rs、schema-v5.sql、session.rs、maintenance.rs が記録・回答・復旧。search.rs、diagnostics.rs が候補と観測。既存の japanese.rs と tests/japanese.rs の作業を保持。tests/v2.rs で対象別の変更を検査。
- app/src-tauri/src/memory_lab.rs が起動先・診断の境界。app/memory-chat.html と app/src/ の memory-chat.ts、memory-chat.css、memory-inspector.ts、memory-lab.ts がUI。通常のチャット経路へ自動適用しない。
- app/scripts/ の verify-memory-lab.mjs、memory-screen-test.mjs、memory-smoke.mjs、open-memory-v2.mjs、compare-memory-v2.mjs、measure-memory-v2-sql.mjs、record-memory-v2.mjs。app/tests/memory-v2-contract.mjs はNode上のSQLと表示契約。
- 12月16日追加。memory-driver.mjs は試験用通信の共通部、replay-memory-handoff.mjs は手動観察の再生。schema-v6.sql は現行IDを保持する。

## 2026-12-16 長期運用検証（通常版への導入は保留）

|Phase|状態|根拠と残り|
|---|---|---|
|1 永続保存|IMPLEMENTED|手動版をアプリ専用領域へ。テストは隔離したランダム名。再起動の共通処理はTESTED。手動起動での更新前後、Windows更新は未検証|
|2 データ保全|TESTED（限定）|DB破損、二重起動、同一端末復元、失効拒否、訂正、削除途中の両側、鍵欠損、スキーマ5→6を架空DBで確認。電断、空き容量不足、長時間併用、端末変更には未合格|
|3 長期試験|TESTED（限定）|30・365・1,095・1,825日。量・検索・退避は実DB、2系列の人格は独立した規則再生。CPUとRSSはRust試験プロセス。全項目のA16合格ではない|
|4 実AI|BLOCKED|LocalRules、JsonSelector と不正応答時の代替は開発済み。外部AI・Claude Codeは使用しない。ローカル実モデルは未接続、対話品質は不明|
|5 統合準備|TESTED（開発版）|本体exeの隔離経路と実験室を画面試験。通常版の起動・移行・実機アップデートは対象外。ロールバックはMIGRATION 5節|

主な変更箇所は experience/src の durable.rs、durable_tests.rs、lib.rs、maintenance.rs、keys.rs、dream.rs、upkeep.rs、preference.rs、metrics.rs、provider.rs、personality.rs。Tauriは memory_lab.rs、画面は memory-chat.html と memory-chat.ts。Node は open-memory-v2.mjs、verify-memory-lab.mjs、memory-screen-test.mjs と独立した memory-v2-longevity.mjs。

改善前はコア62件、改善後は64件。どちらも別枠の長期1件・Vite・Rust・両画面・再起動・正常終了に合格。長期の測定条件と結果は [PERFORMANCE](PERFORMANCE.md)。次の判定は [PROGRESS](PROGRESS.md) 冒頭。
