# 045: この PC の声は、speech.cpp の常駐ワーカー（Irodori-TTS v5 Small PDD4）で作り、Irodori の Python に戻せるようにする

- 日付：2026-12-18
- 決めた人：タコ山田（第一候補の speech.cpp・PDD4・Q8_0・w384-48k と、切り戻し・この PC だけで作ることを指定）。つなぎ方は AI が選んだ
- Issue：NEMU-Lab #12。方針：[VOICE](../architecture-v2/VOICE.md)。しくみと入れ方：[docs/voice.md](../voice.md)。前の決定：[034](034-elevenlabs-voice.md)・[039](039-lip-sync.md)

## 決めたこと

- 録音にない文は、[speech.cpp](https://github.com/nyosegawa/speech.cpp) v0.19.0 の `speech worker` に、Irodori-TTS v5 Small PDD4（Q8_0、デコーダーは w384-48k）を読み込ませて作る。CPU だけで動かす
- 声のワーカー（`irodori_voice.py`）はそのまま使い、声を作るところだけを替える。文の区切り・待ち行列・再生・停止・リップシンク・録音したセリフ・ElevenLabs は前のまま
- `speech worker` は読み込んだまま待たせ、文ごとに JSON Lines で頼む。本文は JSON で渡し、コマンドラインには書かない。15 分使わなければ終わらせる
- 止めるとき・新しい返事が来たときは、作りかけの文に `cancel` を送る。モデルは読み込んだまま残す
- ネムの声は、リポジトリの参照の録音（`sample.wav`）から声ファイルを 1 回だけ作り、アプリのキャッシュに置く
- 設定の「この PC で声を作るところ」で、おまかせ・speech.cpp・Irodori を選ぶ。おまかせは、speech.cpp があればそれ、なければ Irodori
- 設定の「この PC だけで声を作る」がオンのあいだは、ワーカーに ElevenLabs のキーを渡さない。speech.cpp が失敗した文は、声を出さずに文字だけ出す（ほかのサービスにも Irodori にも回さない）

## 理由

- Core i5-1335U（GPU なし）で、Irodori の Python（v5 Small MF）は読み込みに 14〜48 秒、0.84 秒の文に 7〜11 秒かかる。speech.cpp は読み込み約 1 秒、同じ文を 0.9〜1.4 秒で作る（[docs/voice.md](../voice.md) の「速さ」）
- メモリは約 1.8 GB（Irodori の Python は約 5 GB）。モデルは 1 ファイル 1.76 GB（Irodori は約 4.8 GB）
- `speech worker` は、読み込んだまま待つ・途中で止める・1 行ずつの決まった形、がそろっている。HTTP のサーバー（`speech serve`）は、ポートを開けるので選ばなかった
- 声のワーカーを残したのは、再生・停止・リップシンクをそのまま使え、設定で前の方式にすぐ戻せるため

## 検討したほかの案

- speech.cpp の C API を Rust から直接呼ぶ：Python が要らなくなるが、再生とリップシンクも Rust に移すことになる。VOICE.md の段階 6 に残した
- 既定のスレッド数（性能コアだけ）：この PC では 2 スレッドになり、短い文に 3.4 秒かかった。論理コアの 3 分の 2（上限 8）がいちばん速く、全部（12）は大きく遅くなった
- 参照の録音をそのまま渡す：起動のたびに録音を読み直し、45〜75 秒かかった。声ファイルにすると 1 秒未満
- 起動のときの暖機（speech.cpp の既定）：CPU では 36 秒かかり、省いても最初の文の速さは変わらなかった。CPU のときだけ省く

## 影響（変わること・注意すること）

- speech.cpp とモデルは、アプリにもリポジトリにも入れない。入れ方と、確かめた版・大きさ・SHA-256 は docs/voice.md
- 声のワーカーを動かす Python は、まだ要る（Irodori の環境のもの、または speech.cpp のフォルダの `python\python.exe`）
- 音声 1 秒を作るのに 0.9〜1.6 秒かかる（この PC）。長い文は、作り終わるまで声が出ない。作りながら鳴らす形は、まだない
- 声の再現度と音質は、本人の試聴で決める
