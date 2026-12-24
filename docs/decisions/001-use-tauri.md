# 001: デスクトップアプリのフレームワークは Tauri 2 にする

- 日付：2026-12-06
- 決めた人：タコ山田（noriakiumei）。試作 #9 が動いたので一旦決定
- 話し合い：[#8](https://github.com/p2hacks2026/pre-06/issues/8)、試作 [#9](https://github.com/p2hacks2026/pre-06/issues/9)（[PR #10](https://github.com/p2hacks2026/pre-06/pull/10)）、比べた資料「[提案：NEMU. の土台を Tauri＋Rust にする](https://docs.google.com/document/d/1z2FmgKF2khofi9DeniZWTOcpF1TzXLgcPmduleMFpDI/edit)」

## 決めたこと

NEMU. のデスクトップアプリは Tauri 2 で作る。フロントエンドは試作と同じ TypeScript＋Vite＋three.js（`@pixiv/three-vrm` で VRM を出す）。

バックエンドの言語（Rust か Node.js か）と TTS は、この決定とは別に決める。

## 理由

いちばん心配だった「透明なウィンドウに VRM を出し、NEMU. の外のクリックを下のアプリに通す」が、試作 #9 で Tauri でも動いたため。こうのすけのノート PC（Windows 11）で次を確かめた。

- NEMU. の外のクリックは下のアプリに届く。NEMU. の上はクリック・ドラッグできる
- 拡大率 100%・125%・150% でずれない
- 透明な部分が黒くなる不具合（Windows 10 で報告あり、tauri#15947）は出なかった

試作の範囲では Tauri で困るところはなかった。

## 検討したほかの案

- Electron：`setIgnoreMouseEvents(true, { forward: true })` でクリック透過がそのまま書ける。Tauri の試作がだめだったときの代わりとしていた。試作が動いたので選ばない。

## 影響（変わること・注意すること）

- Tauri には Electron の `forward: true` にあたる機能がない。Rust 側が約 60 回/秒 マウスの位置をフロントエンドに送り、フロントエンドがそのピクセルが透明かどうかでクリック透過を切り替える。しくみは `prototypes/tauri-click-through/README.md`。
- 切り替えすぎると Windows 10 で透明な部分が黒くなる報告があるため、同じ判定が2回続いたときだけ切り替えている。本番でもこの工夫を残す。
- 開発する人は Rust と C++ のビルドツール、Node.js 22 以上が要る。手順は `docs/setup.md` に書く。

## まだ確かめていないこと

- **デモ機での透明な部分の表示。** 確かめたのは Windows 11 だけ。デモ機が Windows 10 なら、そこで `prototypes/tauri-click-through` を起動し、NEMU. の上と外をしばらく行き来して、透明な部分が黒くならないかを見る。黒くなったら、この決定を見直す（切り替えの間隔を広げる、Electron に戻す、など）。
