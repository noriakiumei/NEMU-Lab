# 043: 開発基盤を、Issue・1 作業 1 ファイルの記録・共通の道具で作り直す

- 日付：2026-12-17
- 決めた人：タコ山田（特定の機能や AI に依存しない基盤にすること、記録を GitHub に一元化して自動で残すこと、外部に公開しないこと）。下のやり方は AI が選んだ

## 決めたこと

- 予定・不具合・依存の正本は GitHub Issues。親子と依存は GitHub の機能を使い、状態は `tools/dev/` が計算する
- 着手は `refs/claims/issue-<番号>` で予約する
- 開発記録は `docs/records/` に 1 作業 1 ファイル
- `AGENTS.md` は 8 KB までにし、詳しいことは `docs/development/` に置く
- Issue マップは手元だけで表示する

## 理由

[監査](../development/CURRENT_STATE.md)で、記録が 1 つのファイルに集まること、着手の印がないこと、Issue まわりが大会版を向いていることが、並行開発の妨げになると分かった。

## 検討したほかの案

- GitHub Projects：状態を手で動かすので、同じ情報が 2 か所になる
- ラベルや担当者での着手の印：同時に付けられる。Claude Code と Codex は同じアカウントなので見分けられない
- 記録を PR の本文だけにする：clone しただけでは読めず、オフラインの AI が再開できない
- GitHub Pages の Issue マップ：非公開の情報が外に出る

## 影響（変わること・注意すること）

- `docs/architecture-v2/` の `PROGRESS`・`KNOWN_ISSUES` などには、もう足さない
- 着手の予約は GitHub の画面に出ない。Issue のコメントと Issue マップで見る
