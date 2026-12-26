---
version: alpha
name: NEMU.
description: ネムの家の時間に合わせて昼と夜で色が変わる、デスクトップマスコット AI「NEMU.」のデザインシステム。
colors:
  primary: "#b9a4ff"
  on-primary: "#1f1552"
  attention: "#ffcf7a"
  on-attention: "#3d2800"
  nelka: "#8fa8ff"
  bubble: "#fffafc"
  on-bubble: "#30273b"
  board: "#234638"
  board-frame: "#8a6242"
  chalk-white: "#f6f3e8"
  chalk-yellow: "#ffe27a"
  chalk-pink: "#ffb3c4"
  chalk-blue: "#a9d8ff"
  chalk-green: "#b9efb0"
  light:
    sky-top: "#78bef5"
    sky-bottom: "#cde9ff"
    surface: "#fcfaff"
    surface-container: "#f3eef9"
    surface-container-high: "#e8e0f3"
    on-surface: "#231b3d"
    on-surface-variant: "#5e5679"
    outline: "#8c829f"
    outline-variant: "#ddd4ea"
    primary: "#6246c9"
    on-primary: "#ffffff"
    primary-container: "#e6deff"
    on-primary-container: "#2a1a6e"
    attention-container: "#fff0cf"
    on-attention-container: "#4d3300"
    success: "#1f7a4d"
    danger: "#b42a45"
    danger-container: "#ffe1e6"
    on-danger-container: "#5c0f20"
  dark:
    sky-top: "#0f1330"
    sky-bottom: "#272a55"
    surface: "#1a1a38"
    surface-container: "#24244a"
    surface-container-high: "#2f305e"
    on-surface: "#f1eeff"
    on-surface-variant: "#b9b6dc"
    outline: "#6f6fa3"
    outline-variant: "#3a3a6b"
    primary: "#b9a4ff"
    on-primary: "#1f1552"
    primary-container: "#3f3486"
    on-primary-container: "#e6deff"
    attention-container: "#4a3716"
    on-attention-container: "#ffdfa6"
    success: "#7fd6a4"
    danger: "#ff9aa8"
    danger-container: "#4a2030"
    on-danger-container: "#ffd3da"
typography:
  headline-lg:
    fontFamily: LINE Seed JP
    fontSize: 24px
    fontWeight: 800
    lineHeight: 1.35
  headline-md:
    fontFamily: LINE Seed JP
    fontSize: 18px
    fontWeight: 700
    lineHeight: 1.4
  title-md:
    fontFamily: LINE Seed JP
    fontSize: 15px
    fontWeight: 700
    lineHeight: 1.45
  body-lg:
    fontFamily: LINE Seed JP
    fontSize: 15px
    fontWeight: 400
    lineHeight: 1.7
  body-md:
    fontFamily: LINE Seed JP
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.6
  body-sm:
    fontFamily: LINE Seed JP
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.55
  label-md:
    fontFamily: LINE Seed JP
    fontSize: 13px
    fontWeight: 700
    lineHeight: 1.3
  label-sm:
    fontFamily: LINE Seed JP
    fontSize: 12px
    fontWeight: 700
    lineHeight: 1.3
  caption:
    fontFamily: LINE Seed JP
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.3
  bubble:
    fontFamily: LINE Seed JP
    fontSize: 21px
    fontWeight: 700
    lineHeight: 1.5
rounded:
  xs: 6px
  sm: 10px
  md: 14px
  lg: 20px
  xl: 28px
  full: 9999px
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
  xxl: 32px
  sheet-inset: 12px
  control: 40px
  row: 56px
  nav: 232px
  content: 720px
elevation:
  float: 0 8px 28px rgb(10 8 30 / 28%)
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  pop:
    duration: 280ms
    delay: 0ms
    timingFunction: cubic-bezier(0.34, 1.4, 0.64, 1)
  surface-enter:
    duration: 260ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  surface-exit:
    duration: 160ms
    delay: 0ms
    timingFunction: cubic-bezier(0.3, 0, 1, 1)
  scheme-change:
    duration: 600ms
    delay: 0ms
    timingFunction: ease-in-out
