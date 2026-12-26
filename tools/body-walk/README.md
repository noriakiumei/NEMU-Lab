# body-walk

骨格・足の支え・重心から、キャラの体つきに合わせた歩き 1 周期（2 歩を 96 コマ）を作るスクリプト。撮った歩き（`tools/bn-walk`）は使わない。

```
python3 tools/body-walk/build.py app/public/models/nemu.vrm app/src/characters/clips/body-walk.json
python3 tools/body-walk/build.py app/public/models/nelka.vrm app/src/characters/clips/body-walk-nelka.json
```

- 体つき（大きさの倍率と靴の形）は、VRM のファイル名で `BODIES` から選ぶ。モデルを替えたら、アプリが測る値（`vrm.ts` の `scaleVrm`・`measureSole`）に合わせて直す。どのキャラがどれを使うかは `characters/index.ts` の `ownWalk`。

- numpy と scipy が要る。VRM は Git LFS の中身が要る。
- 決める順番：足の裏のどこを床に残すか（かかと → 足の裏 → つま先の付け根）→ 骨盤 → 両脚（逆運動学）→ 上半身と腕 → 体重が床を押す点が、支えている足の裏を通るまで骨盤を直す。
- 分節の質量は、人の割合をもとに頭を重くした目安。測った値ではない。
- 考え方は [gait-motion-lab](https://github.com/na-bey/gait-motion-lab)（MIT）の説明（MECHANICS.md）を参考にした。ひざの角度（`KNEE`）は、同じ教材の設定値を目安に決めた。コードは写していない。
- 骨盤の高さは、支えるひざが `KNEE` の角度より伸びない範囲で、いちばん高いなめらかな曲線にする。
- アプリのふだんの歩き（ani_歩く）。前の歩きと見比べるときは、`localStorage` の `nemu.walkClip` に `normal` を入れる。
- 決めた理由は [docs/decisions/060-walk-from-body.md](../../docs/decisions/060-walk-from-body.md)。
