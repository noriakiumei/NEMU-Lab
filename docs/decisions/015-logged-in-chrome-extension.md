# 015: ふだんの Chrome（ログインしたまま）は、NEMU. の Chrome 拡張を通して操作する

- 日付：2026-12-08
- 決めた人：未定（PR のレビューで決める。案を出したのは AI。頼んだのはこうのすけ「既存のログイン済みクロームを使った操作とかはできないの？」「つくっちゃって」）
- もとにした資料：[011: AI が使う NEMU.の手のパーツ](011-ai-hand-mcp.md)

## 決めたこと

- ふだんの Chrome に入れる、NEMU. の Chrome 拡張（Manifest V3、`app/chrome-extension/`）を作る。拡張は `chrome.debugger` でタブに Chrome DevTools Protocol の命令を送り、`chrome.tabs` でタブの一覧を返す。
- 拡張と NEMU. は、NEMU. が `127.0.0.1:47615` で待つ WebSocket でつなぐ（`app/src-tauri/src/extension.rs`）。拡張のほうからつなぎにくる。NEMU. は Origin が NEMU. の拡張（`chrome-extension://oeokmeacgdlpgmnbiiajpfpjabclhfmi`）のものだけ受け付ける。
- 専用の Chrome への命令（`cdp.rs`）は、そのまま拡張にも送れるようにした（`Cdp::extension`）。押す・打つ・Enter・スクロール・撮るは、専用の Chrome と同じ作り。
- ふだんの Chrome のタブは、UI Automation ではなくページのスクリプト（`scripts/read-page.js`）で読む（`tab.rs`）。
- 専用の Chrome（0 番）は残す。拡張が入っていない PC と、使う人のログインを使いたくないときのため。
- 拡張のファイルはアプリに入れ（`include_bytes!`）、NEMU. 専用フォルダの `chrome-extension` に書き出す。使う人はそれを「パッケージ化されていない拡張機能」として入れる（タスクトレイの「ふだんの Chrome とつなぐ」が、フォルダと拡張機能の画面を開く）。

## 理由

- Chrome 136 から、ふだんのプロフィールでは `--remote-debugging-port` が開かない。プロフィールをコピーしても、Cookie はアプリに結びついた暗号化（App-Bound Encryption）で使えない。ログインしたままの Chrome を外から動かせるのは、拡張の `chrome.debugger` だけ（Claude in Chrome と同じ形）。
- `chrome.debugger` なら、タブが後ろにあっても、ウィンドウが隠れていても操作できる。UI Automation は前に出ているタブしか読めない。
- Native Messaging は、Chrome が別のプログラムを起動する形で、動いている NEMU. につなぐには、そのプログラムからさらに NEMU. につなぐ必要がある。レジストリへの登録もいる。WebSocket なら、NEMU. が待っていれば拡張が直接つなげ、インストーラーで登録するものもない。
- 拡張の Service Worker は、WebSocket でやりとりしているあいだは止まらない（Chrome 116 から）。20 秒ごとに ping を送り、NEMU. が起動していないあいだは `chrome.alarms` で 30 秒ごとにつなぎ直す。
- Web のページも `ws://127.0.0.1` につなげるが、Origin を偽れないので、Origin で NEMU. の拡張だけにできる。

## 検討したほかの案

- ふだんのプロフィールを `--remote-debugging-port` で開く：Chrome 136 から開かない。
- Native Messaging：上の理由で、手間が増えるわりに得がない。
- Chrome ウェブストアに出す：使う人は「追加」を押すだけで入れられる（デベロッパーモードがいらない）。開発者の登録（5 ドル）と審査がいるので、出すかは人が決める。出しても、この作り（WebSocket・ID の固定）はそのまま使える。
- インストーラーで拡張を自動で入れる：Windows の Chrome は、ウェブストアにない拡張をレジストリやポリシーで入れさせない（ドメインに参加した PC だけ）。

## 影響（変わること・注意すること）

- 拡張がつながっているあいだ、`list_windows` には Chrome のウィンドウの代わりに、ふだんの Chrome のタブと「新しいタブを開く」が出る。AI への頼み方は「ふだんの Chrome があればそちらを使う」に変えた。
- 操作しているあいだ、Chrome に「デバッグを開始しました」の帯が出る（`chrome.debugger` の決まり。AI の作業が終わると外す）。
- 新しいタブは NEMU. 用のウィンドウ（フォーカスを取らない）に開く。ほかのウィンドウに完全に隠れたり、最小化したりすると、Chrome が描くのを止めるので、`see` と作業中の画面の画像は撮れないことがある（読む・押す・打つはできる）。
- ちがうオリジンの iframe の中（埋め込みの決済フォームなど）は読めない。読めないものは `see` と `click_at` で押す。
- ポート 47615 をほかのアプリが使っていると、つながらない。