components:
  sheet:
    backgroundColor: "{colors.dark.surface}"
    textColor: "{colors.dark.on-surface}"
    rounded: "{rounded.xl}"
  sheet-light:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.on-surface}"
    rounded: "{rounded.xl}"
  card:
    backgroundColor: "{colors.dark.surface-container}"
    textColor: "{colors.dark.on-surface}"
    rounded: "{rounded.lg}"
    padding: "{spacing.lg}"
  card-light:
    backgroundColor: "{colors.light.surface-container}"
    textColor: "{colors.light.on-surface}"
    rounded: "{rounded.lg}"
    padding: "{spacing.lg}"
  card-helper:
    backgroundColor: "{colors.dark.surface-container}"
    textColor: "{colors.dark.on-surface-variant}"
    typography: "{typography.body-sm}"
  card-helper-light:
    backgroundColor: "{colors.light.surface-container}"
    textColor: "{colors.light.on-surface-variant}"
    typography: "{typography.body-sm}"
  input:
    backgroundColor: "{colors.dark.surface-container-high}"
    textColor: "{colors.dark.on-surface}"
    rounded: "{rounded.md}"
    height: "{spacing.control}"
  input-light:
    backgroundColor: "{colors.light.surface-container-high}"
    textColor: "{colors.light.on-surface}"
    rounded: "{rounded.md}"
    height: "{spacing.control}"
  button-primary:
    backgroundColor: "{colors.dark.primary}"
    textColor: "{colors.dark.on-primary}"
    typography: "{typography.label-md}"
    rounded: "{rounded.full}"
    height: "{spacing.control}"
  button-primary-light:
    backgroundColor: "{colors.light.primary}"
    textColor: "{colors.light.on-primary}"
    typography: "{typography.label-md}"
    rounded: "{rounded.full}"
    height: "{spacing.control}"
  button-tonal:
    backgroundColor: "{colors.dark.primary-container}"
    textColor: "{colors.dark.on-primary-container}"
    typography: "{typography.label-md}"
    rounded: "{rounded.full}"
  button-tonal-light:
    backgroundColor: "{colors.light.primary-container}"
    textColor: "{colors.light.on-primary-container}"
    typography: "{typography.label-md}"
    rounded: "{rounded.full}"
  button-attention:
    backgroundColor: "{colors.attention}"
    textColor: "{colors.on-attention}"
    typography: "{typography.label-md}"
    rounded: "{rounded.full}"
  card-attention:
    backgroundColor: "{colors.dark.attention-container}"
    textColor: "{colors.dark.on-attention-container}"
    rounded: "{rounded.lg}"
  card-attention-light:
    backgroundColor: "{colors.light.attention-container}"
    textColor: "{colors.light.on-attention-container}"
    rounded: "{rounded.lg}"
  card-danger:
    backgroundColor: "{colors.dark.danger-container}"
    textColor: "{colors.dark.on-danger-container}"
    rounded: "{rounded.lg}"
  card-danger-light:
    backgroundColor: "{colors.light.danger-container}"
    textColor: "{colors.light.on-danger-container}"
    rounded: "{rounded.lg}"
  nav-item-selected:
    backgroundColor: "{colors.dark.primary-container}"
    textColor: "{colors.dark.on-primary-container}"
    rounded: "{rounded.full}"
    typography: "{typography.label-md}"
  nav-item-selected-light:
    backgroundColor: "{colors.light.primary-container}"
    textColor: "{colors.light.on-primary-container}"
    rounded: "{rounded.full}"
    typography: "{typography.label-md}"
  message-nemu:
    backgroundColor: "{colors.dark.surface-container}"
    textColor: "{colors.dark.on-surface}"
    typography: "{typography.body-lg}"
    rounded: "{rounded.lg}"
  message-nemu-light:
    backgroundColor: "{colors.light.surface-container}"
    textColor: "{colors.light.on-surface}"
    typography: "{typography.body-lg}"
    rounded: "{rounded.lg}"
  message-user:
    backgroundColor: "{colors.dark.primary-container}"
    textColor: "{colors.dark.on-primary-container}"
    typography: "{typography.body-lg}"
    rounded: "{rounded.lg}"
  message-user-light:
    backgroundColor: "{colors.light.primary-container}"
    textColor: "{colors.light.on-primary-container}"
    typography: "{typography.body-lg}"
    rounded: "{rounded.lg}"
  speech-bubble:
    backgroundColor: "{colors.bubble}"
    textColor: "{colors.on-bubble}"
    typography: "{typography.bubble}"
    rounded: "{rounded.lg}"
  blackboard:
    backgroundColor: "{colors.board}"
    textColor: "{colors.chalk-white}"
    typography: "{typography.body-lg}"
    rounded: "{rounded.md}"
  state-mark:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.full}"
  tag-nelka:
    backgroundColor: "{colors.dark.surface}"
    textColor: "{colors.nelka}"
    rounded: "{rounded.full}"
    typography: "{typography.label-sm}"
