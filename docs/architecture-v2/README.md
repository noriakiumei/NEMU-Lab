# NEMU. 人格形成・記憶システム V2

**人格・記憶（と声）の仕様の正本**。新しい開発記録は [`docs/records/`](../records/README.md)、予定と不具合は NEMU-Lab の Issue にある。前の置き場所（ローカルの `NEMU-Architecture-V2` フォルダ）はバックアップで、更新しない。

- 作業を始めるとき：`node tools/dev/dev.mjs status` → 触るところの正本
- このフォルダの文書の直し方：[AGENTS](AGENTS.md)
- 次の開発：[VOICE](VOICE.md) ／ [CLAUDE_CODE_VOICE](CLAUDE_CODE_VOICE.md)（声を speech.cpp に替える）

### 古い記録の読み替え

下の各文書には、NEMU-Lab に移る前の記録がそのまま残っている。履歴として残し、書き換えない。日付の新しい記録が優先する。

|古い記録の書き方|いまの読み方|
|---|---|
|`NEMU-V2-Integration`、`integration/nemu-v2-additive`|NEMU-Lab の `main`（428a90d までを履歴ごと統合済み）|
|`pre-06`、`integration/nemu-v2-local`、`feature/local-memory-lab`、`NEMU-V2-Start.bat`、`NEMU-V2-Trial.bat`|前の開発版。NEMU-Lab には入れていない（参照だけ）|
|「Push・PR・リモート変更は禁止」「チーム承認を待つ」|チーム版・大会版への書き込み禁止としてだけ有効。NEMU-Lab への push・PR・マージは許可されている|
|「実AI試験 3/5」「台帳」|いまも有効。台帳はこのリポジトリに入れていない。リセット・編集・残り枠の使用はしない|


**2026-12-17　V2.1 会話の連続性（428a90d）**　NEMU-Lab の `main` に統合済み。[最終報告](IMPLEMENTATION_STATUS.md) ／ [短期記憶の仕様](MEMORY.md) ／ [自発発言の流れ](ARCHITECTURE.md) ／ [受入試験と日常利用の確認項目](ACCEPTANCE.md) ／ [原因と検証](DEBUG_LOG.md) ／ [未解決 V2-018〜020](KNOWN_ISSUES.md) ／ [負荷](PERFORMANCE.md) ／ [起動と復旧](MIGRATION.md)。下の「現在の開発版」は統合前の記録。

**2026-12-17　ローカル発声の実装準備**　[発声方針と合格条件](VOICE.md) ／ [Claude Code 用の実装依頼](CLAUDE_CODE_VOICE.md)。作業場所はこのリポジトリ。

**統合前の開発版（2026-12-16 の記録。今は NEMU-Lab の `main`）**　2026年12月16日、ローカルの integration/nemu-v2-local に統合。初回起動は [MIGRATION](MIGRATION.md)、制約と再開は [PROGRESS](PROGRESS.md)、試験結果は [IMPLEMENTATION_STATUS](IMPLEMENTATION_STATUS.md) を参照。Windows統合版はビルド未完了、本人認証待ち。以下の設計時点の禁止事項は [最新版の作業規則](AGENTS.md) に従って読む。

**2026年12月15日　設計レビュー版 2.0　Windows / Rust / Tauri / TypeScript / SQLite**

**目的と責任**　何を作るか、どこを読めば決められるかを案内する。R01〜R11、N01〜N06、A01〜A20。入力は旧詳細設計・試作ソース・過去の試験記録。出力はこの16文書からなる設計。ここで完了したのは設計フェーズであり、V2の実装・試験・移行は行っていない。

## 最初に知ってほしいこと

「おやつ」と聞いてネルカの宿題のプリントを思い出した。同じ文字の並びを拾ったことに加え、検索結果に何を許すかが曖昧だった。V2では、**探すときの手掛かり、本人が言った事実、ネムが経験から導いた考え** を分ける。

