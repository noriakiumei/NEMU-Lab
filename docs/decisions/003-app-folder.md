# 003: アプリ本体のコードは `app/` に置く

- 日付：2026-12-07
- 決めた人：未定（[#13](https://github.com/p2hacks2026/pre-06/issues/13) の PR のレビューで決める。案を出したのは AI）
- 前の決定：[001: フレームワークは Tauri 2](001-use-tauri.md)、[002: バックエンドは Rust](002-use-rust-backend.md)

## 決めたこと

NEMU. のアプリ本体は `app/` に置く。フロントエンド（TypeScript）は `app/src/`、バックエンド（Rust）は `app/src-tauri/`。`npm run app` などのコマンドは `app/` で実行する。

## 理由

- リポジトリの直下には、アピールシート（`README.md`）と `docs/`・`tools/`・`prototypes/` がある。アプリを `app/` にまとめると、審査されるアプリのコードがどこにあるかが、開いてすぐ分かる。
- 試作（`prototypes/tauri-click-through/`）と同じ並び（フォルダの中に `package.json` と `src-tauri/`）なので、試作を動かした人は同じ手順で動かせる。

## 検討したほかの案

- リポジトリの直下に置く：clone してすぐ `npm install` できる。ただし直下に設定ファイルが増え、`README.md` や `docs/` と混ざる。
- 試作のフォルダをそのまま本番にする：`prototypes/` という名前が中身と合わなくなる。

## 影響（変わること・注意すること）

- コマンドは `app/` に入ってから実行する。`AGENTS.md` の「技術スタック」と `docs/setup.md` に書いた。
- 試作（`prototypes/tauri-click-through/`）は残してある。デモ機の検証（[#28](https://github.com/p2hacks2026/pre-06/issues/28)）と決定記録 001 が参照しているため。#28 が終わったら、「整理：」の PR で消す。
