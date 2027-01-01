# リップシンクの口の絵

ネム・ネルカのモデルに、リップシンクの口の絵（あいうえお × 小さく・大きく、閉じる）を入れる道具。しくみは [docs/voice.md](../../docs/voice.md) の「リップシンク」、決めた理由は [039](../../docs/decisions/039-lip-sync.md)。

```sh
pip install pillow numpy
python from_art.py nemu nemu-lips.png
python from_art.py nelka nelka-lips.png --nose nelka-mouth-atlas.png   # ネルカは鼻の先も写す（今の口の絵の並びから）
python build_vrm.py nemu-old.vrm nemu-lips.png ../../app/public/models/nemu.vrm
```

- `art/mouths.png`：口の絵の元。こうのすけが選んだ「あいうえお 口のアタリ」の参考イラストを、Google Flow の Image Extract で層に分けて口の形を確かめ、Nano Banana 3（2K）で同じ 5 つの口だけを大きく描き出したもの（左から あ・い・う・え・お、白地）
- `from_art.py`：`art/mouths.png` から 5 つの口を白地から切り抜き、顔に合う大きさにして 11 枚にする。小さく開いた口は大きい口を縦につぶしたもの、閉じた口（ん・っ）は線の色で描いた短い線。大きさは `STYLES`（あ の幅）・`WIDTH`（あ に対する幅）・`SMALL` で変える
- `build_vrm.py`：口の絵の並び（8 × 2 マス）の下に 2 段足し、表情 `lipA1`〜`lipO2`・`lipN` を足す。口の絵がもう 8 × 4 マスなら何もしない（作り直すときは、口の絵を足す前のモデルにかける）
- モデルの口の絵の並びは、VRM（glb）の中の画像 `mouth_atlas`
