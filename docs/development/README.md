# NEMU. の開発基盤

NEMU. 全体（人格・記憶・声・AI 連携・箱庭・3D・画面・同期・配布など）に共通の、開発の進め方を決める場所。特定の機能・AI・モデル・人に依存させない。

> 2026-12-17 に設計。`tools/dev/` の道具は [ROADMAP.md](ROADMAP.md) の順に入れている途中。

## どれを読むか

| したいこと | 読むもの |
| --- | --- |
| 作業を始める・終える・中断する・並行で進める | [WORKFLOW.md](WORKFLOW.md) |
| Issue を作る・依存を付ける・Issue マップを見る | [ISSUES.md](ISSUES.md) |
| 記録を書く・文書の置き場所を決める | [RECORDS.md](RECORDS.md) |
| 文書・画面の文言・動きの名前を書く | [WRITING.md](WRITING.md) |
| テストを選ぶ・CI を直す | [QUALITY.md](QUALITY.md) |
| この基盤の問題点・なぜこうしたか | [CURRENT_STATE.md](CURRENT_STATE.md)（2026-12-17 の監査） |
| 導入の順番・リスク・見直し方 | [ROADMAP.md](ROADMAP.md) |

毎回読むのは直下の `AGENTS.md` だけ。ここの文書は、その作業をするときに 1 つだけ開く。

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

## 4 つの原則

1. **1 つの情報の正本は 1 か所**。状態（着手できる・待ち・作業中・完了）は手で書かず、GitHub と Git から計算する。
2. **機械が分かることは機械が集め、AI は判断だけを書く**。変更したファイル・コミット・CI の結果を、記録に書き写さない。
3. **共有のファイルを全員で編集しない**。記録は 1 作業 1 ファイル、予定は Issue にして、並行作業をぶつけない。
4. **軽い変更に手続きを足さない**。Issue は任意のまま。決まりを増やすときは、減らせるものを先に探す。

## 開発領域を足す

[`tools/dev/areas.json`](../../tools/dev/areas.json) に 1 件足して `node tools/dev/dev.mjs labels` を実行する。ラベル・Issue マップの絞り込み・読む文書の案内が、すべてこの 1 か所から決まる。コードは直さない。