- 発言を個別に訂正できる単位で記録する。紅茶とプリンの好みを別々に扱い、忘れる範囲を先に表示する。
- 人格に影響するのは許可された独立経験だけ。会話の引用回数、モデルの自信、日記の再掲で確信を強めない。公式設定を保ちつつ、共同作業や箱庭の実際の結果から状況ごとの習慣を育てる。
- 状態と履歴は端末に保存し、外部AIなしで動く経路を標準とする。モデルを交換しても同じ人格を再生できる構成を選ぶ。自由な日本語の理解精度と自然な応答は今後の評価対象。
- 常駐時は既存の時計を使う。全年分の再評価を会話の応答に含めない。旧容量目標に収まらない可能性を [試算](PERFORMANCE.md) に明記した。

## 読む順序

初めての方は VISION → TRACEABILITY の P02・P04 → PERSONALITY の8日間 → 本ページ末尾。実装担当は `node tools/dev/dev.mjs status` → AGENTS → 本書 → REQUIREMENTS → ARCHITECTURE → 担当正本 → ACCEPTANCE。障害対応の設計確認では MIGRATION を先に読む。

|正本|ここで決めること|
|---|---|
|[AGENTS.md](AGENTS.md)|作業の境界、禁止事項、文書変更の手順|
|[VISION.md](VISION.md)|望ましい体験、育てる個性と公式の核|
|[REQUIREMENTS.md](REQUIREMENTS.md)|機能および非機能の保証と優先順位|
|[ARCHITECTURE.md](ARCHITECTURE.md)|全体図、信頼境界、二段階の処理順と制御|
|[MEMORY.md](MEMORY.md)|出来事の意味、保持、期間、訂正と消去の規則|
|[PERSONALITY.md](PERSONALITY.md)|感情、人格、関係、技能、自律生活、判断の式|
|[RETRIEVAL.md](RETRIEVAL.md)|自由文の解釈、日本語検索と用途ごとの採否|
|[DATABASE.md](DATABASE.md)|物理列、ER図、制約、索引、差分書込み|
|[AI_INTERFACE.md](AI_INTERFACE.md)|Rust・TypeScriptの境界、モデルのJSON入出力と失敗規則|
|[PERFORMANCE.md](PERFORMANCE.md)|実測と仮定、資源配分、鍵と残存リスク|
|[ACCEPTANCE.md](ACCEPTANCE.md)|試験の正解、合否、未見評価の分離|
|[MIGRATION.md](MIGRATION.md)|流用・変更・廃止、実装順、切替、復旧、ロールバック|
|[DECISIONS.md](DECISIONS.md)|方式の比較と再検討条件、独立レビュー|
|[TRACEABILITY.md](TRACEABILITY.md)|調査証拠、P01〜P14、旧22章、要件と試験の対応|
|[PROGRESS.md](PROGRESS.md)|2026-12-17 までの作業台帳（過去の記録。足さない。今の再開地点は `dev.mjs status`）|
|README.md|文書索引、レビューする意思決定|

情報が衝突したときは要件の優先順位に従って該当正本を修正し、関連契約を同時に再照合する。不明な場合は公開・採用・移行を止める。レビュー時には対象ID、変更したい体験、守る必要がある条件を記録する。

## レビューで決めたいこと

|判断事項|選択肢と推奨案|理由・保留時|
|---|---|---|
|何を長く残すか|全文保存、確認済みの節のみ、手動だけ。**明示的に許可した範囲の独立節＋手動固定を推奨**|引用精度と部分削除の両立。方針未定なら保存OFFで開始|
|年間容量|50 MB厳守で対象を絞るか、実測後に予算を見直す。**まず50 MBで評価し、未達なら現用70 MB案を審査**|バックアップ分は別表示。予算合わせの無断削除はしない|
|鍵と復旧|端末アカウント限定か別の復旧手段を用意するか。**初版は端末限定**|手軽だが鍵喪失時の復元不能を開始時に明示。端末全体の巻戻しへの保証も限定|
|自由な会話と共有|未接続、ローカルモデル、外部契約を段階化。**未接続・室間共有OFFで先に検証**|後で外部接続・送信先・公開範囲を個別審査。未承認の実モデル試験は行わない|
|ネムらしさ|公式設定と成長できる行動の範囲をキャラクター担当と承認|関係を育てても依存を促さず、不在を罰しない。人による評価前は未確認|

次の工程は人によるレビュー。実装、移行、外部接続、リモート操作の許可をこのレビューに含めない。
