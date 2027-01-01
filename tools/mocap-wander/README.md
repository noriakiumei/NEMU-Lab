# mocap-wander

QuickMagic（動画から 3D の動きを作るサービス）で書き出した FBX（Girl FBX。骨は 3ds Max の Biped）から、待機の動き `wander`（[`docs/motions.md`](../../docs/motions.md)）のデータ `app/src/characters/clips/wander-mocap.json` を作る。FBX はリポジトリに入れない。

```
bash tools/mocap-wander/run.sh <入力.fbx>
```

`app/` の `npm install` と、Python の numpy・scipy が要る。

| ファイル | すること |
| --- | --- |
| `dump.mjs` | FBX を three.js の FBXLoader で読み、各コマの骨のワールドの位置と回転を取り出す |
| `retarget.py` | 骨の位置から向きを決めて、VRM の正規化した骨（T ポーズで回転 0）の回転に付けかえる。最初のコマが T ポーズではない（Original Pose）ので、骨の回転そのままではなく、位置で合わせる |
| `process.py` | 最初の向きを正面にそろえ、最後に、向きを変えて歩く所を左右入れかえてつなぎ、正面へ戻す |
| `finish.py` | 細かいふるえを取る。床についた足を見つけて、そのあいだは場所と向きを止め、靴の裏を床に平らにつける（ごく小さい踏みかえは止めたままにし、足を運ぶときは少し上げる）。元の場所に戻るよう、位置のずれを足を運んでいるコマに割りふる。腕を下ろして立った形からの出入りを足す。腰を床についた足に合わせて動かし、脚を IK で合わせる。腕と袖が体（コート）の中に入るコマは、手首を体の外へ出して腕を解き直す |
| `pack.py` | 1 秒 15 コマにして、アプリの JSON の形にする |
| `fk.py`・`nemu-skeleton.json` | NEMU. の骨の長さ（T ポーズの骨の位置）と、骨の位置の計算 |
| `nemu-body.json` | NEMU. の体（コートとポーチをふくむ）の断面と、靴の裏の大きさ。`finish.py` が、腕が体に入っていないか・靴の裏が床にもぐっていないかを見るのに使う。モデル（`app/public/models/nemu.vrm`）の T ポーズのメッシュから測った値で、`lower` は腰の骨、`upper` は胸の骨から見た高さごとの外形（左右対称の凸包。メートル） |

`finish.py` は、最後に確かめた値（足のすべり、靴の傾き、腕が体に入った深さなど）を出す。
