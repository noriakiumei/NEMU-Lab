# 声を声のまま Antigravity に渡せるかを試し、文字だけと比べる

NEMU-Lab #308。公開の録音 22 本（`clips/`）を、agy に「文字だけ」と「声のまま」で渡して比べる。**本人や友達の声は使わない。** NEMU. は動かさない・変えない。

**実際の AI を約 85 回呼ぶ**（Antigravity の使用量を使う）。本人が明示したときだけ動かす。Node.js 22 と、ログイン済みの agy 1.5.27 以上が要る。

```powershell
node tools/voice-bench/run.mjs out          # 全部（10〜20 分）
node tools/voice-bench/run.mjs out probe    # 渡せるかだけ（約 9 回）
node tools/voice-bench/table.mjs out/result.json
```

- `probe`：`agy acp` と stream-json のそれぞれで声を渡せるか。性格の文（`AGENTS.md`）・HTTP の記憶の道具・途中で止めることが `agy acp` でも使えるか
- `judge`：話されたことばと調子（ふつう・喜び・怒り・悲しみ・笑い声・歌・せき）を答えさせる
- `reply`：1 文だけ返事をさせ、最初の文字までの秒数を測る。いまの NEMU. の渡し方（stream-json の文字）も測る
- 続けて 3 回失敗したら（使用量の上限など）、そこでやめて、できた分を残す
- 日本語の「文字だけ」に渡すのは、NEMU. と同じ文字起こしのモデル（ReazonSpeech k2 v2）が書いたことば。英語の録音は、正しい文を渡す
- モデルは `BENCH_MODEL`（はじめは gemini-4-hydrogen）、考える深さは `BENCH_EFFORT`（はじめは high。NEMU. の既定と同じ）

## 録音の出どころ

1 本ずつの作者・元の名前・ライセンスは `clips/clips.json` の `credit`。FLEURS（CC BY 4.0）、CREMA-D（ODbL）、JVNV（CC BY-SA 4.0）、VocalSound（CC BY-SA 4.0）、VocalSet（CC BY 4.0）。どれも 16 kHz のモノラルに変え、長いものははじめの 7〜9 秒だけにした。

## 頭脳・モデル・考える深さで、返事の速さを比べる（#312）

`speed.mjs` は、決まった 14 の話しかけを、Antigravity（high・medium・low）と Claude Code（opus の high・low、sonnet と haiku の low）に渡し、最初の文字までと、はじめの文がそろうまで（声を作りはじめられるところ）の秒数を測る。NEMU. と同じ性格の文・声の頼み文・起動の形を使い、記憶の道具は「好きな果物はびわ」だけを知っているにせもの。使う人の会話・記憶・声は送らない。

**実際の AI を約 130 回呼ぶ**。本人が明示したときだけ動かす。

```powershell
node tools/voice-bench/speed.mjs out                 # 全部（15〜20 分）
node tools/voice-bench/speed.mjs out info,agy        # 一部だけ（info・agy・claude・tone・switch）
```
