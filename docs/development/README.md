# NEMU. の開発基盤

NEMU. 全体（人格・記憶・声・AI 連携・箱庭・3D・画面・同期・配布など）に共通の、開発の進め方を決める場所。特定の機能・AI・モデル・人に依存させない。

## 使い方（本人向け）

1. Claude Code か Codex を、**NEMU-Lab のフォルダで開く**。親のフォルダで開くと、決まりもフックも読み込まれない。Codex は、はじめに `/hooks` でフックを許可する。
2. ふつうに頼む。「#12 を進めて」「続きをやって」「次は何がいい？」で通じる。記録・テスト選び・引き継ぎは、頼まなくても行う決まりにしてある。
3. 全体を見たいときは、ターミナルで次を実行する。ブラウザに Issue マップが開く（この PC だけ）。

```powershell
node tools/dev/dev.mjs map
```

| したいこと | すること |
| --- | --- |
| 思いつき・不具合を残す | 「Issue にして」と頼む |
| 2 つの AI を同時に使う | 別の Issue を頼む。同じ Issue は、あとから始めたほうが止まる |
| 途中で AI を替える | 「引き継げる形で止めて」と頼み、別の AI に「続きをやって」と頼む |
| 画面だけの変更を、インストーラーで試す | 「インストーラーを作って」と頼む（GitHub で約 10〜40 分） |
| NEMU. 図鑑（動き・できること・進み具合）を見る | `node tools/dev/dev.mjs zukan`（この PC だけに開く。初めは 1 分ほどかかる） |
| 自分が決めることを見る | Issue マップの「本人が決めること」 |

## どれを読むか

| したいこと | 読むもの |
| --- | --- |
| 作業を始める・終える・中断する・並行で進める | [WORKFLOW.md](WORKFLOW.md) |
| 着手の予約が取れない・引き取る・壊れた | [CLAIMS.md](CLAIMS.md) |
| Issue を作る・依存を付ける・Issue マップを見る | [ISSUES.md](ISSUES.md) |
| 記録を書く・文書の置き場所を決める | [RECORDS.md](RECORDS.md) |
| 文書・画面の文言・動きの名前を書く | [WRITING.md](WRITING.md) |
| テストを選ぶ・CI を直す | [QUALITY.md](QUALITY.md) |
| リスク・続けて直すきっかけ・バックアップと復旧 | [ROADMAP.md](ROADMAP.md) |

毎回読むのは直下の `AGENTS.md` だけ。ふだんの手順は Skills（`lab-work` など）にある。ここの文書は、その作業をするときに、要る見出しだけを開く。

**過去の資料**（作業の決まりとして読まない。なぜ今の形にしたかを追うときだけ）：

| 資料 | 中身 |
| --- | --- |
| [CURRENT_STATE.md](CURRENT_STATE.md) | 2026-12-17 の監査（`62bea8a`）の控え |
| [FOUNDATION.md](FOUNDATION.md) | 信頼性の直し（#32、INF-001〜008）の設計の控え。決まりはすべて上の文書に入った |
| [ISSUE-PLAN.md](ISSUE-PLAN.md) | 仮 ID（`INF-…`・`VOI-…` など）と Issue 番号の対応、未承認のアプリの案 |
| `docs/records/` | 作業ごとの記録。始めるときは `status` が出す新しい記録と再開地点だけを読む |

## 全体像

```mermaid
flowchart LR
  I["GitHub Issues<br>予定・親子・依存・不具合"] --> S["着手<br>tools/dev start"]
  S --> W["worktree とブランチ<br>1 作業 1 つ"]
  W --> P["PR<br>差分・確認・CI"]
  P --> M["main"]
  W --> R["docs/records/<br>1 作業 1 ファイル"]
  R --> P
  I --> V["Issue マップ<br>手元だけで表示"]
  P --> V
```

## 7 つの層

