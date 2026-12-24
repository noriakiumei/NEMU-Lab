# 007: 押す場所は Windows UI Automation で先に取り、PowerShell のスクリプトで押す

- 日付：2026-12-07
- 決めた人：未定（[#96](https://github.com/p2hacks2026/pre-06/issues/96) の PR のレビューで決める。案を出したのは AI）
- もとにした資料：[#85](https://github.com/p2hacks2026/pre-06/issues/85) のモック v2（ドライブの「モック」の `NEMU-モック-v2.zip`）

> 2026-12-08 追記：いまこのやり方で押すのは、タスクトレイの定型のデモ（`demo.rs`）だけ。AI に任せる作業は、[011](011-ai-hand-mcp.md) の NEMU.の手のパーツ（UI Automation のパターン・Chrome DevTools Protocol・画像の座標）で押す。

## 決めたこと

- 押す場所（Chrome の「新しいタブ」ボタン、アドレスバー）は、押す前に Windows UI Automation で探し、画面の物理ピクセルの座標を取る。押す直前に、場所が変わっていないか・その点を受け取るのが Chrome かをもう一度確かめてから、マウスを動かして左クリックし、マウスを元の場所に戻す。
- UI Automation とクリックは、#85 のモックのスクリプトを移した PowerShell（`app/src-tauri/scripts/chrome.ps1`）で行う。Rust（`app/src-tauri/src/chrome.rs`）はそれを呼び、JSON で結果を受け取る。
- 操作する Chrome は、使う人の Chrome とは別のプロフィールで NEMU. が開く。使う人のログインや履歴には触らない。
- ~~押す前に、使う人が NEMU. をクリックして承認する。承認がなければ押さない（60 秒でやめる）。~~ 変更：2026-12-07、押す前の承認をやめた（こうのすけ「いちいちユーザーに聞かなくていい」、[#14](https://github.com/p2hacks2026/pre-06/issues/14)）。止めたいときは NEMU. をクリックする（AI に任せているとき）。
- 文字を入れるときは、キーを1つずつ送らずに UI Automation（ValuePattern）でアドレスバーに入れ、Enter を押す。入ったか・検索の結果が出たか（Chrome のタイトルに言葉が入ったか）を確かめ、だめならエラーにする。日本語入力がオンでも同じ結果になり、使う人のクリップボードにも触らない。
  - 変更：2026-12-08、AI が全身で操作するときは実際のキーボード入力として Unicode のキーイベントを送る。裏操作と既存の定型デモはそれぞれの入力経路を使う。[015](015-foreground-action-motions.md)

## 理由

- #85 で、このやり方が Windows の実機で動くことを確かめ済み。同じスクリプトを使えば、確かめた結果をそのまま引き継げる。
- Rust から UI Automation を直接呼ぶ（`windows` クレート）より、足すものが少ない。Cargo の依存も増えない。
- モックの Node のサーバー・HTTP のポーリング・Playwright は持ち込まない。`app/` の頭は Rust で、体とのやりとりは `body-command` と `body_event`（[005](005-body-messages.md)）なので、それに合わせた。

## 検討したほかの案

- Rust の `windows` クレートで UI Automation を直接呼ぶ：PowerShell を起動する時間（1 回 0.5〜1 秒）がなくなる。COM の扱いでコードが長くなり、#85 で確かめたものから離れる。遅さが気になったら、こちらに移す。
- Playwright で Chrome を動かす（モック v2 と同じ）：Node のサーバーが要り、アプリに入れるとインストーラーが大きくなる。

## 影響（変わること・注意すること）

- 押すたびに PowerShell を起動するので、手が届いてからクリックまで 0.5〜1 秒かかる。そのあいだ、体は押したまま待つ（`pressAt` → `touched` → `release`）。
- 探せるのは、いまは Chrome の「新しいタブ」とアドレスバーだけ（英語と日本語の表示名で探す）。押す場所を増やすときは、`chrome.ps1` の `$names` に足す。AI が画面を見て押す場所を決めるのは [#36](https://github.com/p2hacks2026/pre-06/issues/36)。
- 押す場所に NEMU. の手が重なるので、押している途中は、クリックをいつも下のアプリに通す（`app/src/click-through.ts`）。
- （承認があったころ）承認のクリックのあと、マウスは NEMU. の上に残る。そのあいだ NEMU. のウィンドウはクリックを受け取る形なので、スクリプトの「隠れていないか」の確かめでは、NEMU. のウィンドウを数えない。
