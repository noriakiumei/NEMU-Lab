# 026: どのアプリからでもチャットを開くキーは Ctrl+Alt+N にし、Tauri の global-shortcut プラグインで登録する

- 日付：2026-12-10
- 決めた人：miura201（#430 で「ほかのアプリと被ったら困る」）。キーと作り方は AI が選んだ
- Issue：#430

## 決めたこと

- チャットを開く・閉じるショートカットキーは **Ctrl+Alt+N**（N は NEMU. の N）
- 登録には Tauri の公式プラグイン `tauri-plugin-global-shortcut` を使う（`app/src-tauri/src/shortcut.rs`）。Rust 側だけで使い、フロントエンドからは呼ばない

## 理由

- Ctrl+Alt+N は、Windows と、よく使うアプリ（Chrome・Edge・エクスプローラー・Office・VS Code）の既定では使われていない
- N で NEMU. と結びつけて覚えやすい
- プラグインは Tauri の公式で、キーの登録と解除、押したときの受け取りをまとめてやってくれる。Win32 の RegisterHotKey を自分で書くより短い

## 検討したほかの案

| キー | 見送った理由 |
| --- | --- |
| Ctrl+Shift+N | Chrome・Edge のシークレットウィンドウ、エクスプローラーの新しいフォルダ、VS Code の新しいウィンドウとぶつかる |
| Alt+Space | Windows のウィンドウのメニュー（最小化・閉じるなど）とぶつかる |
| Ctrl+Space | IME の切り替えや、VS Code の入力の候補とぶつかる |
| Win+N | Windows 11 の通知センター。Win＋文字のキーは、ほとんど Windows が使っている |
| Ctrl+Alt+Space | 空いているが、NEMU. と結びつかず覚えにくい |
| Ctrl+Shift+Alt+N | ぶつかりにくいが、4つ同時に押すのは手間 |

## 影響（変わること・注意すること）

- NEMU. が動いているあいだ、Ctrl+Alt+N はほかのアプリに届かない
- ほかのアプリがもう Ctrl+Alt+N を登録していると、NEMU. は登録できない。そのときは NEMU. が「困った」の状態でそう言う
- キーを使う人が変えられるようにするかは、まだ決めていない
