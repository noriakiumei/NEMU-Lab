# 再開地点と作業台帳

> 2026-12-17 までの作業の記録。新しい記録は [`docs/records/`](../records/README.md)。ここには足さない。

古い記録の書き方の読み替えは [README](README.md)。

## 2026-12-17 14:20 JST　NEMU-Lab の構築と V2 の統合

- 目的：個人開発を、独立した非公開リポジトリ `noriakiumei/NEMU-Lab` で続けられるようにする。設計資料と開発記録の正本をここに移す。
- 実装と変更したファイル：
  - チーム版 `main`（654a465、1372 コミット）を履歴・LFS ごと複製。未マージのコードのブランチ 13 本とタグ 6 個も移した（録画・動画だけのブランチと、動く `main-latest` タグは移していない）。
  - PR #1：チームの自動化（Discord・Releases・Pages の自動公開）を外し、`AGENTS.md`・`docs/setup.md`・`docs/personal-development.md` を個人開発向けにした。
  - PR #2：`integration/nemu-v2-additive` の 428a90d までを merge commit で統合（`main` の 8cd57c6。本人がマージ）。中核（`app/src-tauri/experience/`）の試験を CI に足し、`NEMU_DEV_ROOT`（デバッグビルドだけ）で隔離して起動できるようにした。V2-021 を直した（`app/src-tauri/src/memory/mod.rs`）。
  - PR #3：この設計資料の移行、開発記録の決まりと自動のチェック（`tools/dev-record/`、`.github/workflows/dev-record.yml`、`.claude/settings.json`）。
- 判断と理由：[決定 042](../decisions/042-personal-repository.md)。`cargo fmt` はアプリ本体にはかけない（チーム版に整形の差が 1,289 か所あり、かけると取り込みのたびにぶつかる）。中核のクレートだけ整形を保つ。
- 問題・原因・直し方：「記憶・人格」で忘れたことばが、チャットの記録と日記に残っていた（V2-021、直して実機で確認）。中核の clippy の指摘 4 件と整形の差 3 か所も直した。
- テスト：結果は [DEBUG_LOG](DEBUG_LOG.md) の同じ日の記録。ローカルで Rust 本体 293 件・中核 76 件・フロントエンド・型検査・ビルド・clippy が合格。隔離した実機（模擬の頭脳）で、保存・想起・訂正・削除・強制終了後の再起動・復元・設定の全タブを確認。実AI への送信 0、試行台帳は変更なし。Windows の CI も合格した（3d2f7f9。本体 293 件・中核 76 件・フロントエンド・clippy・インストーラーのビルド。終わったのは PR #2 のマージの後）。
- 未検証・未解決：実AI での自然さ、日本語入力の実機、声、インストーラーを入れての起動、macOS。V2-018〜020 は前と同じ。
- 次の再開地点：声を speech.cpp に替える（[CLAUDE_CODE_VOICE](CLAUDE_CODE_VOICE.md)）。`main` から `feature/voice-speech-cpp` を切り、配布物の確認から始める。その前か並行で、本人が日常利用で V2 を確かめる（[ACCEPTANCE](ACCEPTANCE.md) の末尾）。
- 関連：PR #1、PR #2、PR #3（NEMU-Lab）。PR #2 の Windows の CI は実行 49981929092


**2026-12-17　発声作業の入口**　[VOICE-01](VOICE.md) と [実装依頼](CLAUDE_CODE_VOICE.md) を作成。最初の目標は隔離環境の模擬チャットでネムが一度だけ喋ること。発声は未実装・未検証。下記の統合状態と実AI台帳は変更していない。

## 2026-12-17　V2.1 会話の連続性・短期記憶・自発発言　428a90d

以下の旧記録より優先。作業場所は引き続き `NEMU-V2-Integration`。1bb1f9b の上に足した。リモート操作なし、実AIへの送信0、台帳は変更なし。仕様の正本は [MEMORY](MEMORY.md) 末尾の V2.1。

