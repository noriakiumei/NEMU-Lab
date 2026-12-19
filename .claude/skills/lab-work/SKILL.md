---
name: lab-work
description: NEMU-Lab で実装・不具合の修正・文書の変更をするときの手順。着手から PR まで。状況を聞かれただけ・レビューだけのときは使わない。
---

# 作業の手順

1. **始める**：Issue があれば `node tools/dev/dev.mjs start <番号> --ai <claude か codex>`、なければ `start --slug <短い英語> --kind <feature・fix・chore・experiment>`。もう専用の作業場所にいれば `--here`。出てきた「先に読むもの」だけを読む。
2. **重さを見る**：`node tools/dev/dev.mjs level <番号>`（Issue なしは、直しはじめてから番号なしで）。出た手順だけをする。軽い作業に、記録・レビューを足さない。
3. **直す**：不具合は、再現 → 原因 → 落ちるテスト → 直す。調べものは `git grep` と必要な行だけを読む。大きいファイルを丸ごと読まない。
4. **確かめる**：`node tools/dev/dev.mjs test`。通ったもののログは出ない。落ちたら、出た要点を先に見て、足りないときだけログのファイルを開く。
5. **重い作業だけ**：コミットしてから lab-review の手順で、別の AI に見せる。
6. **記録する**（軽い作業は、コミットか PR に「開発記録：不要（理由）」で足りる）：`node tools/dev/dev.mjs record <短い英語>`。事実は道具が入れる。判断・原因・未検証・再開地点を書く。Issue に条件があれば「受け入れ条件：<満たした数>/<全部>」を「確かめたこと」に書く。
7. **終わったか確かめる**：コミットして `node tools/dev/dev.mjs done`。✗ があれば終わっていない。「機械では分からないこと」は 1 つずつ確かめ、確かめていないものは「未検証」に書く。
8. **PR を作る**：`.github/pull_request_template.md` の欄を埋め、`gh pr create -R noriakiumei/NEMU-Lab`。マージは lab-merge。

途中で止まる・別の AI に渡すときは lab-handoff。範囲の外で見つけたものは Issue にし、ここでは直さない。
