# 005: 体とバックエンドのメッセージは、`type` で分ける1つの形にする

- 日付：2026-12-07
- 決めた人：未定（[#13](https://github.com/p2hacks2026/pre-06/issues/13) の PR のレビューで決める。案を出したのは AI）
- もとにした資料：[開発ロードマップ](https://docs.google.com/document/d/1dUzV1gZ1YA06FZou2PKfc31ZDGXSEtoV196vi1jxDwQ/edit) 図R-6（メッセージの例）、[提案：土台を Tauri＋Rust にする](https://docs.google.com/document/d/1z2FmgKF2khofi9DeniZWTOcpF1TzXLgcPmduleMFpDI/edit) 7章

## 決めたこと

体（フロントエンド）とバックエンド（Rust）は、JSON の `type` で指示や通知の種類を区別する。通り道は向きごとに1本ずつある。

| 向き | 通り道 | メッセージの例 |
| --- | --- | --- |
| バックエンド → 体 | Tauri イベント `body-command` のペイロードに `BodyCommand` を載せる | `walkTo`、`say`、`pressAt`、`release`、`cancelPress` |
| 体 → バックエンド | Tauri コマンド `body_event` の引数 `event` に `BodyEvent` を渡す | `ready`、`clicked`、`touched`、`done` |

全種類と各項目の定義は [Rust の型](../../app/src-tauri/src/messages.rs) と [TypeScript の型](../../app/src/messages.ts) にある。座標の原点は NEMU. のウィンドウの左上で、単位は CSS ピクセル、下向きが正の `y`。たとえば `walkTo` は今の高さで指定した `x` まで歩き、`moveTo` は `y` も使って足もとの高さを変える。

## 押すときの指示と返事

1. バックエンドは対象を確かめ、`pressAt` を送る。たとえば `{"type":"pressAt","id":17,"x":120.5,"y":64.25,"adaptive":true}`。この `id` で動きと返事を対応づける。`id` がない指示では、体は `touched` も `done` も送らない。
2. 手が届くと、体が `{"type":"touched","id":17}` を返す。バックエンドは同じ `id` の動きが止まっていないか、対象がまだ押せるかを確かめてから、入力を1回送る。別の `id` の通知は読み飛ばす。同じ `id` の `done` が `touched` より先に来たら、入力を送らずに終了する。
3. 入力を送ったら、バックエンドは `{"type":"release","id":17}` を送り、手や体が戻るのを待たずに次へ進む。体が動きを終えると `{"type":"done","id":17,"interrupted":false}` を返す。`interrupted` は必須の真偽値で、動きを中断したときは `true`。入力の成否はバックエンド側で判断する。

手を伸ばしている途中、または入力直前の確認で対象が消えた場合、バックエンドは `{"type":"cancelPress","id":17}` を送る。体は同じ `id` の動きだけを対象にし、指が届いた後なら `release` と同じように手を戻す。接触を待ってタイムアウトした場合は `release` を送って終了する。詳しい分岐と入力回数のテストは [perform.rs](../../app/src-tauri/src/perform.rs)、動きの中断処理は [actor.ts](../../app/src/actor.ts) にある。

`pressAt` の `x`・`y` は必須。`id`・`style` は省略でき、Rust は未指定の項目を JSON から省く。`style` の値は `stretch` または `leap`。Rust は `adaptive` を常に真偽値で送る。体は `true` のとき対象に合わせて押し方を選び、`false` または省略時には通常の押し方を使う。`release`・`cancelPress`・`touched`・`done` では `id` が必須で、Rust では `u32` として扱う。

[共通の JSON 例](../../app/tests/fixtures/press-messages.json) を、[Rust のテスト](../../app/src-tauri/src/perform/press_contract.rs) で実際の送信形式・受信結果と照合し、[TypeScript のテスト](../../app/tests/press-messages.test.mjs) で型検査する。`app/` で `npm test` と `npm run build`、続いて `app/src-tauri/` で `cargo test --locked --lib press_contract` を実行すると両側を確認できる。

## 理由

- ロードマップ 図R-6 の例と同じ形。形を先に決めておけば、フレームワークを替えることになっても、バックエンドはそのまま使える（提案 7章）。
- 通り道が1本なので、ブラウザだけで開いたときのダミーのバックエンド（`app/src/backend-mock.ts`）も、同じ形のメッセージを返すだけで済む。Rust を入れていない人も、同じ指示で動きを確かめられる。
- 種類を足しても、Tauri の権限の設定（capabilities）を変えなくてよい。

## 検討したほかの案

- 種類ごとに Tauri のコマンドとイベントを分ける（`walk_to`、`say` …）：Tauri のふつうの書き方。ただし種類が増えるたびに、登録・権限・ダミーの3か所が増える。

## メッセージを変更するとき

- 両言語の型と、[体の受け取り側](../../app/src/main.ts)、[バックエンドの受け取り側](../../app/src-tauri/src/brain.rs)、[ブラウザ用のバックエンド](../../app/src/backend-mock.ts) を確認する。「押す」メッセージの変更では共通の JSON 例も更新する。
- 新しい指示が来たら、前の同じ種類の指示はそこで止めて `interrupted: true` の `done` を返す（待っている側が止まらないようにするため）。`walkTo` なら着いていないので、押す・触るなどの次の動きには進まない。
- Windows の UI Automation が返す物理ピクセルは、バックエンドで CSS ピクセルに変換してから体に渡す。操作の仕組みは [007](007-press-with-ui-automation.md)、体の動きの作り方は [008](008-motion-by-code.md) に記録している。