```yaml
current_phase: V2_1_LOCAL_COMMITTED_AWAITING_DAILY_USE
repository: ForCodex/NEMU-V2-Integration
branch: integration/nemu-v2-additive
base: 1bb1f9b
commits: [428a90d]
completed_tasks: [root_cause, talk_state, question_state, candidate_gate, interrupt, silence_intent, acceptance_01_14, docs]
verified_requirements: [rust_292, npm_test_173, v2_core_76, isolated_app_replay, kill_restart]
pending_tasks: [daily_use_with_real_ai, human_evaluation, team_approval]
unresolved_issues: [V2-018, V2-019, V2-020]
important_decisions: [no_extra_ai_call, notices_never_gated, one_candidate_per_character, drop_chat_on_restart]
next_action: 本人が日常利用で確かめる。確認項目は ACCEPTANCE 末尾
```

## 2026-12-17　リモート最新版への追加統合　1bb1f9b

以下の旧記録より優先。本人の指示で、開発版の画面を戻す方針（64d33e6）はやめ、リモート最新版 7ebfb3f を正として V2 の記憶・人格だけを足した。作業場所は隣の `NEMU-V2-Integration`。pre-06 と実AI台帳（3/5消費で停止）は変更していない。実AIへの送信は0。

```yaml
current_phase: ADDITIVE_INTEGRATION_LOCAL_COMMITTED
repository: ForCodex/NEMU-V2-Integration
base: 7ebfb3f1252206fb33ada2b8815a55cdf948a7cb
branch: integration/nemu-v2-additive
recovery: recovery/remote-baseline
commits: [1bb1f9b]
completed_tasks: [core_port, chat_hooks, memory_hooks, action_intent_output, settings_card, docs]
verified_requirements: [rust_263, npm_test_173, v2_core_76, settings_tabs_pixel_identical, isolated_app_chat, kill_restart, edit_forget_backup_restore]
pending_tasks: [real_ai_reply_quality, real_ime, voice, hotkey, installer, human_evaluation, team_approval]
important_decisions: [markdown_stays_for_diary_and_ai_notes, sqlite_for_user_statements, no_auto_migration, intent_output_only, no_remote]
next_action: 本人が手元で起動して、実際の AI の返事を確かめる。リモートへの反映はチームの承認後
```

## 2026-12-17　通常画面の復元と実機検証　64d33e6

以下の旧記録より優先。実AI試験は3/5消費で停止。1件成功、2・3件目は不採用。残りは開けない設計のまま維持し、台帳のリセットや編集は禁止。この作業での実送信は0。

```yaml
current_phase: LOCAL_UI_RESTORED_AWAITING_USER_REBUILD
branch: integration/nemu-v2-local
commits: [6303319, 64d33e6]
completed_tasks: [ui_restore, settings, callout, v2_panel_hidden, session_transcript, local_voice, reply_check_relaxed, hash_outside_deadline, docs]
verified_requirements: [npm_test_171, v2_suite, pilot_check_offline, rust_main_251, webview_restart, clean_exit_with_companion]
pending_tasks: [v2_integrated_rebuild_by_user, real_luna_from_normal_chat, human_evaluation]
unresolved_issues: [V2-014, V2-015, V2-016]
important_decisions: [preserve_ledger, trial_stays_closed, no_remote, local_voice_only]
next_action: 開いているNEMU.を閉じ、オフラインでNEMU-V2-Start.batを起動してYで更新する
```

## 2026-12-16　V2-014　Luna第3件の前で停止中

以下の旧記録より優先。実送信は合計2/5。1件成功、2件目は送出済み・不採用。再送・リセット・done-2の作成は禁止。追加の実送信なし。

```yaml
current_phase: LOCAL_MERGED_AWAITING_OFFLINE_NATIVE_CHECK
branch: integration/nemu-v2-local
commits: [d664cd0, 6854391, 1b9408a]
completed_tasks: [notice_filter, ack_correlation, redacted_trace, spent_slot_protection, local_merge]
created_files: []
verified_requirements: [node_fixture_shapes, resume_ui, prevent_double_send_ui, stop_on_failure_ui, rustfmt]
pending_tasks: [offline_build, rust_stream_check, ledger_check, webview_regression, real_3_to_5]
unresolved_issues: [V2-013, V2-014]
important_decisions: [preserve_original_ledger, no_retry, remaining_three_only, no_remote]
blocking_conditions: [telemetry_review_rejection, actual_ledger_not_read_by_agent]
next_action: 本人の通常権限WindowsでオフラインのままNEMU-V2-Trial.batを起動。更新検査合格後、第3件から残り3件と表示される場合だけ接続を開始。
```

