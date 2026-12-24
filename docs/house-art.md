# 箱庭の絵の作り方

箱庭（ネムとネルカの家、#383）の絵は `app/public/house/` にある。元の絵と、アプリの形に組み立てるスクリプトの使い方をここに書く。

## 道具の分け方（こうのすけ 2026/12/10）

- 家の絵（昼・夜）と、SD キャラの元イラスト（1 人 1 枚）は GPT Image（Codex CLI）で描く。
- SD キャラのポーズ違い・歩きのコマ（スプライトアニメーション）は、元イラストを参考に Nano Banana 3（Google Flow）で描く。
- 座る・寝る・料理しているところは、コマを重ねるのではなく、家の絵のその場所に Nano Banana 3 でキャラを椅子・布団ごと描き込む（こうのすけ 2026/12/10「すわってる椅子ごと描画したほうがいい」）。色・光は家の絵になじむ。
- レイヤー分け（キャラの手前に来る壁・家具）が要るときも Nano Banana 3 を使う。

## 元の絵

元の絵とプロンプトは [本家リポジトリ](https://github.com/noriakiumei/OyasumiDopaTec._2026P2HACKS/tree/claude/project-thread-ypab5u/_share/house) の `_share/house/` にある（ハッカソン前のリポジトリなので、絵とプロンプトだけを置いている）。

| ファイル | 道具 | 中身 |
| --- | --- | --- |
| house-day-01.png・house-night-01.png | GPT Image | 2LDK の 1 戸のアイソメトリックの断面（1536x1024、背景は透明）。夜は昼の絵の明かりだけを変えたもの |
| house-day-01-x2.png・house-night-01-x2.png | Real-ESRGAN（x4plus） | 上の 2 枚を `tools/house-art/upscale.py` で 4 倍にして、3072x2048 に縮めたもの。AI の拡大なので位置はずれない（Nano Banana 3 で描き直すと家具の位置がずれて、マスクや描き込みと重ならなくなる）。anime 6B の重みも試したが、壁や布の模様が消えてのっぺりしたので x4plus にした |
| sd-nemu-base-01.png・sd-nelka-base-01.png | GPT Image | SD キャラの元イラスト |
| scene/out/sd-nemu-base-02.png | Nano Banana 3 | ネムの元イラストの目を、ぐるぐるからふつうの目に直したもの（こうのすけ 2026/12/10）。描き込み・歩きはこれを参考にする |
| nb3/nemu-walk-fr-02.png・nemu-walk-bl-01.png | Nano Banana 3 | ネムの歩き（右手前向き・左奥向き、4 コマずつ）。fr-02 は目を直した版 |
| nb3/nelka-walk-01.png | Nano Banana 3 | ネルカの歩き（上の段が右手前向き、下の段が左奥向き） |
| scene/in-*.png・crops.json | （切り抜き） | 家の絵（昼）の 16:9 の切り抜き。crops.json は中心の x・y と幅 |
| scene/out/<キャラ>-<場所>.png | Nano Banana 3 | 切り抜きにキャラを描き込んだもの（2720x1530）。ネム：desk・sleep・phone・beanbag・sofa・eat、ネルカ：desk・sleep・cook・eat、2 人：both-eat。プロンプトは scene/prompts.txt |
| scene/anim/<キャラ>-<場所>-<1〜3>.jpg | Nano Banana 3 | scene/out の絵を渡して、同じ構図のまま手・足・顔だけ少し変えた動きのコマを 3 枚ずつ描かせたもの（x3 で 1 回） |
| pinch/out/<キャラ>-pinch-01.png・-02.png | GPT Image（デスクトップの Codex） | 頭のてっぺんをつままれてぶら下がった SD（1 枚目はふつう、2 枚目はじたばた）。1024 四方、背景は透明。プロンプトは pinch/ |
| nb3/house-day-occluder-mask-01.png | Nano Banana 3 | 家の絵のうち、キャラの手前に来る壁・家具をマゼンタ、ほかを白に塗り分けたマスク（壁・ソファ・食卓・台所・冷蔵庫・げた箱） |
| nb3/house-day-occluder-mask-02.jpg | Nano Banana 3 | 同じ形のマスクの 2 枚目（テレビ横の照明・テレビ台・植物・ローテーブル・椅子・ビーズクッション・かさ立て）。組み立てでは 2 枚を足し合わせる |

マスクは、家の絵を 16:9（1824x1026、左に 144px・上に 1px の灰色の余白）に広げてから Nano Banana 3 に渡す。Flow の出力は 16:9 なので、こうすると位置がずれない（家の絵を 3:2 のまま渡して、手前の家具だけを描き直してもらうと、位置がずれて使えなかった）。

## アプリの形に組み立てる

```sh
pip install numpy scipy pillow
python3 tools/house-art/build_assets.py <元の絵のフォルダ> app/public/house
```

元の絵のフォルダには house-day-01.png・house-night-01.png・house-day-01-x2.png・house-night-01-x2.png と、`nb3/`・`scene/`・`pinch/out/` に上の絵を置く。

座標（`house.json` の位置・大きさと `house.ts` の場所）は家の絵 1536x1024 の px のまま、絵だけをその 2 倍の画素で書き出す（`house.json` の `res`、`build_assets.py` の `R`）。寄ったときや高 DPI の画面で、絵が引き伸ばされてぼやけないようにするため。家の絵は上の x2 の絵を使い、手前の家具・キャラのコマ・描き込みは、もとの大きい絵（Nano Banana 3 の 2720x1530、つままれた絵の 1024 四方）から 2 倍で切り出す。マスク・差分・明るさの比は 1536x1024 で求め、切り抜きのふちだけ 2 倍でぼかす。アプリはアトラスから切り出すときに座標に `res` を掛ける。

出力は次のとおり。

- `house-day.webp`・`house-night.webp`：家の絵。アプリは時刻に合わせて 2 枚を混ぜる。
- `front-day.webp`・`front-night.webp`・`house.json` の `front`：マスクで切り抜いた手前の壁・家具。長い壁は たて 48px の帯に切り、かけらごとに「いちばん下の y」を奥行きにする。アプリはキャラの足もとの y と比べて、手前のものをキャラの上に描く。
- `nemu.webp`・`nelka.webp`・`house.json` の `sprites`：歩きのコマを 1 枚に詰めたもの。立っているときの高さが家の絵の中で 150px になるように縮める。つままれた絵（`pinch-0`・`pinch-1`）も同じ 1 枚に入れ、つまむ点（ネムはフードの先、ネルカはアホ毛の付け根）をコマの中の `px`・`py` に書く。アプリはつまんだところをその点に合わせ、そこを中心に揺らす。
- `scene-day.webp`・`scene-night.webp`・`house.json` の `scenes`：描き込んだ絵を切り抜き、元の家の絵との差が大きいところ（キャラと描き直された椅子・布団）だけを残したもの。色は、まわりの変わっていないところで元の絵にそろえる。夜の版は、昼と夜の家の絵の明るさの比（ぼかしたもの）を掛けて作る。`baseY` は重なる手前の家具のうちいちばん手前の y で、アプリはその家具より手前に描く。
- `house.json` の `scenes.*.frames`：動きのコマ。scene/anim の絵と、描き込んだ絵（コマ 0）との差があるところだけを切り抜いたもの（差がほとんどないコマは捨てる）。アプリは元の絵の上に重ね、0→1→…→n→…→1 と往復させる。速さは house.ts の `SCENE_FPS`（寝てるときはゆっくり）。
- `lightmap.webp`：夜と昼の明るさの比（1/8 の大きさ）。歩いているキャラに、夜はその場所の明るさを掛ける。
- 机の電気：絵は描き分けず、`house.ts` の `DESK_LAMP` で足す。ネルカが机に座っているあいだ、暗い時間は描いた絵に電球の色を掛けた明るさを、電気からの近さに合わせてネルカの部屋の中だけに足す（部屋のかたちと電気の位置は家の絵の px）。家の絵を描き直したら、この座標も合わせる。

切り抜きも 16:9 なので、Nano Banana 3 の出力は元の絵とずれずに重なる（1px のずれだけ探して直す）。

家の中の場所（机・ベッドなど）と歩く道は `app/src/house.ts` の `SPOTS`・`NODES`・`EDGES` に、家の絵のピクセルで書いてある。絵を描き直したら、ここも合わせて直す。
