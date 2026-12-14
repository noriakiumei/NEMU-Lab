# ハマりどころ

新しいものを上に書く。直してもう起きなくなったもの、コードを見れば分かるようになったものは消す。

## `cargo check` が `output path is not a writable directory` で止まる

- 起きたこと：`app/src-tauri/` で `cargo check` すると、`num-traits`・`indexmap` などのビルドスクリプトが `output path is not a writable directory` で落ちた。
- 原因：`app/src-tauri/target/` の中のフォルダに、Windows の「読み取り専用」の印が付いていた。`autocfg`（いくつものクレートが使う）は、出力先のフォルダにこの印があると書けないとみなして止まる。
- 解決方法：`app/src-tauri/` の PowerShell で、`target` の中のフォルダから印を外す。
  `Get-ChildItem target -Recurse -Directory -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReadOnly } | ForEach-Object { $_.Attributes = $_.Attributes -bxor [IO.FileAttributes]::ReadOnly }`
  （`attrib -r target /s /d` では外れなかった。`target` を消してビルドし直してもよいが、時間がかかる）
- 関連 Issue / PR：[#430](https://github.com/p2hacks2026/pre-06/issues/430)

## Rust を入れた直後、`cargo`・`rustc` が見つからない

- 起きたこと：`winget` で Rust を入れた直後、そのとき開いていたターミナルで `cargo` と `rustc` が見つからなかった。
- 原因：Rust は `%USERPROFILE%\.cargo\bin` に入る。そこへの PATH は、入れたあとに開いたターミナルにしか効かない。
- 解決方法：ターミナル（VS Code も）を開き直す。開き直せないときは、そのターミナル（PowerShell）で `$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"` を実行する。
- 関連 Issue / PR：[#13](https://github.com/p2hacks2026/pre-06/issues/13)

## 音声入力のテストで「メモリが read になることはできませんでした」と出て落ちる

- 起きたこと：`cargo test --lib hear`（文字起こしのテスト）で、テスト用プログラム `nemu_lib-….exe` が「0x… の命令が 0x0000000000000018 のメモリを参照しました」のダイアログを出して落ちる。直前に `The requested API version [28] is not available ... Current ORT Version is: 1.17.1` と出る。
- 原因：Windows 11 の `C:\Windows\System32\onnxruntime.dll` は Windows 付属の古い版（1.17）。exe の隣に同梱の DLL がないと、sherpa-onnx がこちらを読み、API 28 を取れずにアクセス違反になる。
- 解決方法：`sherpa-onnx-c-api.dll` を遅延読み込みにし、`src/hear/runtime.rs` が使う前に同梱の DLL をフルパスで読み込む。古い版が読まれていたら、落ちずにエラーにする。System32 の DLL は消さない・置きかえない（Windows の機能が使っている）。
- 関連 Issue / PR：`fix/onnxruntime-dll-guard`

## チャットを開くと日本語入力が A（半角英数）になる

- 起きたこと：NEMU. のチャットを開くと、直前のアプリで「あ」にしていても A になる。タスクバーの A を何回か押さないと日本語にならない（X の利用者の報告、12/14）。開発の PC では、前にチャットを「あ」で閉じていたので起きなかった。
- 原因：Windows は日本語入力のオン・オフをウィンドウごとに覚え、新しいウィンドウは A から始まる。直前のアプリの状態は引き継がれない（ふつうの Edge の入力欄でも同じ）。NEMU. を起動するたびにチャットのウィンドウを作り直すので、毎回 A から始まる。
- 解決方法：`app/src-tauri/src/ime.rs`。チャットのウィンドウで最初に入力欄へフォーカスが来たときだけ、変換モードを日本語にしてからオンにする（`WM_IME_CONTROL`。オンを先に送るとすぐ戻る）。それでも戻ったら `VK_IME_ON` を 1 回送る。2 回目からは触らない（使う人が A にしたら A のまま）。
- 関連 Issue / PR：`claude/project-thread-7cwhm3`

## 書き方

### （症状を一言で）

- 起きたこと：
- 原因：
- 解決方法：
- 関連 Issue / PR：