手順と中止条件は [MIGRATION](MIGRATION.md) 冒頭、検証範囲は [DEBUG_LOG](DEBUG_LOG.md) 末尾に記録。

## 2026-12-16　ローカル統合後の再開地点

以下の過去ログにあるローカルマージ禁止、接続承認待ち、許可一覧が空という記述は旧状態。リモート操作は引き続き禁止。

```yaml
current_phase: LOCAL_MERGED_AWAITING_WINDOWS_BUILD_AND_LOGIN
branch: integration/nemu-v2-local
recovery: [654a465, 2367f16]
commits: [8328a08, 5889af3, d664cd0]
completed_tasks: [local_merge, frontend_build, sqlite_replay, cli_preflight_without_turn]
created_files: [NEMU-V2-Start.bat, NEMU-V2-Trial.bat, app/scripts/nemu-v2-local.mjs]
verified_requirements: [tsc, vite, ime, scope_sql, behavior_display]
pending_tasks: [native_build, integrated_driver, webview_restart, dedicated_login, real_five, human_evaluation]
blocking_conditions: [visual_studio_telemetry_review_denial, no_dedicated_chatgpt_login]
unresolved_issues: [V2-013, RV-13]
important_decisions: [local_merge_approved, no_remote, synthetic_only, no_purchase, no_retry]
next_action: Windowsオフライン初回準備後、専用ログイン。架空試験の台帳をリセットしない
```

起動・復旧は [MIGRATION](MIGRATION.md) 冒頭。実接続は [AI_INTERFACE](AI_INTERFACE.md) 12節。実送出は0/5。旧版の合格を統合後の合格と扱わない。模擬画面の目視は本人の指定で未検証のまま終了。

## 2026-12-16　Windows合格とLuna直接接続の準備

- 本人の実行で前版 --pilot のRustビルド、実プロセス間の標準入出力5件と障害8件が合格。画面起動開始までを確認。本人の指定で模擬画面の目視・手動評価は省略、未検証。今後も追加の模擬試験を依頼しない。
- [AI_INTERFACE 11節](AI_INTERFACE.md) の --luna を実装。実CLIの接続承認は未取得。既存の手動受け渡し許可は使わない。CLIの同一性確認用のハッシュは開発ログに記録した。許可済みの一覧は空。実送信0/5、追加課金なし。
- 本人の判断を1回に集約。5件をアプリからの送出数とし、CLI内部の再送・Windowsの完全隔離について残る制約を許容して専用ログインと直接試験を行うか、厳密な条件を維持し停止するか。追加課金と個人データ利用は許可の対象外。
- 新版はTypeScript・Viteが合格。Rust・実機は前版の合格とは分けて扱う。Visual Studioの外部通信に関する既存の自動レビュー拒否を迂回しない。承認前にCLIの照会・ログイン・会話送出を行わない。

## 2026-12-16　旧記録　① Codex直接接続の実装

本人は手動受け渡しから直接接続の実装へ変更。新規仮想環境は保留。実送信は未承認、実AI試験 0/5。既存の通常チャット、個人用領域、外部サービスは使用していない。

- 実装は [AI_INTERFACE 10節](AI_INTERFACE.md)。専用起動で架空5場面、標準入出力、1プロセス1ターン、V2の出力検証と画面表示。認証や権限を確認した実行ファイルはまだなく、実送信ボタンは無効。
- [最新の実行記録](DEBUG_LOG.md) のとおり、型検査、Vite、Node模擬サーバーとUI単体試験を確認。RustコンパイルとTauri実機は今回の変更について未検証。前回の合格を今回に転記しない。
- 次に本人のWindowsでネットワーク未接続の状態で `node .\app\scripts\verify-memory-lab.mjs --pilot` を実行。Rustの試験結果と画面動作の報告を受けて先に障害を修正する。実効的な権限分離、再送停止、専用ログイン、課金経路を確かめてから実接続の承認を一度に依頼する。開発・修正を優先し、既存の長期試験を毎回繰り返さない。

## 2026-12-16　旧記録　初回接続の最終準備

