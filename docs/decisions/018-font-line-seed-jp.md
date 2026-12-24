# 018: アプリの文字は LINE Seed JP にし、フォントのファイルをアプリに入れて配る

- 日付：2026-12-08
- 決めた人：こうのすけ（LINE Seed JP にする依頼）。入れ方は AI が選んだ

## 決めたこと

- NEMU. のアプリの文字（吹き出し・チャット・設定の画面・デバッグ用の画面・作業中の画面）を LINE Seed JP にする。コードの文字（等幅）・絵文字・数式（KaTeX）はそのまま
- フォントは npm の `@fontsource/line-seed-jp` から入れ、Vite がアプリの中に束ねる。インストールしていない PC でも、ネットにつながなくても同じ文字で出る
- 太さは 400・700・800 の3つだけ入れる。600・650 を指定しているところは 700 で出る
- 文字の指定は `app/src/fonts.css` の `--font-ui` の1か所にまとめ、ほかの CSS は `var(--font-ui)` を使う
- ライセンス（SIL Open Font License 1.1）の全文を `app/public/licenses/LINE-Seed-JP-OFL.txt` としてアプリに入れ、設定の画面のいちばん下に「文字：LINE Seed JP（© LY Corporation、SIL Open Font License 1.1）」と出す

## 理由

- LINE Seed JP は SIL Open Font License 1.1 で、アプリに入れて配ってよい（フォントだけを売らない、ライセンスを一緒に付ける、が条件）
- `@fontsource` は文字の範囲ごとに小さく分けた woff2 を持っていて、Vite でそのまま束ねられる。使う文字のぶんだけ読み込む
- WebView2 は woff2 が読めるので、`app/vite.config.ts` で woff を外し、インストーラーに入るのは woff2 だけにした（3つの太さで約 7MB 増える。woff も入れると約 21MB）

## 検討したほかの案

- Google Fonts から読み込む：ネットにつながないと文字が変わり、起動のたびに外へ取りに行く
- LINE の配布ページの OTF をそのまま入れる：1つの太さで数 MB あり、使わない文字まで毎回読み込む

## 影響（変わること・注意すること）

- インストーラーが約 7MB 大きくなる
- LINE Seed JP は Yu Gothic UI より行の高さ（`line-height: normal`）が狭いので、`:root` に `line-height: 1.4` を足した。行の高さを指定していない文が、前より少し広がることがある
- 新しい CSS で文字を指定するときは、フォント名を書かずに `var(--font-ui)` を使う
