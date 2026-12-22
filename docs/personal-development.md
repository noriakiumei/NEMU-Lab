# 個人開発版（NEMU-Lab）の運用

NEMU-Lab（`noriakiumei/NEMU-Lab`、非公開）は、NEMU. の個人開発版の正本。チーム版 `OyasumiDopaTec/NEMU` の `main`（`654a465`）を、2026-12-17 に Git の履歴ごと複製して始めた（フォークではない独立したリポジトリ）。

## リモート

| 名前 | URL | 使い方 |
| --- | --- | --- |
| `origin` | https://github.com/noriakiumei/NEMU-Lab.git | push・PR・マージの先 |
| `upstream` | https://github.com/OyasumiDopaTec/NEMU.git | チーム版。取得だけ（push 先は `DISABLED_NO_PUSH`） |

`p2hacks2026/pre-06`（大会の提出版）には書き込まない。

## ブランチ

| ブランチ | 中身 |
| --- | --- |
| `main` | 安定した個人開発版。PR だけで変える（直接 push しない） |
| `feature/*` | 新しい機能 |
| `fix/*` | 不具合の修正 |
| `chore/*` | 開発環境・ドキュメントの整備 |
| `experiment/*` | 試し。マージしなくてよい |

PR は merge commit でマージする（コミットの履歴を残す）。チーム版から持ってきた未マージのブランチ（`feature/138-agent-chat` など）は、チーム時代の作業の控え。

## 別の PC で始める

```bash
git lfs install
git clone https://github.com/noriakiumei/NEMU-Lab.git
cd NEMU-Lab
git remote add upstream https://github.com/OyasumiDopaTec/NEMU.git
git remote set-url --push upstream DISABLED_NO_PUSH
gh repo set-default noriakiumei/NEMU-Lab
```

最後の行が要る理由：`upstream` という名前のリモートがあると、`-R` を付けない `gh` の書き込み（PR のマージ・Issue の作成など）は、チーム版を書き先に選ぶ。AI のフックは、書き先のない `gh` の書き込みを止める。

そのあとは [`setup.md`](setup.md) の「入れるもの」「起動する」。Claude Code・Codex のどちらでも、直下の `AGENTS.md` から読み始める。

## 開発の進め方と記録

[`docs/development/`](development/README.md)。clone すれば、Claude Code・Codex のフックと CI のチェックもそのまま使える（Codex は、はじめに `/hooks` で信頼を許可する）。AI は、上のフォルダではなく **NEMU-Lab のフォルダで開く**。上で開くと、決まりもフックも読まれない。

## チーム版の変更を取り込む（必要なときだけ）

```bash
git fetch upstream
git switch -c chore/sync-upstream-<日付> main
git merge upstream/main     # 履歴を残すため merge にする
```

ぶつかったら個人開発版の変更を優先しつつ、チーム版の修正を消さないように解き、PR にしてテストしてからマージする。

## チーム版へ還元する（本人が明示したときだけ）

個人開発の変更は、自動ではチーム版に入らない。還元するときは、本人の指示を受けてから、必要なコミットだけを `upstream/main` から切ったブランチに `git cherry-pick` し、チーム版の手順（チーム版の `AGENTS.md`）で PR を出す。

## GitHub Actions

| ワークフロー | いつ動くか | チーム版からの変更 |
| --- | --- | --- |
| `app-build.yml`（アプリのビルド） | `app/`・`server/` が変わる PR、`main` の `Cargo.lock` の変更、手動。変わったものに要るジョブだけ（[QUALITY](development/QUALITY.md)） | Releases への公開・Discord への通知を外した。インストーラーは Artifacts |
| `check.yml`（軽いチェック） | すべての PR | 用語辞書のチェックに、開発記録・秘密の文字・文書のリンク・道具のテストを足して 1 つにした |
| `discord.yml`（Discord） | 手動だけ | 足した。「Umaのサーバー」の「nemu」チャンネルを読む・書く（[使い方](../tools/discord/README.md)） |
| `glossary-issue.yml`（Issue の用語辞書チェック） | Issue、`main` の用語辞書の変更 | そのまま（自分のリポジトリの Issue にコメントするだけ） |
| `issue-canvas.yml`（Pages の公開） | — | 消した（非公開の Issue・PR が公開の場所に出る経路になるため）。Issue マップは `node tools/dev/dev.mjs map` で手元に出す |
| `nemu.yml`（NEMU.ボット） | — | 消した（チームの Discord に書くため） |

シークレットは、Environment「discord」に置く「Umaのサーバー」のボットの `DISCORD_BOT_TOKEN` だけ。チーム版のシークレット・Webhook を登録しない。