- 本人確認時のCodex残量は5時間枠68%、週間枠79%。GPT-6 Luna選択可、追加課金防止確認済み。実AI試験は0/5。これらは接続許可ではない。追加課金、再送、常時接続、自発推論、個人データ利用、リモート操作、ローカルマージを禁止。
- [接続条件9節](AI_INTERFACE.md) が最新。既存5件を固定し、独立したNodeプロセスで送信前検査、権限拒否、予約と1回の書込み、再起動、故障時の停止を確認。[開発ログ末尾](DEBUG_LOG.md) 参照。前のRust75件＋長期1件・実機合格は維持。通常アプリ、DB、既存の認証や設定は変更していない。
- 残りは実CLIでの権限分離、内部再送停止、接続先・実効設定と試験台帳の一意性を検証すること。実CLIの隔離試験を実現できる環境を確認するまで停止。安全条件が整った後に本人の明示的な最終承認を得る。未承認状態で実通信を実装済みとして扱わない。
- 運用方針は実装→自動検証→問題記録→原因分析→修正→回帰試験。機械判定は開発側、本人は重要な判断・権限と主観評価を担当。模擬A/Bの手動評価は省略・未検証。実AIでの自然さ、ネムらしさ、意図との整合を確認してから日常運用を再判定する。安定後は別機能に移り、人格・記憶は実使用で見つかった問題を中心に直す。

## 2026-12-16　旧記録　実AI接続・日常運用準備

- 接続未承認。本人の方針で利用枠確認は後日。開発用の枠を優先し、自動課金・追加購入・常時接続・自発的推論なし。初回は手動の最大5往復に縮小。外部接続・実データ・Push・PR・マージ禁止。Claude Code不使用。
- 既存Codexの候補調査、低負荷モデルの照合、利用上限の模擬、声の調子と意図の整合、診断を追加。自動接続機能なし。契約・枠・隔離の確認前は [接続判断](AI_INTERFACE.md) 7節に従い停止。
- 追加後の整形、型、診断Node試験、SQLite契約、履歴遷移、4,096操作の再生に合格。Windows --v2 の result-39bb6fee-900c-486c-ae8b-a212157e04bd でコア75件＋長期1件、両画面と再起動、正常終了を確認。終了警告各0件。実行ファイルと起動用記録が一致。下の70件は変更前の記録。
- 模擬A・Bの手動会話評価は本人の指定で省略、未検証。[主観評価](ACCEPTANCE.md) は実AI接続後に実施。公式公開資料の調査のみ許可済み。[初回接続の承認資料](AI_INTERFACE.md) 8節に5件の架空入力と保留条件を記録。利用枠・追加費用なし・ツール分離・再送防止等を満たしてから本人の明示承認を待つ。CLI・実AIとも未起動。日常の個人データでの運用は見送り。

## 2026-12-16　実AI接続前の模擬応答と行動意図

- 現在地　feature/local-memory-lab。選択④は既存Codexの隔離・利用枠の調査のみ。実接続は別途承認。Claude Code起動、外部送信、個人データの利用、Push・PR・マージ禁止。紅茶・プリンの手動観察は保留。
- 実装　開発用チャットに任意の模擬応答を追加。発話判断と未実行のActionIntentを分離し、診断に4種の出力・根拠・有効期間・経路を表示。実行器を接続しない。アプリ外や通常プロファイルには広げない。
- 検証　型検査、変更Rustの整形、行動表示、DB契約、4,096操作の再生が成功。利用者のWindowsで新しいRustコア70件＋別枠の長期1件、Vite、本体ビルド、両画面と再起動まで合格。終了警告は各0件。SHA-256一致。下記64件は変更前。[検証記録](DEBUG_LOG.md)・[入口](IMPLEMENTATION_STATUS.md)を参照。
- 次　架空の会話で診断を使い、意図や表現の違和感を記録。選択④の実接続判断は保留。実接続の条件は [AI境界6節](AI_INTERFACE.md)、意図の寿命は [人格と行動](PERSONALITY.md)。既存Codexの利用枠、送信先、追加料金、ツールを持たない隔離が確認できるまでオフラインを維持。

## 2026-12-16 長期運用検証（応答・意図追加前の記録）

