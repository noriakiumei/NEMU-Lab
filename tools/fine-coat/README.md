# すそと袖を細かくする試し（中止）と、めり込みの測り方

2026-12-24 に中止した試し。アプリでは使わない。3D モデルを設計から作り直すときの、測り方の元として残す。

- `refine.mjs`：`nemu.vrm` のすそと袖を細かくして、別のファイルに書く
- `zz-measure.mjs`：動きごとに、脚と腕が服に入った割合・深さ、すその揺れ、伸び、重さを測る。`app/` に置いて `K=motion-sit,motion-walk T=3 M=nemu node zz-measure.mjs` で動かす（`M` は `app/public/models/` のファイル名）
- `zz-vite.mjs`・`zz-shot.html`・`zz-shot.ts`：モデルを並べて描く画面。`app/` に置いて使う（`zz-shot.html?k=motion-sit@3@s&m=nemu`。絵は `app/zz-shot.png` に書かれるので、コミットしない）
