# 開発基盤の監査（2026-12-17）

対象は `main` の 62bea8a。その日の事実の控えなので、あとから直さない。分け方は **維持・改善・統合・廃止候補・新規導入・判断保留**。

## 評価

土台は良い。PR 単位の作業、決定の記録（`docs/decisions/`）、用語辞書の自動チェック、開発記録の更新漏れチェックは、長く使える。
弱いのは「複数の AI が同時に動くこと」と「予定の管理」。記録が 1 つのファイルに集まり、Issue は 0 件、Issue マップと Issue のひな形は大会版のリポジトリを向いたままになっている。

## 確かめたこと

| 見たもの | 結果 |
| --- | --- |
| GitHub | 非公開。Issue 0 件、PR 3 件（すべてマージ済み）、ラベルは GitHub の初期 10 個だけ、マイルストーンなし、`main` の保護なし、マージしたブランチの自動削除なし |
| ブランチ | `main` に入っていないチーム時代のものが 13 本 |
| ビルド | `アプリのビルド` は成功した 1 回が 36 分。その前の 2 回は途中で取り消し（計 24 分） |
| 保存 | Actions のキャッシュ 1.6 GB、インストーラー 1 個 81 MB、LFS のモデル 2 個で 60 MB |
| ツールのテスト | `tools/dev-record` 7 件、`tools/glossary-check` 59 件が合格 |
| 文書の相対リンク | 327 個を調べて、切れているものは 0 |
| 旧 `NEMU-Architecture-V2` | 22 文書がすべて `docs/architecture-v2/` に移っている。中身を比べ、14 文書は改行コードのほかに違いがなく、8 文書は移すときの書き足しと読み替えだけが違う |
| 指示の大きさ | `AGENTS.md` 16 KB。書く前に読む決まりの `docs/glossary.md` が 57 KB、`DESIGN.md` 23 KB、`docs/motions.md` 31 KB |

## 見つけた問題

重さは、高＝開発が止まるか情報が漏れる、中＝手戻りになる、低＝分かりにくい。

| # | 重さ | 問題 | 根拠 |
| --- | --- | --- | --- |
| 1 | 高 | Issue のひな形が使うラベル（`機能`・`不具合`・`要相談`・`用語`）が NEMU-Lab にない。付かないまま Issue ができ、Issue マップにも出ない | `.github/ISSUE_TEMPLATE/`、ラベル一覧 |
| 2 | 高 | Issue マップの対象が `p2hacks2026/pre-06`。ログインなしで読む作りなので、非公開の NEMU-Lab は読めない | `tools/issue-canvas/index.html` の `CONFIG` と `fetchAll` |
| 3 | 高 | Issue・PR の控えを GitHub Pages に置くワークフローが残っている。有料のプランにして手で動かすと、非公開の情報が外に出る | `.github/workflows/issue-canvas.yml` |
| 4 | 高 | 用語辞書の見回りの指示書が、大会版に Issue と PR を作り、Discord を読む内容のまま。いまの禁止事項とぶつかる | `tools/glossary-patrol/README.md` |
| 5 | 高 | すべての作業が `PROGRESS.md` の先頭に足すので、並行作業が必ずぶつかる | `AGENTS.md`、`tools/dev-record/check.mjs` |
| 6 | 高 | 着手の印がない。Claude Code と Codex は同じ GitHub アカウントを使うので、担当者の欄では見分けられない | Issue の運用 |
| 7 | 中 | Rust のキャッシュが PR の間で使い回されない。PR で作ったキャッシュはその PR でしか読めず、`main` では実行しないため、新しい PR は毎回 1 から作る | `app-build.yml` |
| 8 | 中 | 画面だけの変更でも、テストより先に Windows の環境一式とインストーラーのビルドが要る | 同上 |
| 9 | 中 | 依存は本文の `Depends on #番号` だけ。循環・存在しない番号・対応しないで閉じた依存先を見つけるものがない。Issue マップは存在しない番号を黙って捨てる | `normalize` |
| 10 | 中 | 不具合と改善の案が Markdown（V2-・RV-）にだけあり、依存・担当・絞り込みが使えない | `KNOWN_ISSUES.md`、`IMPROVEMENTS.md` |
| 11 | 中 | Codex には、始めの案内も push 前の確認もない。Claude Code だけが `.claude/settings.json` で動く | `.claude/`、`.codex/` なし |
| 12 | 中 | push しない限り記録漏れに気づかない。作業の終わりに見るものがない | `hook.mjs` |
| 13 | 中 | `docs/architecture-v2/AGENTS.md` に「push・PR 禁止」「出力は 16 件の Markdown だけ」という旧規則が残る。冒頭で無効と書いてあるが、途中から読むと逆の指示になる | 同ファイル |
| 14 | 中 | `server/` の型チェックと、Python のテスト 2 本が CI で動かない | ワークフロー |
| 15 | 低 | 決定の番号が重なる（015 が 3 件、019・024・026 が 2 件）。013・038 は欠番 | `docs/decisions/` |
| 16 | 低 | ひな形が「ドライブの 02_要件」「チームで確かめる」「NEMU.ボット」を案内する | `feature.yml` |
| 17 | 低 | 「Windows の実行は無料枠を 2 倍使う」は今の料金と合わない（[QUALITY.md](QUALITY.md)） | `app-build.yml`、決定 042 |
| 18 | 低 | Issue マップが Google Fonts を外から読む | `index.html` |
| 19 | 低 | `merge commit だけ` の決まりに対し、リポジトリの設定は squash・rebase も選べる | リポジトリの設定 |