- 現在　2026-12-16 09時台 JST。feature/local-memory-lab のローカル限定。改善版 Windows --v2 でコア64件＋長期試験1件・両画面のIPC・再起動・正常終了を確認。通常版への導入承認ではない。
- 完了　永続領域と排他、認証済みバックアップ、失効境界、明示復元、スキーマ更新保護、5年18万2,500件、週次加算の飽和修正、保全の検査をロック外へ移動、応答の型と制限、統合回帰。実AIは接続せず。手動の開発用プロファイルは既存TEMPから移さない。
- 判定　隔離開発版の架空データでの継続試用可。個人の大切な記録を唯一の正本として運用する段階には未到達。手動保存の結果待ち、更新・電源断・ディスク全損・空き不足・長時間アイドル・実AIは未検証。運用手順は [MIGRATION 5節](MIGRATION.md)、実測は [PERFORMANCE 5節](PERFORMANCE.md)。
- 次回　[DEBUG_LOG 末尾](DEBUG_LOG.md)の手動観察を確認。日常利用で再現した不具合を優先し、人格モデルの拡大は保留。V2-011、RV-06、RV-09 を継続。実モデルは送信内容と接続先を決定し明示許可を受けるまで外部接続しない。Claude Code、個人データ移行、Push・PR・マージは禁止。チーム承認と本人の明示指示が両方必要。
- ローカルで別途行ったNodeのディスク単体試験は途中の結果取得を自動審査が拒否。再送・迂回しない。独立した利用者のRust長期試験と混同しない。

## 直前の作業　IMPLEMENTATION_V2

2026-12-15。設計レビュー済み。今回の新しい指示により端末限定の実装・オフライン検証を再開。設計時の実装禁止・16文書への限定はこのフェーズでは解除。外部送信、Claude Code、実AI、保護設定変更、個人データ参照・移行、Push、PR、他ブランチへのマージは禁止。チーム承認＋本人の明示指示が揃うまで解除しない。

- 現在　2026-12-16 08:51:28 JST、V2-004〜008の対象ケースを確認。スキーマ6。Windows版 --v2 合格。手動操作は IMPLEMENTATION_STATUS の開発用入口から。既存の個人フォルダへ接続しない。
- 完了　前回の利用者観察を架空データで再生、通過の再操作・撤回・時計による表示・提案再開と訂正・曖昧な過去申告を修正または検査。3室4,096操作、10万件SQL単体、コア、ドライバ、本体画面、再起動、正常終了。詳細は DEBUG_LOG。
- 次回　利用者の新しい手動観察を優先。RV-07の語境界・未知表現、RV-08の時点指定、RV-06の記憶容量を継続。今回の追加3試験をまとめた操作は自動レビューで拒否。再送や迂回をしない。前回の測定を現在版の値として流用しない。
- 詳細は [IMPLEMENTATION_STATUS](IMPLEMENTATION_STATUS.md)、[DEBUG_LOG](DEBUG_LOG.md)、[KNOWN_ISSUES](KNOWN_ISSUES.md)、[IMPROVEMENTS](IMPROVEMENTS.md)。未コミットの内容を破棄しない。
- 自動審査で拒否された以前のビルド・包括試験を繰り返さない。Visual Studio関連の外部通信が拒否されたとの前回記録があり、内容は不明。オフラインの通常権限端末で本人の協力を得る。

**目的と責任**　設計の到達点を記録する。実装の完了報告には使わない。R01〜R11、A01〜A20。入力は確認済みのソース・旧記録・本フォルダの文書。出力は下記の引継ぎ情報。

## 旧設計フェーズの記録（凍結）

