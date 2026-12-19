---
name: lab-handoff
description: NEMU-Lab の作業を中断する・別の AI に渡す・前回の続きから再開するときの手順。「中断して」「続きをやって」「引き継いで」と頼まれたときに使う。
effort: low
---

# 中断する・渡す

1. 作りかけでもコミットして、作業ブランチに push する。
2. `node tools/dev/dev.mjs record` で記録を作るか新しくし、「次の再開地点」を、会話を読まなくても続けられるように書く（次に打つコマンド・開くファイル・分かっていないこと）。
3. Issue があれば `node tools/dev/dev.mjs pause <番号> --next "次にすること" --reason "理由"`。なければ `record --save --next "次にすること"`。
4. 返事に書くのは、Issue の番号・ブランチ・次にすること・分かっていないことだけ。会話の中にだけ引き継ぎを残さない。

# 再開する

1. `node tools/dev/dev.mjs status` の「中断」を見る。1 件ならそれ、2 件以上か分からなければ候補を出して聞く。
2. `node tools/dev/dev.mjs resume <番号> --ai <claude か codex>`。出てきた作業場所へ移り、記録の「次の再開地点」から続ける。
3. 「作業中」のものは奪わない。止まっていると確かめたときだけ `--take --reason` で引き取る（決まりは `docs/development/CLAIMS.md`）。
4. 前の AI の「通った」は、今の中身で `dev.mjs test` を動かすまで信じない。