## 分類

| もの | 分類 | 理由 |
| --- | --- | --- |
| PR 単位・merge commit・`main` に直接 push しない | 維持 | 履歴と取り込み（`upstream`）が両立している |
| `docs/decisions/` | 維持 | 1 件 1 ファイルでぶつからない。番号の重なりは、リンクが切れるので直さず、新しいものから重ねない |
| 用語辞書と `tools/glossary-check/` | 維持 | AI を使わず速い。全文を毎回読む決まりだけをやめる |
| `DESIGN.md`・`tokens.css` の一致チェック | 維持 | 見た目の正本が 1 つで、ビルドが確かめている |
| アプリのテスト、`experience` の分離 | 維持 | 速く、架空のデータで動く |
| `docs/evals.md`・`app/evals/` | 維持 | 実際の AI を使うので、本人が頼んだときだけ回す |
| `NEMU_DEV_ROOT` での隔離 | 維持 | 個人の記憶に触れずに試せる |
| `upstream` の push 先の無効化 | 維持 | 事故を防いでいる |
| `AGENTS.md` | 改善 | 毎回要る決まりだけに縮め、詳しいことは必要なときに読む |
| `tools/dev-record/` | 改善 | 考え方は良い。記録を 1 作業 1 ファイルにし、Codex と作業の終わりにも広げる |
| `app-build.yml` | 改善 | 変更内容で動かすものを選び、`main` のキャッシュを使う |
| Issue・PR のひな形 | 改善 | チーム向けの案内を外し、依存は GitHub の機能を使う |
| `docs/architecture-v2/AGENTS.md` | 改善 | いまの決まりだけを残す |
| 開発記録・用語・リンクのチェック | 統合 | 1 つの軽いジョブにまとめる。ジョブごとの切り上げが減る |
| `PROGRESS.md` | 統合 | 過去の記録として残し、新しい記録は `docs/records/` へ |
| `KNOWN_ISSUES.md`・`IMPROVEMENTS.md` | 統合 | 未解決のものは Issue を正本にする。過去の分は記録として残す |
| `tools/issue-canvas/` | 統合 | 色・カード・年表の見せ方は使い、読み込みを手元の認証付きに作り替える |
| `issue-canvas.yml`（Pages） | 廃止候補 | 非公開の情報を公開する経路になる |
| `tools/glossary-patrol/` | 廃止候補 | 対象も書き込み先もチームのもの |
| 着手の予約、依存の検査、引き継ぎ | 新規導入 | 並行作業に要る |
| Codex のフック | 新規導入 | Claude Code と同じ案内にする |
| `tools/nemu-zukan/`・`docs/slides/` | 判断保留 | 発表用。害はないが、使い続けるかは本人が決める（同じ日に決まった。図鑑は使い、スライドは消した） |
| チーム時代のブランチ 13 本 | 判断保留 | 作業の控え。消すと戻しにくい |
| `main` の保護・マージ方法の制限 | 判断保留 | リポジトリの設定なので本人が決める |