```yaml
date: "2026-12-15"
mode: DESIGN_ONLY
current_phase: "12 独立レビューと引き渡し / 完了"
completed_tasks:
  - "01 現状調査と版の固定　TRACEABILITYに旧版・ソース・検証の区分を保存"
  - "02 誤検索・誤認・復旧の原因分析　P01〜P10と追加4件をソースまたはリスクとして分類"
  - "03 目的と機能・非機能要件　VISIONとREQUIREMENTSにR01〜11、N01〜06を固定"
  - "04 技術比較と選定　DECISIONSで現行を含む13方式と判断7件を比較"
  - "05 全体経路と信頼境界　ARCHITECTUREに受付・書込・応答・取消の順序を固定"
  - "06 記憶・人格・日本語検索の詳細　MEMORY、PERSONALITY、RETRIEVALにデータと判定例を保存"
  - "07 DB・API・型と検証契約　DATABASEとAI_INTERFACEにDDL、型、JSON契約を保存"
  - "08 性能予算・保護・縮退　PERFORMANCEで4規模・5期間を試算。年間50MBは未達見込み"
  - "09 評価方法と合格基準　ACCEPTANCEで20試験と未見評価の合格条件を定義。実行なし"
  - "10 段階移行と障害復旧　MIGRATIONで正本切替・中断点・復旧条件を定義"
  - "11 対応表・参照・正本の照合　READMEとTRACEABILITYの16文書・17要件・20試験・旧22章を照合"
  - "12 独立レビューと引き渡し　DECISIONSで12観点を自己レビュー。期間改訂、部分削除、室別の動作補正を補足"
pending_tasks: ["ユーザーレビュー"]
created_files: [AGENTS.md, VISION.md, REQUIREMENTS.md, ARCHITECTURE.md, MEMORY.md, PERSONALITY.md, RETRIEVAL.md, DATABASE.md, AI_INTERFACE.md, PERFORMANCE.md, ACCEPTANCE.md, MIGRATION.md, DECISIONS.md, TRACEABILITY.md, PROGRESS.md, README.md]
verified_requirements:
  design_coverage: [R01, R02, R03, R04, R05, R06, R07, R08, R09, R10, R11]
  runtime: []
  acceptance_executed: []
unresolved_issues:
  - 提案書と調査PDFは原本未再確認。旧詳細設計に記載された二次情報のみ
  - 自由文の精度、辞書ライセンス、実モデル、性能、復旧は実証前
  - 保存期間、共有、鍵復旧は所有者判断
important_decisions:
  - 検索候補と採用を分離。根拠のない推測は保留
  - 端末ごとに一つの書込経路。プロファイルごとに一つの正本
  - 旧通常版と試作版の合格実績は別に扱う
next_action: "READMEの判断事項を人がレビューする。ここで停止"
blocking_conditions:
  - 実装、移行、試験、外部接続は禁止。変更指示があれば範囲を再確認
  - チーム承認と利用者の明示指示の両方があるまでリモート操作・マージ禁止
```

**再開手順**　[AGENTS](AGENTS.md) → 本書 → [README](README.md) → 担当正本。例として A12 の修正は MEMORY、DATABASE、MIGRATION の該当節を参照。各節の合否は ACCEPTANCE だけで管理。

**例外・負荷**　更新競合は書込みを停止。完了済みの全文再調査を避け、変更した契約と参照だけを照合。未確認の資料を推測で補わない。前作業の自動審査で拒否された操作を再送しない。

## 最終確認　設計文書のみ

|対象|結果と限界|
|---|---|
|成果物|指定した新規フォルダに16件。既存の設計書を上書きしていない。ファイル名、参照先、表、コードフェンス、JSONの構文を文書として照合|
|対応|R01〜R11、N01〜N06の各行に担当と判定IDがある。A01〜A20に試験項目がある。旧設計01〜22章の継承先をTRACEABILITYで示した|
|仕様の見直し|同一発言の別対象を別の節とし、期間変更の初期値と改訂時点を分離。古い応答、旧世代の復旧、個室の感情が共有の動きに伝わる経路を設計上で遮断|
|既存ファイル|開始時と最終確認の対象228ファイルで、絶対パスとSHA-256から作った集計値が一致。全ディスクの不変性を検証したものではない|
|禁止した操作|V2作業中の実装・ビルド・実機起動・試験・DB参照更新・依存取得・外部通信・Git変更なし。直前の試作差分は維持|
|未確認|実機でのV2の正確性、性能、UI、SQLの実行可能性、AIの品質、権利、保管運用。過去の試作合格と区別する|

対象は `pre-06/app` 下のRust本体・記憶・チャット・生活・同期、experienceのソースと試験・例、関連TypeScript、画面、検証スクリプト、主要な依存定義・設定、既存のmemory-lab設計・検証資料からなる。集計値は `327E4F64EA880856D2F85E11F7CBCDE6A81F13FE164738DD08E31148E88E70BC`。同じパスでの照合用。個人データをハッシュ対象に含めていない。

**旧設計フェーズの停止位置**　レビュー待ち。READMEの5項目を確認し、設計変更の指示なら担当文書だけを改訂する。実装開始はこの作業から分離する。過去の実装依頼や試験の許可を自動的に再利用しない。
