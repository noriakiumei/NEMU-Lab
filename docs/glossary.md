# 用語辞書

認識や表記にずれがあった言葉と、チーム内で特別な意味を持つ言葉を載せます。用語の意味や表記は人が決め、誰が・いつ・どこで決めたかを記録します。

どのリポジトリでも使う言葉（「完了条件」など）は、[共通の用語辞書](glossary.common.md)にあります。正本は study-plan で、ここでは直しません。

人も AI も、Issue・PR・ドキュメントは、この 2 つにある言葉で書きます。長いので、全部は読まずに使う言葉を検索します。

- 「定義済み」と「使わない」は、人が「こう定義する」と言ったものだけを入れます。出どころの列に、誰が・いつ・どこで（リンク）決めたかを書きます。AI が自分で定義を決めることはありません。
- 「定義済み」の意味を変えるときは、出どころの列に「変更：日付、誰が、前の定義」を残します。
- 用語名を変えるときは、変える前の名前を「使わない」に入れ、「使う表記」に新しい名前を書きます。動きの名前（ani_）は必ず入れます。ふつうの言葉と見分けがつかない短い言葉（「体」など）は入れなくてかまいません。同じ PR で、リポジトリの中の古い名前も直します。
- まだ意味がそろっていない言葉は「未定義」に、資料での使われ方だけを書きます。一覧は「用語」ラベルの Issue「【用語】未定義の言葉」でも追えます。
- 同じ言葉が人によって別の意味で使われていたら、Issue のひな形「用語の食い違い」で Issue を立てます。
- 「未定義」「使わない」の言葉そのものの話をするとき（「`ani_ポチ` を ani_クリック に変えた」など）は、その言葉を `` ` `` で囲みます。囲んだものは、下のチェックが「使った」と数えません。

### 動きの名前（ani_）の決まり

- `ani_` は、コードの動き1つに当たる、単体のアニメーションだけに付けます。コードで1つの動きとして指せないものには付けません。
- 「定義済み」の ani_ の意味は人が決めます。その動きがコードのどこに当たるか、どうすれば見られるかは、用語辞書とは別の [`docs/motions.md`](motions.md)（動きとコードの対応）に書きます。こちらは意味ではないので、コードが変わったら AI が直します（人の記録は要りません）。ani_ を「定義済み」に足すときは、`docs/motions.md` にも行を足します。
- アプリのメニュー（タスクトレイの「動きを見る」、設定画面の「NEMU. の動き」）に出す名前は、動きの名前から ani_ を取ったものと同じにします（ani_クリック なら「クリック」）。
- いくつかの動きを組み合わせたものは、新しい名前を作らず、ani_ の名前を並べて書きます（例：「下降」ではなく「ani_歩く → ani_ジャンプ（下へ）」）。よく出る組み合わせの書き方は `docs/motions.md` の「今ある名前で書くもの」にあります。組み合わせに名前が要るときは、人が決めます。
- ここにない動きの名前は、AI が作りません。コードに新しい動きを足したら、`docs/motions.md` の「名前のない動き」にコードでの名前で足し、名前の案を「未定義」に足して人に聞きます。人が決めるまで、Issue や PR ではコードでの名前（`walkTo` のような名前）で書きます。
- 名前のすぐあとに、漢字やカタカナを続けて書きません（「ani_ジャンプ」のあとに「台」を続けると、別の名前に見えます）。「ani_ジャンプ の高さ」のように、空白か「の」を入れます。

### 自動のチェック

`tools/glossary-check/` が、文字を比べて確かめます（AI は使いません）。見るのは、「定義済み」にない動きの名前（ani_）と、「使わない」の表記です。`` ` `` で囲んだもの、` ``` ` のコード、`>` で始まる引用の行、URL は見ません。ただし、用語辞書のどこにもない動きの名前は、`` ` `` で囲んでも出します。

| 見るもの | いつ | ずれがあると |
| --- | --- | --- |
| PR のタイトルと本文 | PR を作った・直した・push したとき | PR のチェックが落ちる |
| リポジトリのファイル（ドキュメント・ひな形・コード） | PR を作った・push したとき | その PR で足した行にずれがあれば、チェックが落ちる。用語辞書を変える PR では、リポジトリ全体を見る |
| Issue のタイトルと本文（「用語」ラベルの Issue は見ない） | Issue を作った・直したとき。用語辞書が `main` で変わったときは、開いている Issue を全部 | Issue にコメントが付く。直すと「直りました」に変わる |
| 用語辞書そのもの | PR を作った・push したとき | 出どころのない追加・変更、「変更：」のない意味の変更、人が決めた行の削除、名前を変えたのに古い名前を「使わない」に入れていないものを止める |
| 動きとコードの対応（`docs/motions.md`） | PR を作った・push したとき | 用語辞書・コード・メニューの表示と合っていなければ、チェックが落ちる |

自動のチェックで見つけられないものもあります。「体」「土台」のように ani_ が付かない短い言葉の使い分けと、文の意味が定義に合っているかは、書く人とレビューする人が見ます。

## 定義済み

