# bn-walk

ani_歩く の形のもとになる、バンダイナムコ研究所のモーションデータ（[Bandai-Namco-Research-Motiondataset](https://github.com/BandaiNamcoResearchInc/Bandai-Namco-Research-Motiondataset)、CC BY-NC 4.0）の歩きを、NEMU. の骨（VRM の正規化した骨）の回転に変換するスクリプト。

- 出力は `app/src/characters/clips/bn-walk-<スタイル>.json`（1 周期 = 2 歩を 48 コマ）。アプリでの使い方は `app/src/characters/walk-clip.ts`。
- データセット 2 の `dataset-2_walk_<スタイル>_001.bvh` を入力にする。BVH 本体はリポジトリに入れない。
- 使うには Python と numpy・scipy が要る。
- 決めた理由は [docs/decisions/035-walk-from-bn-data.md](../../docs/decisions/035-walk-from-bn-data.md)。
