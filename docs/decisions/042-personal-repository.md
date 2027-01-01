# 042: 個人開発版を、チーム版の履歴ごと独立したリポジトリ（NEMU-Lab）にする

- 日付：2026-12-17
- 変更：2026-12-17、開発記録の置き場所と更新漏れのチェックを [043](043-development-foundation.md) に替えた
- 決めた人：タコ山田（個人の非公開リポジトリで続けること、チーム版・大会版に書き込まないこと、設計資料と開発記録を GitHub に一元化すること）。下のやり方は AI が選んだ

## 決めたこと

- `noriakiumei/NEMU-Lab`（非公開）を個人開発の正本にする。チーム版 `OyasumiDopaTec/NEMU` の `main`（654a465）を、コミットのハッシュを変えずに複製した
- チーム版は `upstream` として取得だけに使い、push 先を `DISABLED_NO_PUSH` にする。取り込みは merge、還元は本人が明示したときだけ cherry-pick（[personal-development.md](../personal-development.md)）
- PR は merge commit でマージする
- チームの自動化（NEMU.ボット、Releases への公開、Pages の自動公開）を外し、テスト・ビルド・用語のチェックは残す。Actions で使えるのは GitHub 公式と、固定した `Swatinem/rust-cache` だけにする
- 設計資料と開発記録は `docs/architecture-v2/` だけに置き、コードと同じ PR で更新する。更新漏れは CI と Claude Code のフックで見る
- `cargo fmt` は中核のクレート（`app/src-tauri/experience/`）だけで保つ

## 理由

- フォークは組織の設定で使えない。ハッシュをそのまま残せば、あとから `git merge upstream/main` と cherry-pick がふつうに使える
- 記録を人の指示に頼ると漏れる。AI を使わない文字のチェックなら、費用も時間もほとんどかからない
- アプリ本体を整形すると 1,289 か所が変わり、チーム版を取り込むたびにぶつかる

## 検討したほかの案

- 記録のチェックで、すべての文書の更新を求める：形だけの更新が増える。求めるのは `PROGRESS.md` の 1 件だけにし、要らないときは理由を書けば通る
- `main` への push でもインストーラーを作る：Windows の実行は無料枠を 2 倍使う。手で動かせば作れる

## 影響（変わること・注意すること）

- 古い文書の `#番号` は、大会版（`p2hacks2026/pre-06`）の Issue・PR を指す
- インストーラーは Artifacts から落とす（GitHub へのログインが要る）
- 大会版の #686（日本語入力）は V2 の統合と一緒に入った。チーム版の `main` には、この時点で入っていない