| 用語 | 意味・使い方 | 出どころ |
| --- | --- | --- |
| ウィンドウ | アプリの表示領域を指すときの表記。 | タコ山田（`noriakiumei`）、2026年12月6日の[判断記録]に、別の話し合いで「『窓』ではなく『ウィンドウ』と書く」と決めたと記載。 |
| MVP／ランク S | NEMU. がデスクトップにいて、AI の PC 操作を演じる体験が成り立つための最低限の完成版。ランク S の機能を先にそろえる。 | チーム、2026年12月6日の[議事録][12/6 議事録]、[要件定義] 3章。 |
| NEMU.ボット | Discord のボット。 | タコ山田（`noriakiumei`）、2026年12月7日、[PR #94 のレビュー]。「新たに『NEMU.ボット』をディスコードのボットという定義で追加してほしい。」 |
| NEMU.の体パーツ | NEMU. の3Dモデル、表情、ウィンドウなどを含めたもの。 | タコ山田（`noriakiumei`）、2026年12月7日 17:51 JST、[Issue #113 のコメント](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7476791353)。「定義：体は3Dモデル、表情、ウィンドウなどを含めたもののこと」。用語名はタコ山田（`noriakiumei`）、2026年12月7日 18:03 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7477052723)。「『体』を『NEMU.の体パーツ』に変更する」 |
| NEMU. | デスクトップに出るキャラクターと、それを出すアプリ全体の名前。体パーツ・手のパーツ・声などを全部含む。 | タコ山田（`noriakiumei`）、2026年12月7日 18:08 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7477187039)。「定義はそれで適用」。変更：2026年12月8日 0:19 JST、タコ山田（`noriakiumei`）、[Issue #161 の記録](https://github.com/p2hacks2026/pre-06/issues/161#issuecomment-7486660998)。前の定義「体パーツ・手・声などを全部含む」の「手」を「手のパーツ」にした |
| NEMU.の土台 | NEMU. を透明なウィンドウでデスクトップに出し、NEMU. の外のクリックを下のアプリに通す、アプリ本体の基礎部分。ほかの機能はこの上に作る。 | タコ山田（`noriakiumei`）、2026年12月7日 18:08 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7477187039)。「定義はそれで適用」。用語名は「土台」から変更（「『土台』を『NEMU.の土台』に変更」） |
| NEMU.の手のパーツ | AI の指示を受けて、実際にマウスやキーボードを操作する部分。見た目の手の動きとは別。 | タコ山田（`noriakiumei`）、2026年12月7日 18:08 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7477187039)。「定義はそれで適用」。用語名はタコ山田（`noriakiumei`）、2026年12月8日 0:11 JST、[Issue #161 の記録](https://github.com/p2hacks2026/pre-06/issues/161#issuecomment-7486441167)。「issue161で『手』を『NEMU.の手のパーツ』にする」。変更：2026年12月8日 17:12 JST、タコ山田（`noriakiumei`）、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7510596251)。前の定義の「（いまは `chrome.rs` が Chrome を押す）」を、いまは Chrome のほかのアプリも操作するので消した |
| NEMU.の頭脳 | チャットの返事を考える AI（Claude Code か Codex）。設定画面に「NEMU. の頭脳（AI の CLI）」という見出しがある。 | タコ山田（`noriakiumei`）、2026年12月8日 16:34 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509732506)。「「NEMU.の頭脳」と名前を変えて、定義内容はそれでいい。」（用語名は「頭脳」から変更） |
| 仮の体 | NEMU. の3Dモデルを読めないときに出る、青い人型のキャラ。タスクトレイの「キャラを替える」でも選べる。 | タコ山田（`noriakiumei`）、2026年12月8日 16:34 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509732506)。「仮の体はそれで定義」 |
| ani_クリック | NEMU. がすばやく手を出してクリックしているように見せる動き。見せるだけで、本当にはクリックしない。 | タコ山田（`noriakiumei`）、2026年12月7日 18:08 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7477187039)。「定義はそれで適用」。用語名はタコ山田（`noriakiumei`）、2026年12月8日 13:53 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「ポチ」を「ani_ポチ」に「変える」。用語名はタコ山田（`noriakiumei`）、2026年12月8日 16:17 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509378268)。「２定義のani_ポチをani_クリックに変更」 |
| タスクトレイ | Windows の画面右下、時計の横に小さなアイコンが並ぶ場所（Windows での正式な名前は「通知領域」）。アイコンが隠れているときは「^」を押すと出てくる。NEMU. のアイコンをクリックするとメニューが開き、動きを試す・デモを始める・NEMU. を終了する、などができる。 | タコ山田（`noriakiumei`）、2026年12月8日 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「とりあえず用語定義をPRする」。変更：2026年12月8日 17:12 JST、タコ山田（`noriakiumei`）、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7510596251)。前の定義の「NEMU. のアイコン（水色の丸）」の「（水色の丸）」を、アイコンが設定で選ぶ NEMU. の顔に変わったので消した |
| アドレスバー | ブラウザ（Chrome など）のいちばん上にある、URL や検索する言葉を入れる入力欄。 | タコ山田（`noriakiumei`）、2026年12月8日 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「とりあえず用語定義をPRする」 |
| SmartScreen | インストーラーを開いたときに「Windows によって PC が保護されました」という青い警告を出す Windows の機能。「詳細情報」→「実行」で先に進める。くわしくは `docs/setup.md` の「PR のビルドを試す」。 | タコ山田（`noriakiumei`）、2026年12月8日 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「とりあえず用語定義をPRする」 |
| ani_歩く | NEMU. が画面の中を歩いて移動する動き。 | タコ山田（`noriakiumei`）、2026年12月8日 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「とりあえず用語定義をPRする」 |
| ani_ジャンプ | NEMU. がその場でジャンプする動き。 | タコ山田（`noriakiumei`）、2026年12月8日 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「とりあえず用語定義をPRする」 |
| ani_画面上端に頭をぶつける | NEMU. の頭の先が画面上端に当たった瞬間に、首を少し曲げ、肩をすくめ、痛そうな表情で頭を手で押さえる動き。 | `wassanue`、2026年12月9日 JST、[Issue #321](https://github.com/p2hacks2026/pre-06/issues/321)。 |
| ani_ | 単体のアニメーションの名前の頭に付ける（例：ani_歩く、ani_クリック）。いくつかの動きを組み合わせたもの（歩いていって手を伸ばして押す、など）には付けない。 | タコ山田（`noriakiumei`）、2026年12月8日 15:32 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7508346720)。「単体のアニメーションのものをani_とつける」。変更：2026年12月8日 16:17 JST、タコ山田（`noriakiumei`）、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509378268)。前の定義の例の「ani_ポチ」を、名前が変わったので「ani_クリック」にした |
| ani_背伸びジャンプで押す | 押す場所の高さに合わせて選ばれる押し方の1つ。立ったままでは手が届かない、少し高いところを押す。後ろを向き、つま先立ちを 2〜3 回くり返しても届かず、ジャンプして押す。 | タコ山田（`noriakiumei`）、2026年12月8日 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「とりあえず用語定義をPRする」。変更：2026年12月8日 15:32 JST、タコ山田（`noriakiumei`）、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7508346720)。前の定義の「ani_押す の押し方の1つ」を、ani_押す を消したので「押す場所の高さに合わせて選ばれる押し方の1つ」にした。用語名はタコ山田（`noriakiumei`）、2026年12月8日 16:19 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509494025)。「この案で全部決める」（「ani_背伸びジャンプ」から変更）。変更：2026年12月8日 17:12 JST、タコ山田（`noriakiumei`）、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7510596251)。前の定義の「（コードでは `stretch`）」を、コードとの対応を `docs/motions.md` に移したので消した |
| ani_大ジャンプで押す | 押す場所の高さに合わせて選ばれる押し方の1つ。ani_背伸びジャンプで押すでも届かない高いところを押す。後ろを向き、最初から大きく跳んで押す。 | タコ山田（`noriakiumei`）、2026年12月8日 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「とりあえず用語定義をPRする」。変更：2026年12月8日 15:32 JST、タコ山田（`noriakiumei`）、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7508346720)。前の定義の「ani_押す の押し方の1つ」を、ani_押す を消したので「押す場所の高さに合わせて選ばれる押し方の1つ」にした。用語名はタコ山田（`noriakiumei`）、2026年12月8日 16:19 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509494025)。「この案で全部決める」（「ani_大ジャンプ」から変更）。変更：2026年12月8日 16:19 JST、タコ山田（`noriakiumei`）、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509494025)。前の定義の「ani_背伸びジャンプでも届かない」を、名前が変わったので「ani_背伸びジャンプで押すでも届かない」にした。変更：2026年12月8日 17:12 JST、タコ山田（`noriakiumei`）、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7510596251)。前の定義の「（コードでは `leap`）」を、コードとの対応を `docs/motions.md` に移したので消した |
| ani_しゃがんで押す | 押す場所の高さに合わせて選ばれる押し方の1つ。下ろした手より低いところを、しゃがんで押す。 | タコ山田（`noriakiumei`）、2026年12月8日 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「とりあえず用語定義をPRする」。変更：2026年12月8日 15:32 JST、タコ山田（`noriakiumei`）、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7508346720)。前の定義の「ani_押す の押し方の1つ」を、ani_押す を消したので「押す場所の高さに合わせて選ばれる押し方の1つ」にした |
| ani_腹ばいで押す | 押す場所の高さに合わせて選ばれる押し方の1つ。足もとより下のところを、腹ばいになって手を下へ伸ばして押す。 | タコ山田（`noriakiumei`）、2026年12月8日 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「とりあえず用語定義をPRする」。変更：2026年12月8日 15:32 JST、タコ山田（`noriakiumei`）、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7508346720)。前の定義の「ani_押す の押し方の1つ」を、ani_押す を消したので「押す場所の高さに合わせて選ばれる押し方の1つ」にした |
| ani_飛び降りて押す | 押す場所の高さに合わせて選ばれる押し方の1つ。ani_腹ばいで押すでも届かないとき、下へ降りながら押す。 | タコ山田（`noriakiumei`）、2026年12月8日 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「とりあえず用語定義をPRする」。変更：2026年12月8日 15:32 JST、タコ山田（`noriakiumei`）、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7508346720)。前の定義の「ani_押す の押し方の1つ」を、ani_押す を消したので「押す場所の高さに合わせて選ばれる押し方の1つ」にした |
| ani_きょろきょろ | 指示がないあいだに、すぐに出る動き。まわりを見回す。見る側の腕で手をかざす。 | タコ山田（`noriakiumei`）、2026年12月8日 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「とりあえず用語定義をPRする」 |
| ani_あくび | 指示がないまま 20 秒ほどたつと出る動き。ゆっくり吸う → 止まる → 速く吐く。ひじを体の近くに置いたまま口をおさえる。 | タコ山田（`noriakiumei`）、2026年12月8日 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「とりあえず用語定義をPRする」。変更：2026年12月8日 17:12 JST、タコ山田（`noriakiumei`）、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7510596251)。前の定義の「眠い時間帯（朝など）は増える。」を、その仕組みがコードにないので消した |
| ani_のび | 指示がないまま 20 秒ほどたつと出る動き。体をのばす。 | タコ山田（`noriakiumei`）、2026年12月8日 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「とりあえず用語定義をPRする」 |
| ani_首回し | 指示がないまま 20 秒ほどたつと出る動き。首を回す。 | タコ山田（`noriakiumei`）、2026年12月8日 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「とりあえず用語定義をPRする」 |
| ani_つま先トントン | 指示がないまま 20 秒ほどたつと出る動き。手を後ろで組み、つま先で床をトントンする。 | タコ山田（`noriakiumei`）、2026年12月8日 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「とりあえず用語定義をPRする」 |
| ani_頭かき | 指示がないまま 20 秒ほどたつと出る動き。頭をかく。 | タコ山田（`noriakiumei`）、2026年12月8日 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「とりあえず用語定義をPRする」 |
| ani_スマホ | 指示がないまま 90 秒ほどたつと出る動き。スマホを見る。 | タコ山田（`noriakiumei`）、2026年12月8日 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「とりあえず用語定義をPRする」 |
| ani_居眠り | 指示がないまま 3 分ほどたつと出る動き。うとうとして「Zzz」が出る。 | タコ山田（`noriakiumei`）、2026年12月8日 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「とりあえず用語定義をPRする」。変更：2026年12月8日 17:12 JST、タコ山田（`noriakiumei`）、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7510596251)。前の定義の「眠い時間帯は早く出る。」を、その仕組みがコードにないので消した |
| ani_はっと気づく | ani_スマホ・ani_居眠りの途中にカーソルが近づいたとき、はっと気づいて戻る動き。 | タコ山田（`noriakiumei`）、2026年12月8日 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「とりあえず用語定義をPRする」 |
| ani_つかまれる | 使う人がマウスで NEMU. をつかんで動かしているあいだの動き。 | タコ山田（`noriakiumei`）、2026年12月8日 15:48 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7508698830)。「ani_つかまれると一緒ならそれにして」。変更：2026年12月8日 17:12 JST、タコ山田（`noriakiumei`）、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7510596251)。前の定義の「（コードでは `app/src/actor.ts` の `grab`・`dragTo`・`letGo`）」を、コードとの対応を `docs/motions.md` に移したので消した |
| ani_スクロール | NEMU. が後ろを向き、シャッターを開け閉めするように全身でスクロールしているように見せる動き。下へは頭の上でつかんでしゃがみながら引き下ろし、上へはしゃがんでつかんで立ち上がりながら押し上げる。 | タコ山田（`noriakiumei`）、2026年12月8日 15:49 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7508734909)。「ani_スクロールを定義で追加して。」。変更：2026年12月8日 17:12 JST、タコ山田（`noriakiumei`）、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7510596251)。前の定義の「（コードでは `app/src/actor.ts` の `scroll`）」を、コードとの対応を `docs/motions.md` に移したので消した |
| ani_体重移動 | 立っているあいだ、左右の足に体重を乗せかえる動き。何もしないで立っていると小さく出て、指示がないあいだは、ときどき大きく出る。 | タコ山田（`noriakiumei`）、2026年12月8日 16:19 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509494025)。「この案で全部決める」 |
| ani_はねる | その場で小さくはねる動き。 | タコ山田（`noriakiumei`）、2026年12月8日 16:19 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509494025)。「この案で全部決める」 |
| ani_しゃがむ | しゃがんで、立ち上がる動き。 | タコ山田（`noriakiumei`）、2026年12月8日 16:19 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509494025)。「この案で全部決める」 |
| ani_タイピング | キーボードを打つように手を動かす動き。 | タコ山田（`noriakiumei`）、2026年12月8日 16:19 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509494025)。「この案で全部決める」 |
| ani_カーソルになる | 浮かんで、指先をマウスカーソルにつけて動く動き。 | タコ山田（`noriakiumei`）、2026年12月8日 16:19 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509494025)。「この案で全部決める」 |
| ani_回される | 使う人が Ctrl を押しながらドラッグして、NEMU. を回しているあいだの動き。 | タコ山田（`noriakiumei`）、2026年12月8日 16:19 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509494025)。「この案で全部決める」 |
| ani_考え中 | 状態が「考え中」のあいだの動き。首をかしげるように、ゆっくり左右へゆれる。 | タコ山田（`noriakiumei`）、2026年12月8日 16:19 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509494025)。「この案で全部決める」 |
| ani_作業中 | 状態が「作業中」のあいだの動き。せかせかと小さくはねる。 | タコ山田（`noriakiumei`）、2026年12月8日 16:19 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509494025)。「この案で全部決める」 |
| ani_ポケットにしまう | タブやウィンドウを閉じたとき、閉じたものをぽんっと小さくして、腰のポーチ（ポケット）にしまう動き。閉じた場所に紙が出て、ふくらんでから粒になり、弧を描いてポーチへ飛びこむ。NEMU. は手をかざし、しまったら小さくはねてポーチをたたく。 | タコ山田（`noriakiumei`）、2026年12月9日 0:50 JST、[PR #292 の記録](https://github.com/p2hacks2026/pre-06/pull/292)。名前の案から「ani_ポケットにしまう」を選んだ。動きは 2026年12月9日 1:03 JST、同じ記録。「家具をしまう動き」の版を「そっちを129にする」 |
| ani_たたんでしまう | ani_ポケットにしまう の別の版。閉じたタブやウィンドウが紙になって手もとへ飛んでくるのを両手で受け取り、上から下・右から左へ 2 回たたんで、腰のポーチ（ポケット）に入れ、ぽんぽんとたたく動き。 | タコ山田（`noriakiumei`）、2026年12月9日 7:38 JST、[PR #292 の記録](https://github.com/p2hacks2026/pre-06/pull/292)。たたむ版も「これら両方のバージョン入れる」。名前は 2026年12月9日 7:39 JST、同じ記録。名前の案から「ani_たたんでしまう」を選んだ |
| ani_確認待ち | 状態が「確認待ち」のあいだの動き。のぞきこむように前へ傾く。 | タコ山田（`noriakiumei`）、2026年12月8日 16:19 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509494025)。「この案で全部決める」 |
| ani_困った | 状態が「困った」のあいだの動き。しょんぼり後ろへ傾いて、小さくふるえる。 | タコ山田（`noriakiumei`）、2026年12月8日 16:19 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509494025)。「この案で全部決める」 |
| ani_登場 | 起動のとき、下からせり上がって出てくる動き。 | タコ山田（`noriakiumei`）、2026年12月8日 16:19 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509494025)。「この案で全部決める」 |
| ani_退場 | 終了のとき、セリフのあとに消える動き。 | タコ山田（`noriakiumei`）、2026年12月8日 16:19 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509494025)。「この案で全部決める」 |
| 裏操作モード | NEMU. の設定の1つ。設定画面の「AI に任せる」と、タスクトレイの「AI に任せる」で切り替える（はじめはオン）。オンのときは、AI に任せた操作を本物のマウス・キーボードを使わずに裏で行うので、使う人はそのあいだも PC を使える。NEMU. はその場で透明なパネルを指で押す。オフのときは、NEMU. が全身で動いて本物のマウスで押す。 | タコ山田（`noriakiumei`）、2026年12月9日 0:46 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7522318315)。「259を見直して適切な定義をしてPRする」に対する定義案のカードで「この案で3つとも定義する」 |
| フルアクセスモード | 設定画面の「AI に任せる」→「全部任せる（フルアクセスモード）」の設定（はじめはオン）。オンのときは、AI が操作や道具を使う前に使う人に聞かない。オフのときは、取り消せない操作（送信・購入・削除・投稿など）、コマンドの実行、読むだけではない道具の前などに、確認カードで使う人に聞く。 | タコ山田（`noriakiumei`）、2026年12月9日 0:46 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7522318315)。「259を見直して適切な定義をしてPRする」に対する定義案のカードで「この案で3つとも定義する」 |
| 確認カード | NEMU. が使う人に「いい？」と聞くために、チャットのウィンドウに出す OK／やめる のカード。フルアクセスモードがオフのときの取り消せない操作の前などと、途中で終わった作業を続けるかを聞くときに出る。 | タコ山田（`noriakiumei`）、2026年12月9日 0:46 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7522318315)。「259を見直して適切な定義をしてPRする」に対する定義案のカードで「この案で3つとも定義する」 |
| ネルカ | ネムの兄。 | こうのすけ、2026年12月9日 JST、[Issue #337 の「決まったこと」](https://github.com/p2hacks2026/pre-06/issues/337)。「ネルカはネムの兄」 |
| GUI | パソコンの側。アイコン、開いているウィンドウやウェブ、パソコンのシステムと内部を、まとめて指す。空間は、奥から手前へ GUI → NEMU.スペース → モニター側 の順に並ぶ。ボタンやメニューなどの画面の部品だけを指す、ふつうの「GUI」より広い。 | タコ山田（`noriakiumei`）、2026年12月10日 17:24 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J?thread=cmsg_01Btc54GtwFx8SqU879QSR1JDq4pVKGtS7G4P4yw79Vec3)。「GUI（パソコン側、アイコン、パソコンのシステム、パソコン内部）」「この順番で概念的？空間的に並んでいる」 |
| NEMU.スペース | NEMU. がいる空間。NEMU. の家も入る。GUI とモニター側のあいだにある。 | タコ山田（`noriakiumei`）、2026年12月10日 17:24 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J?thread=cmsg_01Btc54GtwFx8SqU879QSR1JDq4pVKGtS7G4P4yw79Vec3)。「NEMU.スペース（NEMU.の家、NEMU.がいる空間）」 |
| モニター側 | 人間（使う人）がいる空間。NEMU. から見て、GUI と反対の側にある。 | タコ山田（`noriakiumei`）、2026年12月10日 17:24 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J?thread=cmsg_01Btc54GtwFx8SqU879QSR1JDq4pVKGtS7G4P4yw79Vec3)。「モニター側（人間がいる空間）」 |
| 待機アニメーション | 指示がないあいだに NEMU. がする動き。足が移動するかどうかで、動的待機アニメーションと静的待機アニメーションに分ける。 | タコ山田（`noriakiumei`）、2026年12月10日 17:24 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J?thread=cmsg_01Btc54GtwFx8SqU879QSR1JDq4pVKGtS7G4P4yw79Vec3)。「待機アニメションの中の、NEMUの足が移動するか、しないかで分類」 |
| 動的待機アニメーション／静的待機アニメーション | 待機アニメーションのうち、NEMU. の足が移動するもの（床の別の場所へ踏み出すもの。例：ふらふら歩いて眺める動き）が「動的」、移動しないもの（例：ani_あくび）が「静的」。足先が動いても、足が元の場所のままなら「静的」（例：ani_つま先トントン）。 | タコ山田（`noriakiumei`）、2026年12月10日 17:24 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J?thread=cmsg_01Btc54GtwFx8SqU879QSR1JDq4pVKGtS7G4P4yw79Vec3)。「動的/静的待機アニメーションという言葉を定義、待機アニメションの中の、NEMUの足が移動するか、しないかで分類。」 |
| 移動アニメーション | NEMU. の横の位置が変わる動き（例：ani_歩く、ani_カーソルになる）。その場で上下するだけの動き（例：ani_ジャンプ）は入らない。指示のあるなしは問わないので、動的待機アニメーションと移動アニメーションの両方に当てはまる動きもある。 | タコ山田（`noriakiumei`）、2026年12月10日 17:24 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J?thread=cmsg_01Btc54GtwFx8SqU879QSR1JDq4pVKGtS7G4P4yw79Vec3)。「移動アニメーションという言葉を定義、移動するアニメーション、NEMUの横の位置が変わるものとする。」。変更：2026年12月11日 JST、タコ山田（`noriakiumei`）が `ani_ジェットパックで飛ぶ` を外すと決めたので（[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J?thread=cmsg_01Btc54GtwFx8SqU879QSR1JYLHv73nqymbiF7zQPX8H67)）、例を ani_カーソルになる に替えた。前の定義の例は「ani_歩く、`ani_ジェットパックで飛ぶ`」 |
| 中間アニメーション | 動きと動きのあいだを自然につなぐもの。枠組み（つなぐ役割）と、アニメーションそのものの、両方を指す。<br>枠組みとして：ほかの動き（とくに動的待機アニメーションと移動アニメーション）を途中で止めたり、IK で調整したりして、つなぎに使うとき、その動きは中間アニメーションでもある。<br>アニメーションとして：つなぎのために、ほかの動きに調整を加えて新しく作った動き。<br>中間アニメーションでは、体の向きは 360° のどの向きにもなる。そのうえで、①モニター側に人間がいることを知っていて、話しかけたり、見たり、意識したりする。②指示がないときは、動きが終わっても体の向きをすぐには変えない。しばらくしてから、ゆっくりした足踏み、動的待機アニメーション、移動アニメーションなどで変える（向きを変えながら移動してもよい）。③GUI の中の新しく開いたウェブに興味を持ったり、ずっと開いているウェブを少し見に行ったりする。 | タコ山田（`noriakiumei`）、2026年12月10日 17:24 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J?thread=cmsg_01Btc54GtwFx8SqU879QSR1JDq4pVKGtS7G4P4yw79Vec3)。「中間アニメーションはアニメーションの枠組みとアニメーションとしての両方の側面を持つ」「動的待機、移動アニメーションは途中で止めることで様々なアニメーションの中間の自然なつなぎとしての役割を果たす」「調整を加えられて中間アニメーションとして新しく作られることがある」 |
| 行動記録ファイル | 動きと中間アニメーションの組み合わせと、その評価を記録するファイル。いろいろな組み合わせを試し、AI と人間の評価を重みとしてためていき、動きのおおまかなテンプレートにする。しくみは NEMU. とネルカの記憶に近いが、会話や出来事を覚える記憶とは別のもの。 | タコ山田（`noriakiumei`）、2026年12月10日 17:24 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J?thread=cmsg_01Btc54GtwFx8SqU879QSR1JDq4pVKGtS7G4P4yw79Vec3)。「いくつもアニメーションとアニメーションの中間アニメーションの組み合わせパターンを検証し、AIと人間で評価する。この評価が重みづけとなって行動記録ファイルに記録されていき、最終的に動きの大まかなテンプレートが完成する」 |
| ふだんの Chrome | NEMU. の拡張を通して操作する、使う人が普段使っている Chrome。 | タコ山田（`noriakiumei`）、2026年12月10日 18:14 JST、[PR #407](https://github.com/p2hacks2026/pre-06/pull/407) の定義案に対して、Claude のプロジェクトのチャットで「issue407は、この定義でマ-ジ。」 |
| 専用の Chrome | NEMU. が使う人の普段のプロフィールとは別に開く Chrome。 | タコ山田（`noriakiumei`）、2026年12月10日 18:14 JST、[PR #407](https://github.com/p2hacks2026/pre-06/pull/407) の定義案に対して、Claude のプロジェクトのチャットで「issue407は、この定義でマ-ジ。」 |
| 共有の出来事ログ | 箱庭で何が起きたかを、ネムとネルカそれぞれの日記とは別に残し、2人が読める記録。 | タコ山田（`noriakiumei`）、2026年12月10日 18:14 JST、[PR #407](https://github.com/p2hacks2026/pre-06/pull/407) の定義案に対して、Claude のプロジェクトのチャットで「issue407は、この定義でマ-ジ。」 |
| 透明なパネル | NEMU. のアニメーションの中で、NEMU. が手で動かす透明なパネルのエフェクト。例：裏操作モードのとき、NEMU. が指で押す。 | タコ山田（`noriakiumei`）、2026年12月10日 18:16 JST、[PR #336](https://github.com/p2hacks2026/pre-06/pull/336) について、Claude のプロジェクトのチャットで「透明なパネルはアニメーションにおけるネムが動かす透明なパネルエフェクトのことです」「あなたの方で正式な定義を調整してください」 |
| 通話のカンペ | 通話中に、NEMU. が自動でカンペ（次の話題を書いた板）を出す機能。カンペを有効にする機能と、NEMU. がカンペを見せるアニメーションを合わせたもの。 | タコ山田（`noriakiumei`）、2026年12月10日 18:16 JST、[PR #336](https://github.com/p2hacks2026/pre-06/pull/336) について、Claude のプロジェクトのチャットで「通話のカンペはアニメーションのカンペを見せるというアニメーションとカンペを有効にするという機能を複合した通話中にネムが自動でカンペを出してくれるというものです」「あなたの方で正式な定義を調整してください」 |
| NEMU. 図鑑 | NEMU. がいまできることを、目で見てわかるようにまとめた、開発チーム向けのページ。チームの全員がいまの状況をつかめるようにし、「自分が置いて行かれている感」をなくすためのもの。 | タコ山田（`noriakiumei`）、2026年12月10日 18:43 JST、[Claude のプロジェクトのチャット](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J)。「開発側にとって大事なもので、チームメンバーが「今NEMU.は何ができるか」が視覚的にわかるようにすることで、状況の把握と、「自分が置いて行かれている感」の解消を目指したもの」「この内容をきれいにして定義して」 |
| 箱庭 | ネムとネルカが暮らす家全体。ネムの部屋だけではなく、2LDK の断面として見せる。 | こうのすけ、2026年12月9日 JST、[Issue #337 の「決まったこと」](https://github.com/p2hacks2026/pre-06/issues/337)。「箱庭はネムの部屋 1 つでなく、ネムとネルカの家まるごと（2LDK の断面）にする」 |
| ani_後ろに手をついてぶらぶら | 腰かけているときだけの静的待機アニメーション。ふちから下ろした脚を左右かわるがわる前後にぶらぶら振りながら、途中で後ろに手をついて体を後ろへ倒し、しばらくしてから体を起こす。人が座って足を振るところを撮って測った振り方でコードが骨を回す。前からある足ぶらぶら（コードでの名前は `swing`）とは別の動き。 | タコ山田（`noriakiumei`）、2026年12月10日 17:54 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J?thread=cmsg_01Btc54GtwFx8SqU879QSR1JKspE5bEkVfHSCkz6nmijZ2)。撮った 6 つの動きについて「これらのアニメーションを作っておいて。これらの定義は任せる。」（名前と意味の文は、任されて AI が書いた。撮った動きのファイル名「座ってぶらぶら_真ん中_後ろ_真ん中_後ろ」から） |
| ani_かがんでのぞきこむ | 立っているときの静的待機アニメーション。手を腰のうしろで組んだまま上体を前へ倒し、足もとをのぞきこんでから、ゆっくり体を起こして手を下ろす。人が同じ動きをするところを撮って測った角度と時刻でコードが骨を回す。 | タコ山田（`noriakiumei`）、2026年12月11日 7:13 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J?thread=cmsg_01Btc54GtwFx8SqU879QSR1JBz5xHoUJzh23tHTbXEfBdW)。「新しい動きの名前（ani_）と定義を、今夜は Claude に任せますか」に「任せる」を選んだ（名前と意味の文は、任されて AI が書いた。撮った動画「大本.MOV」の動きから） |
| ani_上を見上げる | 立っているときの静的待機アニメーション。手を腰のうしろで組み、上半身を片側へ向けて高いところを見上げ、視線をゆっくり左右へ動かしてから下ろす。人が同じ動きをするところを撮って測った角度と時刻でコードが骨を回す。 | タコ山田（`noriakiumei`）、2026年12月11日 7:13 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J?thread=cmsg_01Btc54GtwFx8SqU879QSR1JBz5xHoUJzh23tHTbXEfBdW)。「新しい動きの名前（ani_）と定義を、今夜は Claude に任せますか」に「任せる」を選んだ（名前と意味の文は、任されて AI が書いた。撮った動画「大本.MOV」の動きから） |
| ani_腕を組んで見上げる | 立っているときの静的待機アニメーション。腕を組み、上半身を斜めへ向けて首をかしげ、上を見たまましばらく考えてから腕を解く。前からある腕を組む動き（コードでの名前は `armsCrossed`）とは別の動き。人が同じ動きをするところを撮って測った角度と時刻でコードが骨を回す。 | タコ山田（`noriakiumei`）、2026年12月11日 7:13 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J?thread=cmsg_01Btc54GtwFx8SqU879QSR1JBz5xHoUJzh23tHTbXEfBdW)。「新しい動きの名前（ani_）と定義を、今夜は Claude に任せますか」に「任せる」を選んだ（名前と意味の文は、任されて AI が書いた。撮った動画「大本.MOV」の動きから） |
| ani_手を後ろで組んで立つ | 立っているときの静的待機アニメーション。手を腰のうしろで組んで片足に体重を預け、横をちらっと見てから、正面へ戻って手を下ろす。人が同じ動きをするところを撮って測った角度と時刻でコードが骨を回す。 | タコ山田（`noriakiumei`）、2026年12月11日 16:35 JST、[Claude のプロジェクトのチャット](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J)。AI が出した名前の案「手を後ろで組んで立つ」「ぼんやり見上げる」について「名前は今のままでいい。」（意味の文は AI が書いた。撮った動画「大本.MOV」の動きから） |
| ani_ぼんやり見上げる | 立っているときの静的待機アニメーション。腕を下ろしたまま上をゆっくり見上げて眺め、しばらくして視線を下ろす。人が同じ動きをするところを撮って測った角度と時刻でコードが骨を回す。 | タコ山田（`noriakiumei`）、2026年12月11日 16:35 JST、[Claude のプロジェクトのチャット](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J)。AI が出した名前の案「手を後ろで組んで立つ」「ぼんやり見上げる」について「名前は今のままでいい。」（意味の文は AI が書いた。撮った動画「大本.MOV」の動きから） |
| 地面認識モード | NEMU. がタスクバーの上端や、ウィンドウの上のふち、タブ列などを地面として認識する設定。オンのとき、足元に地面がなければ、真下のいちばん近い地面に降りる。 | 三浦 碧月（`miura201`）、2026年12月12日 JST、[PR #649 の決定の記録](https://github.com/p2hacks2026/pre-06/pull/649#決定の記録)。ChatGPT のプロジェクトのチャットで3案を承認。 |
| 画面の地図 | デスクトップに表示されているウィンドウの枠と重なり順をまとめたデータ。NEMU. が腰かけられるふちや、ウィンドウの後ろに隠れる範囲の判定に使う。 | 三浦 碧月（`miura201`）、2026年12月12日 JST、[PR #649 の決定の記録](https://github.com/p2hacks2026/pre-06/pull/649#決定の記録)。ChatGPT のプロジェクトのチャットで3案を承認。 |
| HOME | NEMU. のメインウィンドウ。ネムとネルカが暮らす箱庭とチャットを表示し、ウィンドウが狭いときは切り替えて使う。 | 三浦 碧月（`miura201`）、2026年12月12日 JST、[PR #649 の決定の記録](https://github.com/p2hacks2026/pre-06/pull/649#決定の記録)。ChatGPT のプロジェクトのチャットで3案を承認。 |
| ！ | ネムの心が動いたしるしとして、頭の上に出る表示。暮らしの出来事、ルーティンの知らせ、任せた作業の結果、途中で止まった作業を続けるかの確認があるときに出て、クリックされるまで待つ。クリックするとネムがその内容を話す。2件以上たまると右上に件数が出る。音や点滅で急かす通知とは違う。漫符の「びっくり（！）」とは別のもの。 | タコ山田（`noriakiumei`）、2026年12月12日 21:33 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7651655101)。「7語ともこの案で定義する」 |
| ani_曲に乗る | 使う人が曲を聞いているあいだ、曲に合わせて体を揺らす動き。 | タコ山田（`noriakiumei`）、2026年12月12日 21:33 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7651655101)。「7語ともこの案で定義する」 |
| ani_曲に合わせてフルで踊る | 「踊る」のうち、その曲で踊ると決めた踊りを、曲の始まりから終わりまで踊る動き。サビだけ・一部だけで踊る動きは、このあと別の名前に分けていく。 | タコ山田（`noriakiumei`）、2026年12月24日 14:12 JST、[Claude のプロジェクトのチャット](https://claude.ai/code/project/chan_012jjSdQ9kRKcvNc1tXP1ZP5)。「『ani_曲に合わせてフルで踊る』にしよう。ここから、さびだけとか、一部だけとかに分割していく」。説明の文は AI の案。 |
| ani_撫でられる | マウスカーソルで頭を撫でられているあいだの動き。 | タコ山田（`noriakiumei`）、2026年12月12日 21:33 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7651655101)。「7語ともこの案で定義する」 |
| ani_座る | ウィンドウの上のふちやタスクバーの上の端に腰かけるまでの動き。 | タコ山田（`noriakiumei`）、2026年12月12日 21:33 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7651655101)。「7語ともこの案で定義する」 |
| ani_立ち上がる | 腰かけたネムが、ふちに手をついて立ち上がる動き。 | タコ山田（`noriakiumei`）、2026年12月12日 21:33 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7651655101)。「7語ともこの案で定義する」 |
| ani_足ぶらぶら | 腰かけているときだけの待機の動き。下ろした脚を揺らす。 | タコ山田（`noriakiumei`）、2026年12月12日 21:33 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7651655101)。「7語ともこの案で定義する」 |
| ani_タブを開く | 新しいタブを開くとき、腰のポーチから光る粒を出して投げ、紙のタブに広げる動き。 | タコ山田（`noriakiumei`）、2026年12月12日 21:33 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7651655101)。「7語ともこの案で定義する」 |
| 曲にノル | 音楽を聴きながら、拍に合わせて体を揺らしたり、足踏みしたりすること。「踊る」とは別のもの。動きの名前は ani_曲に乗る。 | タコ山田（`noriakiumei`）、2026年12月24日 14:01 JST、[Claude のプロジェクトのチャット](https://claude.ai/code/project/chan_012jjSdQ9kRKcvNc1tXP1ZP5)。「曲に合わせて『踊る』と『曲にノル』は別で定義しておいて」。文は AI の案。 |
| 踊る | 覚えた振り付けを、曲に合わせて踊ること。「曲にノル」とは別のもの。踊りの増やし方は「踊りを覚える」。 | タコ山田（`noriakiumei`）、2026年12月24日 14:01 JST、[Claude のプロジェクトのチャット](https://claude.ai/code/project/chan_012jjSdQ9kRKcvNc1tXP1ZP5)。「曲に合わせて『踊る』と『曲にノル』は別で定義しておいて」。文は AI の案。 |
| 踊りを覚える | 曲に合う踊りの配布情報（動画・動きの記録・MMD のモーションなどの、配布場所・作者・利用条件）をなるべくすべて調べ、使ってよいものから選んで、NEMU. の体で拍に合わせて踊れる形にして残すこと。NEMU. が自分から行うときは、使う人が PC を使っていないあいだに行う。使う人がファイルを選んで覚えさせることもふくむ。 | タコ山田（`noriakiumei`）、2026年12月24日 13:42 JST、[Claude のプロジェクトのチャット](https://claude.ai/code/project/chan_012jjSdQ9kRKcvNc1tXP1ZP5?thread=cmsg_012jjSdQ9kRKcvNc1tXP1ZP59bhDy8g9t5KXSnuxW6YVLz)。「『踊りを覚える』ときはなるべくすべての配布情報を調べるようにしたほうがいい。『踊りを覚える』は定義しておいて。『踊りを覚える』時間はユーザーが使わないとき、使ってないときがいいかも」。文は AI がこの言葉から書いた。 |

## 未定義

チームで意味がまだそろっていない言葉は、資料での使われ方を記録します。

| 用語 | 資料での使われ方 | 出どころ |
| --- | --- | --- |

## 使わない

人も AI も、文章を書くときは次の表記にそろえます。

| 使わない表記 | 使う表記 | 出どころ |
| --- | --- | --- |
| 窓 | ウィンドウ | タコ山田（`noriakiumei`）、2026年12月6日の[判断記録]。 |
| トレイ | タスクトレイ | タコ山田（`noriakiumei`）、2026年12月8日 17:12 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7510596251)。「3つとも直す」 |
| ani_ポチ | ani_クリック | タコ山田（`noriakiumei`）、2026年12月8日 16:17 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509378268)。「２定義のani_ポチをani_クリックに変更」 |
| ポチ | ani_クリック | タコ山田（`noriakiumei`）、2026年12月8日 13:53 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7507975554)。「ポチ」を「ani_ポチ」に「変える」。そのあと 16:17 JST に ani_クリック に変更、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509378268) |
| ani_背伸びジャンプ | ani_背伸びジャンプで押す | タコ山田（`noriakiumei`）、2026年12月8日 16:19 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509494025)。「この案で全部決める」 |
| ani_大ジャンプ | ani_大ジャンプで押す | タコ山田（`noriakiumei`）、2026年12月8日 16:19 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509494025)。「この案で全部決める」 |
| ani_立ち待ち | ani_体重移動 | タコ山田（`noriakiumei`）、2026年12月8日 16:19 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7509494025)。「この案で全部決める」（ani_体重移動 にまとめる） |
| ani_押す | 組み合わせの動きなので、ani_ の名前を並べて書く（例：ani_歩く → ani_クリック） | タコ山田（`noriakiumei`）、2026年12月8日 15:31 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7508327417)。「ani_押すは消す」。同 15:32 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7508346720)。「単体のアニメーションのものをani_とつける」 |
| ani_ゆっくり歩く | ani_歩く（ゆっくり歩く動きは外した） | タコ山田（`noriakiumei`）、2026年12月11日 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J?thread=cmsg_01Btc54GtwFx8SqU879QSR1JYLHv73nqymbiF7zQPX8H67)。「今から言う動き、モーション全部、リモートのメインから外してください」 |
| ani_よじ上る | なし（よじ上る動きは外した） | タコ山田（`noriakiumei`）、2026年12月11日 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J?thread=cmsg_01Btc54GtwFx8SqU879QSR1JYLHv73nqymbiF7zQPX8H67)。「今から言う動き、モーション全部、リモートのメインから外してください」 |
| ani_ジェットパックで飛ぶ | なし（飛ぶ動きは外した） | タコ山田（`noriakiumei`）、2026年12月11日 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J?thread=cmsg_01Btc54GtwFx8SqU879QSR1JYLHv73nqymbiF7zQPX8H67)。「今から言う動き、モーション全部、リモートのメインから外してください」 |
| ani_立って押す | 押し方の名前（ani_クリック・ani_背伸びジャンプで押す など。立ったまま押す動きは外した） | タコ山田（`noriakiumei`）、2026年12月11日 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_01Btc54GtwFx8SqU879QSR1J?thread=cmsg_01Btc54GtwFx8SqU879QSR1JYLHv73nqymbiF7zQPX8H67)。「今から言う動き、モーション全部、リモートのメインから外してください」 |

[判断記録]: https://docs.google.com/document/d/1bnnhLwjlG_re54MVZk0j093aK-yA4YNUR9-HyB6TRrI/edit
[要件定義]: https://docs.google.com/document/d/17MalGHdkl5Nn8qTqXPV_VHhoMOEcNsTKEPI5Ym7mb1A/edit
[12/6 議事録]: https://docs.google.com/document/d/1bCu1mB8Qxm-OcEjOGmZdJIIeSEKvPBGL8-63QrSDxqw/edit
[PR #94 のレビュー]: https://github.com/p2hacks2026/pre-06/pull/94#pullrequestreview-6215821527