---

# NEMU. のデザインシステム

UI を作る・直す前に、人も AI もこのファイルを読みます。形式は Google Labs の [DESIGN.md](https://github.com/google-labs-code/design.md)（version: alpha）です。上の YAML が色・文字・角丸・余白・動きの正しい値で、下の文章はその使い方です。

- 色などの値をコードに直接書きません。`app/src/tokens.css` の CSS 変数（`--color-surface` など）を使います。`tokens.css` はこのファイルの YAML から `npm run design`（`app/` で実行）で作ります。手で書きかえません。
- 値を変えるときは、このファイルの YAML を変えて `npm run design` を実行し、両方をコミットします。ずれていると `npm run build` が落ちます。
- 部品（ボタン・スイッチ・カードなど）の CSS は `app/src/ui.css` に 1 か所だけあります。画面ごとの CSS に同じ部品を書きません。
- 色を足す・変えるときは、`app/` で `npm run design:lint` を実行して、文字と面の色のコントラスト（WCAG AA）の警告が出ないことを確かめます。

## Overview

NEMU. は、デスクトップに住むネムと、ネムの家（箱庭）を 1 つのウィンドウで見せるアプリです。見た目の考え方は 3 つです。

- **家が主役で、UI は家の空の上に置いたシート。** ウィンドウの背景は家の空の色です。チャットと設定は、その上に浮かぶ角の丸いシートです。文字は必ずシートの上に置き、空の上に直接置きません。
- **色は家の絵から取る。** 夜は部屋の藍色、昼は壁のラベンダーがかった白。ネムの紫を primary、ランプの黄色を attention（使う人の返事が要るところ）に使います。
- **ネムの家の時間に合わせて、昼と夜で切り替わる。** 6 時から 18 時は明るいシート、それ以外は暗いシートです。設定の「色のテーマ」で、明るい・暗いに固定できます。

空気は「ネムの部屋にあるものを触っている」感じです。角は大きく丸く、面は平らで、影やガラスの飾りはありません。大事な操作は色と大きさではっきり目立たせ、同じ種類のものはカードで囲みます（Material 3 Expressive の containment の考え方）。

## Colors

色の名前は役割で付けます。`on-◯◯` は、◯◯ の上に置く文字の色です。組み合わせは、ふつうの文字で WCAG AA（4.5:1）を満たすものだけを使います。

- **primary（夜 #b9a4ff・昼 #6246c9）：** ネムの紫。その画面でいちばん大事な操作 1 つ（送る・足す・始める）と、選ばれている状態に使います。
- **primary-container：** primary のうすい版。選ばれているタブ・使う人の発言・補助のボタンに使います。
- **attention（#ffcf7a）：** ランプの黄色。使う人の返事を待っているところだけに使います（取り消せない操作の確認、止まった作業、頭の上の「！」）。飾りには使いません。
- **surface：** シートの色。**surface-container** はシートの上のカード、**surface-container-high** は入力欄とホバーです。面は 3 段までで、段の違いは色だけで見せます。
- **on-surface・on-surface-variant：** ふつうの文字と、補足の文字。
- **outline・outline-variant：** 操作できる部品のふち（3:1 以上）と、区切り線。
- **success・danger：** できた・止まった・消す。文字かアイコンに使い、広い面には container を使います。
- **nelka（#8fa8ff）：** 兄のネルカを指すところだけに使います。
- **sky-top・sky-bottom：** 家の空の、時刻を読めなかったときの色。ふだんは `app/src/theme.ts` が時刻から決めます。
- **bubble（#fffafc）：** デスクトップの上の吹き出し。うしろに何があるか分からないので、昼も夜も白です。
- **board・board-frame・chalk-◯◯：** 黒板の面と木のわく、チョークの 5 色（白・黄・桃・青・緑）。黒板はものの色なので、昼も夜も同じです。黒板の中だけに使います。

```css
/* 使い方 */
.card { background: var(--color-surface-container); color: var(--color-on-surface); }
```

## Typography

文字は全部 LINE Seed JP です（アプリに同梱。太さは 400・700・800）。コードと数式だけ等幅にします。

- **headline-lg（24px・800）：** 画面の名前。1 画面に 1 つ。
- **headline-md（18px・700）：** カードの見出し。
- **title-md（15px・700）：** 行の名前（スイッチやスライダーのラベル）。
- **body-lg（15px・行の高さ 1.7）：** チャットの発言。
- **body-md（14px）：** ふつうの文章。
- **body-sm（13px）：** 補足。色は on-surface-variant。
- **label-md・label-sm（13px・12px、700）：** ボタン・タブ・チップ。
- **caption（12px・400）：** チャットの発言の時刻と日付の区切り。色は on-surface-variant。うっすら見えればよいもの。
- **bubble（21px・700）：** デスクトップの上の吹き出し。

いちばん小さい文字は 12px です。1 行は全角 40 文字くらいまでに収めます（設定の中身は幅 720px まで）。数字がそろう必要があるところは `font-variant-numeric: tabular-nums` を付けます。

## Layout

余白は 4px の倍数です（xs 4・sm 8・md 12・lg 16・xl 24・xxl 32）。

- **ウィンドウ：** 背景は空。シートは、ウィンドウのふちから 12px（sheet-inset）内側に置きます。
- **チャットと家：** 幅 760px 以上は、左にチャットのシート、右に家。それよりせまいときは、上のバーの「チャット・家」で切り替えます。
- **設定：** タブで分けます。幅 860px 以上は左にタブ（幅 232px）、右に中身（幅 720px まで）。それよりせまいときは、タブが上に横に並びます（あふれたら横にスクロール）。
- **カード：** 同じ話題の設定を 1 枚に入れます。カードの中の行は高さ 56px 以上で、行のあいだは区切り線です。カードの中にカードを入れません。
- **押せる部品：** 高さ 40px 以上（control）。アイコンだけのボタンも 40px。

## Elevation & Depth

面は平らです。奥行きは、surface → surface-container → surface-container-high の色の段だけで見せます。

影を使うのは、シートの上に浮いて出るもの（メニュー）と、デスクトップの上に出るもの（吹き出し・頭の上の印）だけです。影は 1 種類（YAML の `elevation.float`、CSS では `--shadow-float`）で、昼も夜も同じ暗い色です。

## Shapes

角は大きく丸くします。

- **xl（28px）：** シート。
- **lg（20px）：** カード・発言・確認カード。
- **md（14px）：** 入力欄・メニュー・リストの行。
- **sm（10px）・xs（6px）：** コードの囲み・小さな印。
- **full：** ボタン・タブ・チップ・スイッチ・スライダー。押せるものは丸、情報を入れるものは角丸の四角、と見分けられるようにします。

アイコンは `app/src/icons.ts` の線のアイコン（24px、線の太さ 1.8）を使います。絵文字や記号の文字（⚙ ➤ など）をアイコンの代わりにしません。

## Motion & Micro-interaction

動きは短く、意味のあるところだけです。

- **state-change（120ms）：** ホバー・押した・選んだ、の色の変化。
- **pop（280ms、少し行きすぎて戻る）：** スイッチのつまみ、選ばれたタブの印、送るボタン。押した手ごたえを出すところだけに使います。
- **surface-enter（260ms）・surface-exit（160ms）：** メニューやカードが出る・消える。出るときはゆっくり止まり、消えるときは速く。
- **scheme-change（600ms）：** 昼と夜の切り替え。

動かすのは `transform`・`opacity`・色だけです。飾りのために動き続けるものは置きません（考え中の点と、作業中の印は別。いま動いていることを伝えるため）。`prefers-reduced-motion: reduce` のときは、色の変化だけにします。

## Voice & Content Strategy

- **口調：** 画面の文言は、やわらかい、です・ます。ネムのセリフ（吹き出し・チャットの発言）はネムの口調で、画面の文言と混ぜません。
- **名前：** アプリは「NEMU.」、キャラは「ネム」。「ウィンドウ」「タスクトレイ」「頭脳」などは [`docs/glossary.md`](docs/glossary.md) の表記にそろえます。技術用語は言いかえません。
- **ボタン：** すること・起きることを動詞で書きます（「ルーティンを足す」「フォルダを開く」）。「OK」だけにしません。取り消せない操作は、何が消えるかを書きます。
- **補足：** 行の名前の下に 1〜2 文。長い説明は「くわしく」に畳みます。
- **空・エラー：** 空のときは、何が入るかを書きます（「まだ覚えていません」）。エラーは、何ができなかったかと、次にすることを書きます。
- **数字：** 数字と単位のあいだは空けません（100%・60 分は「60 分」のように和文の単位だけ空ける）。時刻は 24 時間（9:00）。

## Components

部品の CSS は `app/src/ui.css` にあります。class の名前は下のとおりです。

- **ボタン（`.button`）：** `.is-primary`（その画面でいちばん大事な 1 つ）、`.is-tonal`（補助）、`.is-attention`（返事を待っているカードの中だけ）、`.is-text`（弱い操作）、`.is-danger`（消す）。高さ 40px、角は full。
- **アイコンのボタン（`.icon-button`）：** 40px の丸。`aria-label` と `title` を必ず付けます。
- **スイッチの行（`.switch-row`）：** 左に名前と補足、右にスイッチ。行のどこを押しても切り替わります。
- **スライダー（`.slider`）：** 太い線（16px）と、縦の棒のつまみ。右上にいまの値を出します。
- **選ぶ（`.segmented`）：** 2〜4 個から 1 つ選ぶときは、横に並べたボタン。それより多いときは `.select`。
- **入力欄（`.field`）：** 名前は上、補足は下。surface-container-high の面に outline の細いふち、フォーカスで primary のふち。
- **カード（`.card`）：** 見出し（headline-md）と行。返事を待っているものは `.card.is-attention`。
- **畳む（`app/src/fold.ts`）：** 長い画面は、見出しだけを並べて、押した欄だけを開きます。設定で欄が 2 つ以上あるタブは、カードの見出し（右に下向きの矢印）で開け閉めでき、4 つ以上あるタブは、はじめは畳んでおきます（開け閉めは覚えておく）。長くなる一覧は `foldList` で 5 行だけ見せて「あと ◯ 件を見る」、カードの中の長いまとまりは `<details class="fold-group">` で畳みます。
- **選べるカード（`.choice`）：** 頭脳・アプリのアイコンのように、絵や説明つきで 1 つ選ぶもの。選ばれたものは primary のふちと印。
- **タブ（`.tabs`・`.tab`）：** アイコンと名前。選ばれたタブは primary-container の丸い印。
- **チップ（`.chip`）：** 家の上の札、状態の印。押せません。
- **メニュー（`.menu`）：** surface-container-high、角は md、影は `--shadow-float`。
- **発言（`.message`）：** ネムとネルカは左で surface-container（横に丸いアイコン）、使う人は右で primary-container。幅は 68 文字まで。グループでは、アイコンの右に名前（label-sm、on-surface-variant）を出します。ネムとネルカが付けた絵文字のリアクション（`.reactions`）は、発言の下のすみに surface の丸いピル（outline-variant の線）で重ねます（相手の発言は右下、使う人の発言は左下）。LINE のように絵文字だけで、同じ絵文字は 1 つにまとめて数を付けます。ピルを押すと、だれが付けたか（アイコン・名前・絵文字）の一覧をメニュー（`.menu`）の形で出します。発言の横の下には、LINE のように時刻（`.message-time`、caption・on-surface-variant）を出します（相手の発言は右、使う人の発言は左）。日がかわるところには日付の区切り（`.day-divider`：今日・昨日・12月9日（火））、兄妹が家で顔を合わせて話した会話の前には何があったか（`.scene-note`、家のアイコンつき）を、まん中に surface-container の丸い札で出します。写真の発言（`.photo`）は、吹き出しを付けずに写真だけを角丸 lg で出します（幅 240px・高さ 320px まで、押すと大きく開く）。添付する前の写真は、入力欄の中の上に小さく（幅 120px・高さ 96px まで、角丸 md）出し、右上の丸い × で外せます。
- **ファイルのカード（`.file-card`）：** 渡したファイルと、NEMU. が作ったファイル。吹き出しの代わりに、outline-variant の線で囲んだ surface のカード（角は lg）を並べます。左のアイコンと名前を押すと開き、右のアイコンのボタンでフォルダを開きます。開けなかった理由は、カードの中に danger の文字で出します。
- **黒板（`.board`）：** ネムとネルカが解説で描く図とグラフ（`app/src/board.ts`）。発言の中に、深い緑の面と木のわく（board-frame、4px）、角 md で出します。文字と線はチョークの 5 色だけです。図の下に板書を並べ、段が 2 つ以上あるときは「前へ・次へ」で 1 段ずつ見せます。右上のボタンで、ウィンドウいっぱいに大きく見られます。届いた順に描かれ、`prefers-reduced-motion` のときは描く動きを付けません。
- **話す相手のタブ（`.room-tabs`）：** チャットの上の `.tabs`。ネム・ネルカ・グループの 3 つで幅を分け、名前の左に丸いアイコン（グループは 2 人を重ねる）。返事が来てまだ開いていない部屋には、右上に primary の小さな丸（8px）を出します（attention の黄色は使いません）。
- **吹き出し（`.speech-bubble`）：** デスクトップの上。白、角は lg、しっぽ付き。

## Do's and Don'ts

- Do：色・角丸・余白・動きは `tokens.css` の変数を使う。
- Do：1 つの画面で primary のボタンは 1 つにする。
- Do：押せるものは 40px 以上にして、キーボードのフォーカスに primary のふち（2px）を出す。
- Do：昼と夜の両方でスクリーンショットを撮って確かめる。
- Do：中身が増えて長くなる画面・一覧は、はじめから畳めるように作る。
- Do：幅 380px・760px・1620px で確かめる。
- Don't：ガラス・ぼかし（`backdrop-filter`）・`text-shadow`・グラデーションの面・光るふち（glow）を使わない。ネムの体のまわりの演出（裏操作モードのパネル・波紋・Zzz・ハート・エフェクト）は UI ではなくネムの世界のものなので、この決まりの外。
- Don't：色を 16 進で直接書かない（`tokens.css` と、絵を描くキャンバスのコードは別）。
- Don't：カードの中にカードを入れない。面は 3 段まで。
- Don't：12px より小さい文字を使わない。
- Don't：絵文字や記号の文字をアイコンにしない。
- Don't：attention の黄色を飾りに使わない。
- Don't：アイコンだけで名前のないボタンを、タブやメニューに置かない（名前を消すと使いにくくなる）。
