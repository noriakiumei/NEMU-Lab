# 002: バックエンドの言語は Rust にする

- 日付：2026-12-06
- 決めた人：タコ山田（noriakiumei）。一旦この方針で進める
- 前の決定：[001: フレームワークは Tauri 2](001-use-tauri.md)

## 決めたこと

NEMU. のバックエンド（画面の裏で動く部分）は Rust で書き、Tauri のアプリ（`src-tauri/`）の中にまとめる。フロントエンドは 001 のとおり TypeScript のまま。

## 理由

- Tauri のバックエンドはもともと Rust なので、別のプロセスを立てずに1つのアプリにまとまる。配るファイルも1つで済む。
- 試作 #9 のクリック透過も、すでに Rust（`prototypes/tauri-click-through/src-tauri/src/lib.rs`）で書いて動いている。

## 検討したほかの案

- Node.js（TypeScript）：AI の公式 SDK や discord.js などの情報が多く、フロントエンドと同じ言語で書ける。作れる日が 12/7〜12/11 の5日しかないことも考えると、こちらを勧める意見もあった。Tauri と組み合わせると、Node.js を別のプロセス（sidecar）として同梱する必要がある。

## 影響（変わること・注意すること）

部品ごとの候補（要件定義 7 章の表から、Rust にしたときのもの）：

- 頭（AI）：Claude Code・Codex の CLI を Rust から子プロセスとして呼ぶ
- NEMU.の手のパーツ（PC の操作）：マウスとキーは `enigo`、ボタンの位置は Windows の UI Automation（`windows` クレート）
- Discord（段階2）：`serenity`
- 記憶（段階2）：最初は JSON ファイル（`serde_json`）、増えたら SQLite（`rusqlite`）

気をつけること：

- Node.js より例や情報が少なく、ビルドにも時間がかかる。詰まったら早めに `docs/troubleshooting.md` に書き、チームに共有する。
- NEMU.の手のパーツ（MCP サーバー）を Rust で書く例は少ない。「AI が押す前に、押す場所を受け取れるか」は、早めに小さく試す。
- 開発する人は全員 Rust のビルド環境が要る（手順は試作の README と `docs/setup.md`）。