AI の外側のしくみを、役割ごとに 1 か所に置く。直すときは、その層の場所だけを直す。[決定 047](../decisions/047-harness-layers.md)。

| 層 | 置き場所 | 効き方 |
| --- | --- | --- |
| 1. 推論の深さ | `tools/dev/lib/level.mjs`、Skill と係の `effort` | `dev.mjs level` が深さと手順を出す |
| 2. 記憶 | `AGENTS.md`（毎回・8 KB まで）、`docs/development/`（要るときだけ） | お願い。長い作業の途中で忘れることがある |
| 3. 手順 | `.agents/skills/`（正本）、`.claude/skills/`（写し。`dev.mjs skills`） | 使うときだけ読む。毎回読むのは名前と説明だけ |
| 4. 道具 | 置かない（MCP なし）。`gh` と `dev.mjs` だけ | フックが、外に届く操作を止める |
| 5. 分担 | `.claude/agents/`・`.codex/agents/` の `lab-reviewer` | 重い作業だけ。Claude Code では書き換える道具を渡さない |
| 6. 安全 | `tools/dev/lib/guard.mjs`・`hook.mjs`、`.claude/settings.json` の禁止、GitHub のルール | 必ず動く。破られたら困ることはここに置く |
| 7. 完了 | `dev.mjs test`・`done`・`ci` | 事実で決める。AI の申告を合格にしない |

効き目は `node tools/dev/dev.mjs usage --since <日付>` で、実際のセッションのトークンを数えて見る。トークンの 60％ 削減は、完了の条件ではなく、続けて見ていく改善の指標（本人の決定、2026-12-19）。実測と見込みを分けて書き、安全と品質の決まりを、削減のために緩めない。

## 親と子

進め方の道具（`tools/dev/` の `local.mjs`・`areas.json`・`supply.*`・`tests/` を除く部分）、`tools/glossary-check/`（`code_map.py`・`test_checks.py` を除く）、`tools/discord/`、Skills、共通の用語辞書の正本は、親の [study-plan](https://github.com/noriakiumei/study-plan) にある。ここにあるのは写しで、直すと `node tools/kit/kit.mjs check` が落ちる。このリポジトリだけの設定は `tools/dev/local.mjs` に書く。直したいことは、`親へ` のラベルの Issue にする。

## 4 つの原則

1. **1 つの情報の正本は 1 か所**。状態（着手できる・待ち・作業中・完了）は手で書かず、GitHub と Git から計算する。
2. **機械が分かることは機械が集め、AI は判断だけを書く**。変更したファイル・コミット・CI の結果を、記録に書き写さない。
3. **共有のファイルを全員で編集しない**。記録は 1 作業 1 ファイル、予定は Issue にして、並行作業をぶつけない。
4. **軽い変更に手続きを足さない**。Issue は任意のまま。決まりを増やすときは、減らせるものを先に探す。

## 開発領域を足す

[`tools/dev/areas.json`](../../tools/dev/areas.json) に 1 件足す（`key`・`name`・`color`・`docs`・`paths`）。ラベル・Issue マップの絞り込み・`start` の「先に読むもの」・記録の「領域の仕様」が、すべてこの 1 か所から決まる。コードは直さない。

1. `docs` に書く仕様の文書を先に作る（なければ `repo.test.mjs` が落ちる）。`paths` もあるものだけ。
2. `node tools/dev/dev.mjs test` を通す。
3. GitHub のラベルは `node tools/dev/dev.mjs labels` で足す（本人の承認が要る操作。消しはしない）。
4. 新しい最上位のフォルダを作ったときだけ、テストの選び方（`local.mjs` の `LIGHT_ONLY` か検査の条件）に足す。`plan.test.mjs` が分類漏れを知らせる。

Issue のひな形・決まりの文書・フックは、領域の一覧を持たないので直さない（2026-12-18 に試した。`areas.json` だけを変えると、落ちるのは文書がないときの 1 件だけ）。
