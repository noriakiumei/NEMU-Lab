# 034: 返事の声は ElevenLabs で読み、Irodori を予備にする

- 日付：2026-12-11
- 決めた人：タコ山田（「ElevenLabs＋Irodori の予備」を選んだ）。つなぎ方は AI が選んだ
- Issue：#591。前の仕組み：#343（Irodori-TTS で読む。[docs/voice.md](../voice.md)）

## 決めたこと

- ElevenLabs の API キーと声の ID が設定にあれば、吹き出しのセリフとチャットの返事を ElevenLabs の Flash v2.5（`eleven_flash_v2_5`）で、文ごとに読む（2026-12-11 追記：#610 で Eleven v4 Turbo（`eleven_v4_turbo`）に変えた。同じくリアルタイム向けで、音声タグで話し方を変えられるため。v4 には速さの設定がないので、話し方はタグで出す）。録音したセリフ（`presets.json`）は今までどおり録音を鳴らす
- 読むのは #343 の声のワーカー（`irodori_voice.py`）のまま。文の区切り・待ち行列・止め方は Irodori と同じものを使い、声を作るところだけを ElevenLabs にする。音は 24 kHz の PCM で受け取り、WAV にして鳴らす
- ElevenLabs が失敗したら、その文から Irodori で読む。キーか声が違う（401・403・404・422）ときはキーを入れ直すまで、使える量を超えたときは 30 分、混んでいる・ネットにつながらないときは 30〜60 秒、Irodori で読む
- ElevenLabs を使えるあいだは、Irodori のモデルを前もって読み込まない（約 5 GB のメモリを使わない）。失敗したときにはじめて読み込む
- キーと声の ID は、Windows の資格情報（`NEMU./ElevenLabs`）に置く。設定の画面にはキーを戻さず、ログにも書かない。ワーカーには標準入力で渡す

## 理由

- Irodori は、モデルを読み込んだあとでも、はじめての文が鳴るまで数秒〜数十秒かかる（docs/voice.md の「速さ」）。ElevenLabs の Flash v2.5 は、モデルの処理が約 0.1 秒で、日本語に対応している（https://elevenlabs.io/docs/ja/overview/models ）
- Flash は 1 文字 0.5 クレジット。無料のプランは 1 か月 10,000 クレジットなので、約 2 万文字読める（https://elevenlabs.io/pricing/api ）
- ネットがない・使える量を超えた場合にも声を止めないため、Irodori を残す

## 気をつけること

- ElevenLabs の声と Irodori の声（音声14）・録音したセリフは、別の声になる。そろえるには、ElevenLabs に音声14 をまねた声を作る（声のクローンは有料のプラン）
- 読む文は ElevenLabs に送られる
- 声のワーカーは Irodori の環境がある PC でしか動かないので、Irodori のない PC では ElevenLabs も使えない。必要になったら、ワーカーの読み上げの部分を Rust に移す
