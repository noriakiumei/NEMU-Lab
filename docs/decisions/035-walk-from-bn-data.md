# 035: ani_歩く は、バンダイナムコ研究所の撮った歩きで動かす

変更：2026-12-25、ふだんの歩きは [060](060-walk-from-body.md) に置きかえた。撮った歩きは見比べ用に残す

- 日付：2026-12-11
- 決めた人：タコ山田（`noriakiumei`）。「歩きのモーションがダメになってるから、1つ前に戻す」「ここのバンダイナムコの動きまで戻す。データがない場合初期のほう」（2026-12-11、Claude のプロジェクトのチャット）。歩き以外の動きは、つなぎの直しを残したままにする（同じスレッドの選択）
- 前の決定：[008: NEMU. の動きは、コードで骨を回して作る](008-motion-by-code.md)、[027: ani_歩く の足は、床に置いた場所に残して運ぶ](027-foot-planted-gait.md)（歩きの足の運びの部分だけ置きかえる）

## 決めたこと

- 進む向きを向いて歩くとき（ani_歩く・`ani_ゆっくり歩く`）は、[Bandai-Namco-Research-Motiondataset](https://github.com/BandaiNamcoResearchInc/Bandai-Namco-Research-Motiondataset) のデータセット 2 の歩き（normal）を、NEMU. の骨に変換した 1 周期で、脚・腰・腕・頭を動かす（`app/src/characters/walk-clip.ts`、データは `app/src/characters/clips/bn-walk-*.json`、変換は `tools/bn-walk/retarget.py`）。
  - 1 歩の長さは、データの歩幅を NEMU. の脚の長さに合わせたもの。足の運びは、進んだ距離で進める。
  - 歩いているあいだは、027 の足を床に置く運び（`gait.ts`）を止める。止まると、立っている形へ戻ってから `gait.ts` に戻る。
  - `ani_ゆっくり歩く` は、同じ歩きを、進む速さに合わせてゆっくり回す（`slow-walk.ts` の形は使わない）。
  - すぐそばへ横・後ろへ足を運ぶとき、変わった歩き方（指示書 H）は、いままでどおり `gait.ts`。
  - 歩き方は 7 通り（normal・active・youthful・feminine・masculine・elderly・exhausted）を入れてある。（060 までは）ふだんは normal。デバッグ用に `localStorage` の `nemu.walkClip` で切りかえられ、`off` で前の式に戻る。
- ライセンスは CC BY-NC 4.0。非営利の作品として使う。設定の画面のいちばん下にクレジットを出す。アプリを売る・有料にするときは、別の素材に替える。

## 理由

- 式で作った歩きより、かかとから着いてつま先で蹴る、人の歩きに見える（検証ページ：https://claude.ai/artifact/U29eqZu8scQwvsozbkgWFo ）。
- 押す・ジャンプ・しゃがむなどはデータにないので、コードの動きのまま。

## まだ確かめていないこと

- 足を床に留めずに脚を回すので、仮の体で 3.2 m 歩くと足が合わせて 15 cm ほど滑る（`gait.ts` のときのテストの上限 15 cm を 20 cm にした）。NEMU. の体（VRM）では測っていない。
