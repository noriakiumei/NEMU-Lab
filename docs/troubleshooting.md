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

## チャットを開いたときや送信したときに日本語入力が A（半角英数）に戻る

- 一部の Windows 環境で、チャットを開くと A になり、タスクバーの A を何回か押さないと日本語にならない。送信時にも A に戻るとの報告がある（12/14）。
- Microsoft IME では、直前のアプリが「あ」でもチャットが A で開くことを確認した。送信時に戻る原因は未確認。
- 初回は入力欄にフォーカスが来たら、IME がオフの場合に変換モードを日本語にしてからオンにする。すぐにオフに戻った場合だけ `VK_IME_ON` を一度送る。
- 送信ボタンをクリックしても入力欄にフォーカスを残す。送信直前に日本語入力を確認できた場合だけ、送信直後にオフに戻った IME をオンにする。次の入力やフォーカス移動があれば再試行をやめる。返信時にフォーカスを取り戻さない。
- 確認するときは Microsoft IME と Google 日本語入力で、起動直後、変換確定、Enter 送信、ボタン送信、返信後に続けて打つ文字を比べる。手動で A にして送った場合は A のままになることも確認する。
- 関連 PR：#686

## 書き方

### （症状を一言で）

- 起きたこと：
- 原因：
- 解決方法：
- 関連 Issue / PR：
