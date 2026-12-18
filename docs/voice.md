# NEMU. の声

NEMU.（ネム）のチャットの返事を、[Irodori-TTS](https://github.com/Aratako/Irodori-TTS) で読み上げます（#343）。声は Irodori で作った候補の「音声14」です。文も音声も、この PC の外に出しません。吹き出しのひとこと（PC を操作しているときのつぶやきなど）は読みません（#610 で、声を出すのはチャットの返事だけにした）。

録音にない文をこの PC で作るところは 2 つあり、設定の「声」のタブの「この PC で声を作るところ」で選べます（NEMU-Lab #12、[045](decisions/045-speech-cpp-local-voice.md)）。

- **speech.cpp**：Irodori-TTS v5 Small PDD4 を C++ で動かす。CPU だけの PC でも、短い文なら 1〜3 秒で声が出はじめる。入れ方は下の「speech.cpp を入れる」
- **Irodori**（前の方式）：Irodori-TTS の Python。入れ方は下の「Irodori の環境を入れる」

「おまかせ」は、speech.cpp が入っていれば speech.cpp、なければ Irodori で作ります。どちらもない PC では、声は出ません（吹き出しとチャットは、今までどおり文字で出ます）。

## しくみ

- `app/src/voice.ts`（頼む側と、設定の「声」のタブ）→ `app/src-tauri/src/voice.rs`（ワーカーを 1 つ動かす）→ `app/src-tauri/voice/irodori_voice.py`（声を作って鳴らす）。
- **録音したセリフ**：`app/src-tauri/voice/presets.json` にある文は、同じフォルダの音声をそのまま鳴らす。モデルを読み込まないので、すぐ鳴る。よく出るセリフは、ここに足す。
- **ほかの文（speech.cpp）**：下の「speech.cpp で作る」。
- **ほかの文（Irodori）**：Irodori-TTS v5 Small の MF 版（少ない計算で作れる版）が `hf-cache` にあればそれで、なければ v5 Small で作る。NVIDIA の GPU と CUDA 版の PyTorch があれば GPU、なければ CPU で動く（`NEMU_VOICE_DEVICE` で選べる）。メモリが 6 GB 以上の GPU がある PC では、アプリの起動のときにモデルの用意を始め、15 分使わなければ降ろす。それ以外の PC では、はじめて使うときに読み込み、3 分で降ろす（4 GB の GPU では、読み込んだままだと空きが 190 MiB ほどしか残らない）。GPU のメモリが 6 GB より少なければ、最後の音にするところは CPU で行う。
- チャットは、使う人が送ったときにモデルの用意を始め、返事が文の区切りまで届いたところから順に作る。グループチャットでは、発言を順に読む。ネルカの返事は、ネルカの声（ElevenLabs）があるときだけ読む（#610）。
- チャットの返事は、吹き出しにも出るが、読むのはチャットの側で 1 回だけ（`chatReply`）。吹き出しで省いた続きも読む。
- 吹き出しの声は、15 秒以内に鳴らせなければあきらめる（遅れて鳴ると、場面と合わないため）。
- 設定の「聞く」は、返事を読んでいる・用意しているあいだでも、何も鳴っていなければ録音したセリフを鳴らす（NEMU-Lab #74。前は黙って捨てていて、ボタンが壊れたように見えた）。返事の声が鳴っているあいだは、返事が先。鳴らさなかったときは、理由を `voice.log` に書く。
- 設定の「声」のタブの「セリフの音量」（0〜100%、#347）は、ワーカーが鳴らす前に音声を小さくする（Windows の音量やほかのアプリの音は変えない）。変えると、次に鳴り始めるセリフから効く。値は「声を出す」と同じく localStorage に残す。
- 作った音声は、ワーカーのメモリに 8 MiB まで覚える。チャットの記録を消すと、これも消える。ファイルには残さない。

## speech.cpp で作る（NEMU-Lab #12）

- 声のワーカー（`irodori_voice.py`）が、speech.cpp の `speech worker` を 1 つ動かし、モデルを読み込んだまま待たせる（`SpeechCppProcess`）。文ごとに JSON を 1 行送り、48 kHz の音を受け取る。再生・停止・リップシンク・録音したセリフ・音量は、Irodori のときと同じところを通る
- 読み込むのは、チャットで話しかけたとき（約 1 秒）。15 分使わなければ終わらせて、メモリ（約 1.8 GB）を空ける。待っているあいだの CPU は 0%
- 止めたとき・新しい返事が来たときは、作りかけの文を取り消す（`cancel`）。古い返事の声は鳴らない。モデルは読み込んだまま、次の返事を読む
- ネムの声は、`app/src-tauri/voice/sample.wav`（音声14）から声ファイルを 1 回だけ作り、`%LOCALAPPDATA%\dev.oyasumidopatec.nemu\speech-voice\` に置く。作るのは、アプリの起動のとき（「声を出す」がオンのとき）で、はじめの 1 回だけ 1 分前後かかる（NEMU-Lab #74。前は最初の返事の中で作っていて、その返事の声が 1〜2 分鳴らなかった）。作っているあいだに話しかけると、声の段階に「声の準備中（はじめの 1 回だけ）」と出て、できてから読む
- 話し方は Irodori と同じで、文の頭のタグ（`[gentle]` など）と話し方の説明（`STYLES`）で出す
- CPU だけで動かす。スレッドは論理コアの 3 分の 2（上限 8）。変えるときは環境変数 `NEMU_SPEECH_THREADS`。GPU（Vulkan）で試すときは `NEMU_SPEECH_DEVICE=auto`（未検証）
- モデルが壊れている・答えが 60 秒来ない・途中で落ちたときは、その文を飛ばして文字だけ出す。次の文でもう一度起動する。ほかのサービスには送らない
- speech.cpp はモデルをファイルの場所で受け取るので、何も取りに行かない。更新の確認もしない（`SPEECH_NO_UPDATE_CHECK=1`）
- 「この PC だけで声を作る」をオンにすると、ElevenLabs のキーをワーカーに渡さない（保存したキーは消えない）。オフ（はじめの状態）なら、ElevenLabs の設定があればこれまでどおり ElevenLabs が先

アプリなしで試す（架空の返事を声のワーカーに渡す。音量 0 なら鳴らさずに、段階と口の形だけ見られる）：

```powershell
python tools/voice/try_worker.py <speech.cpp のフォルダ> --volume 0.6
```

速さを測る（結果と WAV を、リポジトリの外のフォルダに書く）：

```powershell
python tools/voice/bench_speech_cpp.py <speech.cpp のフォルダ> <結果を置くフォルダ>
```

## 声が聞こえないとき（NEMU-Lab #74）

`%LOCALAPPDATA%\dev.oyasumidopatec.nemu\voice.log` に、セリフごとに、どこまで進んだかが 1 行ずつ出る。ワーカーが起動し直すと、前のログは `voice.previous.log` に 1 つだけ残る。書くのは、種類・数・長さ・秒数・音の大きさだけ。セリフの文・音声・キー・声の ID は書かない。1 回の起動で 4000 行を超えたら、うまくいかなかったことだけを書く。

```text
voice 14:06:48.912 request type=chatFinish chat=yes turn=6 chars=27 pieces=7
voice 14:06:49.620 made id=6.2 source=live seconds=1.09 length=0.84 peak=0.6378 rms=0.1806
voice 14:06:50.010 play id=6.2 source=live length=0.84 volume=1.0 peak=0.6378 rate=48000 app=1.0 device=0.26 muted=no waited=1.5
voice 14:06:50.902 played id=6.2 seconds=0.89 heard=0.84 end=whole
```

| 行 | 意味 |
| --- | --- |
| `worker state=ready` | ワーカーが起動した。`engine` は作るところ、`mouth=numpy` は口の形に母音も出せる |
| `request type=…` | アプリから届いた頼み（`bubble` は「聞く」、`chatStart`〜`chatFinish` は返事、`chatStop`・`stop` は止める）。`chat=yes` は返事の途中。返事の途中のかけら（`chatDelta`）は数だけを `pieces` に出す |
| `voice_file state=making`・`made` | speech.cpp の声ファイルを作っている・できた（はじめの 1 回だけ） |
| `engine state=loading`・`ready`・`unloaded` | モデルの読み込み・降ろした |
| `queued` | セリフを 1 つ受け取った。`id` は「順番.通し番号」。`source=recorded` は録音、`make` はこれから作る |
| `made` | 声ができた。`seconds` は作るのにかかった秒、`length` は音声の秒、`peak`・`rms` は音の大きさ（0〜1） |
| `play` | Windows に渡した。`volume` は「セリフの音量」、`peak` は音量を掛けたあとの大きさ、`app` は Windows のミキサーでのこのアプリの音量、`device`・`muted` は既定の出力の音量とミュート（読むだけで、変えない）、`waited` は受け取ってからの秒 |
| `played` | 鳴らし終えた。`end=whole` は最後まで、`end=stopped` は途中で止めた。`heard` は Windows が鳴らしたと答えた秒 |
| `dropped … reason=…` | 鳴らさなかった。`answer_in_progress`（返事の途中に来た、録音にないセリフ）、`too_late`（15 秒に間に合わなかった）、`chatStart`・`chatStop`・`stop`・`bubble`（新しい頼みで古いものをやめた）、`no_voice_for_nelka` など |
| `failed` | 作れなかった。`error` はエラーの種類（`TimeoutError` は 60 秒答えがなかった） |
| `play_error` | Windows が音を受け取らなかった。`Windows wave output error 2 (waveOutOpen)` のように、Windows の番号と呼び出しが出る（2：出力がない、4：ほかが使っている、32：形式が合わない） |
| `silent` | 音がほとんどない（作った音が無音か、「セリフの音量」が 0） |
| `quiet_device` | Windows の既定の出力が、音量 0 かミュート。声は作れていて、Windows が鳴らしていない |

見方：

- `request` がない：アプリからワーカーに届いていない（「声を出す」がオフ、ワーカーが起動していない）
- `play`・`played end=whole` まであり、`quiet_device` も `silent` もないのに聞こえない：Windows の出力先（別のスピーカーやヘッドホンに出ている）か、機器の側
- `made` の `seconds` がとても長い・`failed … TimeoutError`：PC がほかの処理で忙しい

## 声で話しかけたとき（#595）

声のキー（#569）で話しかけると、返事を待つあいだの無音を短くするため、次のことをする。

- 返事を待つあいだの相づち（「んー……ちょっと考えてる。」）は鳴らさない。話しかけるたびに鳴るのをやめた（2026-12-12、タコ山田さん「話しかけるたびに、「ちょっと考える」っていうのを直す」）
- 頭脳への頼みに「話し言葉で短く。最初の一文はとくに短く」と添える（`VOICE_HINT`）。チャットの画面と記録は、話した文のまま
- NEMU. が話している途中で声のキーを押すと、読み上げを止めて聞く
- 設定の「デバッグ」の「声の段階を出す」をオンにすると、NEMU. の足もとに「聞いている → 文字にしている → 返事を考え中 → 声を作っている → 読み上げ中」と、それぞれにかかった秒数が出る。「声を作っている」には ElevenLabs か Irodori かが付き、ElevenLabs に失敗して Irodori で読むときは「ElevenLabs 失敗：キー・声の ID・モデルの設定（401 missing_permissions）」のように理由が出る（キーは出さない。`voice.rs` の `stage`。声のワーカーは標準出力に `{"stage": …}` を書く）

## ElevenLabs ですぐ話す（#591）

設定の「声」のタブの「ElevenLabs ですぐ話す」に、ElevenLabs の API キーと声の ID（Voice ID）を入れると、録音にない文を ElevenLabs の Eleven v4 Turbo（`eleven_v4_turbo`）で読む（#610 で Flash v2.5 から変えた）。失敗したときは、その文から Irodori で読む。くわしくは [034](decisions/034-elevenlabs-voice.md)。

- API キーは、ElevenLabs のサイトの「Developers」→「API Keys」で作る。声の ID は「Voices」で声を選ぶと出る。声の ID を入れなければ、NEMU. の声（`dDJKwqbMTcVaveToxEwj`。Irodori の声の3分の見本から作ったクローン）を使う。前の既定の声の ID（`wW8KIEcuJe4vydoWAPay` と `MhrDlQMNapfxJL7Fwopy`）が保存されていても、今の既定の声に読み替える。NEMU. の ElevenLabs の声は、高さを変えずに 1.4 倍の速さにして鳴らす（`faster`。WSOLA という、声の短い切れはしを形の合うところでつなぐ方式。v4 には速さの設定がなく、`[早口で]` のタグでは 4% しか速くならなかった。タコ山田さんが選び、のちに「発声速度はもとの1.4倍」）。安定性は 0.7 にして息や揺れを減らす。前はアプリで高さを上げ、こもらせ、息を消していたが、高さを変える処理で機械っぽい響きになり、息を消す処理が小さい声まで消して途切れたので外した（2026-12-12）。この声はチームの ElevenLabs のアカウントにあるので、ほかのアカウントのキーでは使えない（そのときは自分の声の ID を入れる）
- ElevenLabs で読めなかったときは、設定の「ElevenLabs ですぐ話す」の欄に、理由（キー・声の ID が違う、つながらない、混んでいる、使える量の超過）と、この PC の声で話していることを出す。キー・声の ID が違うときだけ、NEMU. が吹き出しで 1 回だけ知らせる（保存し直すまでくり返さない）。読めるようになったら消える（声のワーカーは標準出力に `{"cloud": {"failed": …, "reason": …}}` を書く。キーは入れない）
- キーと声の ID は Windows の資格情報（資格情報マネージャーの「NEMU./ElevenLabs」）に置く。リポジトリ・ログ・ビルドには入れない
- ネルカの返事は「ネルカの声の ID」の声で読む（入れなければ `eymz1ANTJnON6eFsgi2l`）。落ち着いた話し方は、文の頭に付ける音声タグ `[calm]` で出す。v4 には速さの設定がないので、NEMU. の話し方も音声タグで出す。NEMU. のセリフは、読点・句点などで区切った節ごとに `[sleepy]` を付け、文の頭だけ `[眠たそうな声]` も付ける。2節目からは、3割ほどの節に `[眠そうな様子で]` も付ける。NEMU. に使うタグはこの3つだけ（`nemu_tagged`）。ネルカには Irodori の声がないので、ElevenLabs が使えないときは読まない
- 声のワーカーは、Irodori の環境か speech.cpp の環境がある PC でしか動かない（どちらもない PC では ElevenLabs も使えない）
- 設定の「この PC だけで声を作る」がオンのあいだは、キーが保存してあっても ElevenLabs を使わない（NEMU-Lab #12）
- `NEMU_VOICE_TIMING=1` を付けて起動すると、`voice.log` に `"source": "cloud"` の秒数が出る

## リップシンク

声が鳴っているあいだ、デスクトップにいるキャラ（ネム・ネルカ）の口を、声に合わせて動かす。ElevenLabs・Irodori・録音したセリフのどれでも動く。決めた理由は [039](decisions/039-lip-sync.md)。

- 口の形は声のワーカーが作る（`app/src-tauri/voice/lip_sync.py`）。鳴らす音そのものから、音の大きさ（口の開き）と、フォルマント（口の中の響き）で「あいうえお」のどれに近いかを 1/50 秒ごとに出す。セリフの文字のかなから母音の並びを出し、その並びが崩れないように音に当てはめる（強制アライメント。漢字は 1 文字 2 拍の「分からない拍」にして、音で決める）。ん・っ・句読点の間は口を閉じる。口は音より 0.04 秒早く動かす（同じ時刻だと遅れて見える）
- 文ごとの口の形は、その文の声を作ったときに作って覚えておく（前の文を鳴らしているあいだに作るので、話し始めは遅れない）。鳴らし始めに `{"lip": {…}}`、鳴っているあいだは 0.2 秒ごとに鳴っている場所 `{"lipAt": 秒}`、止まったら `{"lip": null}` を標準出力に書く。`voice.rs` が NEMU. のウィンドウに `voice-lip` で送る
- NEMU. のウィンドウ（`app/src/lip-sync.ts`）は、鳴っている場所のフレームから口の絵を 1 つ選ぶ：閉じる・あいうえおの小さく開く・大きく開くの 11 通り。しきい値のまわりで絵が行ったり来たりしないように遊びを持たせ、1 つの絵は 0.05 秒は出しておく。ネルカの声はネルカが、ネムの声はネム（とほかのキャラ）がデスクトップにいるときだけ動かす
- 口の絵は、モデルの表情 `lipA1`（あ・小さく）〜`lipO2`（お・大きく）と `lipN`（閉じる）。モデルの口の絵の並び（8 × 2 マス）の下に 2 段足してある。絵は参考イラストの口を Google Flow（Nano Banana 3）で大きく描き出したものを `tools/lip-mouths/from_art.py` で切り抜いて作り、`build_vrm.py` でモデルに入れる。VRM の決まった aa・ih・ou・ee・oh も、大きく開いた口に替えた（ほかの VRM のアプリでも口が動く）
- しゃべっているあいだは、表情の口の代わりにリップシンクの口を出す（目は表情のまま）。表情の口の絵は、読み込むときに別の表情（`happy.mouth` など）に分けてある（`vrm.ts` の `splitMouths`）
- 口の絵がそろっていない VRM（ドラッグ＆ドロップで入れたものなど）は、VRM の決まった aa〜oh で動かす
- ブラウザ（`npm run dev`）では、開発者ツールで `nemuLip({ lip: { speaker: "nemu", fps: 50, frames: [[90, 100, 0, 0, 0, 0]] } })` と打つと、口だけ動かせる（数字は [開き, あ, い, う, え, お]）

## speech.cpp を入れる

環境変数 `NEMU_SPEECH_HOME` のフォルダか、`%APPDATA%\dev.oyasumidopatec.nemu\speech` に、次のものを置く。アプリにもリポジトリにも入っていない（自分で取る）。

| 場所 | 中身 |
| --- | --- |
| `bin\` | speech.cpp の Windows 版の zip の中身（`speech.exe` と DLL） |
| `models\Irodori-TTS-1.3B-PDD-4step-v5-Q8_0.gguf` | モデル |
| `python\python.exe`（Irodori の環境があれば要らない） | 声のワーカーを動かす Python 3.12 以上。numpy があれば、口の形に母音も出る |

確かめた版（2026-12-18）。取ったら SHA-256 を比べる。インストーラー（`install.ps1`）は使わない（PATH を変え、更新も取りに行くため）。

| もの | 取るところ | 大きさ | SHA-256 | ライセンス |
| --- | --- | ---: | --- | --- |
| `speech-0.19.0-windows-x64-vulkan.zip` | [speech.cpp v0.19.0 のリリース](https://github.com/nyosegawa/speech.cpp/releases/tag/v0.19.0) | 21,048,629 | `b9f5b6f25525c8cf1573e786a306d90568cae4e5e4518726a5474e55705f358b` | MIT |
| `Irodori-TTS-1.3B-PDD-4step-v5-Q8_0.gguf` | [sakasegawa/Irodori-TTS-v5-Small-PDD-4step-GGUF](https://huggingface.co/sakasegawa/Irodori-TTS-v5-Small-PDD-4step-GGUF)（リビジョン `555e378`。元は [dena-ai/Irodori-TTS-v5-Small-PDD-4step](https://huggingface.co/dena-ai/Irodori-TTS-v5-Small-PDD-4step)） | 1,759,757,216 | `33b87bec3b9bcc7d777b7ecdaebd2b987584883098e119949f9aaf40cb3ad25d` | MIT（コーデックの元は Apache-2.0） |

- zip は 1 種類だけで、GPU がなくても CPU で動く。2026-12-18 に展開したものを Microsoft Defender で調べ、脅威は見つからなかった（無害の証明ではない）
- モデルのカードは、法律や他人の権利に反する使い方（本人の同意のない実在の人の声のまねなど）をしないよう求めている。ネムの声（音声14）は Irodori で作った声
- ディスクは約 1.85 GB、動いているあいだのメモリは約 1.8 GB

## Irodori の環境を入れる

環境変数 `NEMU_IRODORI_HOME` のフォルダか、`%APPDATA%\dev.oyasumidopatec.nemu\irodori` に、次のものを置く。

| 場所 | 中身 |
| --- | --- |
| `env\Scripts\python.exe`（`venv` でもよい） | Python 3.12 の仮想環境（PyTorch と Irodori-TTS の依存） |
| `src\irodori_tts\` | Irodori-TTS のソース |
| `hf-cache\` | Hugging Face のキャッシュ（Irodori-TTS v5 Small MF か v5 Small・Semantic DACVAE・SilentCipher） |

モデルだけで約 4.8 GB のディスクを使い、動いているあいだは約 5 GB のメモリを使う。

## 速さ（speech.cpp、CPU だけの PC）

2026-12-18、Core i5-1335U（論理 12 コア）・メモリ 16 GB・Windows 11。speech.cpp v0.19.0、PDD4・Q8_0・w384-48k、CPU の 8 スレッド。`tools/voice/bench_speech_cpp.py` と `tools/voice/try_worker.py` で測った（ほかのアプリも動いている、ふだんの状態。日によって 1.5 倍ほど変わる）。

| 測ったもの | 値 |
| --- | ---: |
| 声ファイルを作る（はじめの 1 回だけ） | 14〜15 秒（アプリの中では 53〜82 秒。下の注） |
| モデルの読み込み（ファイルが OS のキャッシュにあるとき） | 1.0 秒 |
| ワーカーの起動から声が鳴りはじめるまで（「おかえり。」、読み込みから） | 2.5 秒 |
| 0.84 秒の文（「おかえり。」）を作る | 0.9〜1.4 秒 |
| 1.84 秒の文（「今日は何をしてたの？」）を作る。5 回の中央値・最大 | 2.6 秒・2.6 秒（速いときは 1.7 秒） |
| 4.7 秒の文を作る | 5.7 秒 |
| 9.4 秒の文を作る | 8.3〜10.8 秒 |
| RTF（作る時間 ÷ 音声の長さ） | 0.86〜1.6 |
| 作っているあいだの CPU（PC 全体を 100% として） | 64% |
| 待っているあいだの CPU | 0.0% |
| メモリ（読み込んだあと・20 文続けたあと） | 1.73 GB・1.81 GB（増え続けない） |
| 20 文を続けて作る | 失敗 0 |
| 作りかけを止めてから、speech.cpp が止まるまで | 0.5〜1.2 秒（古い声は、止めた時点で鳴らなくなる） |
| 鳴っているときに止めてから、音が止まるまで | 0.01 秒 |

同じ日・同じ PC・同じ文（「おかえり。」）の Irodori（v5 Small MF、CPU）：読み込み 14〜48 秒、作るのに 7〜11 秒。

- スレッドの数：2（speech.cpp の既定）は 3.4 秒、4 は 3.3 秒、6 は 2.8 秒、8 は 2.6 秒、12 は 3.3〜13 秒（1.84 秒の文）
- 起動のときの暖機（speech.cpp の既定）を付けると、読み込みが 36 秒になる。CPU では省いた
- 参照の録音をそのまま渡すと、起動のたびに 45〜75 秒かかる。声ファイルにした
- 声ファイルは、アプリの中で作ると 53 秒・78 秒・79 秒・82 秒かかった（2026-12-18、同じ PC。アプリとほかの作業が動いていた。82 秒の回は Rust のビルドと重なった）。上の 14〜15 秒は、測る道具だけを動かしたときの値
- ほかの重い処理と重なると、大きく遅くなる。Rust のビルドと重なった回は、0.84 秒の文に 178 秒かかり、次の文は 60 秒で打ち切られて飛ばされた（NEMU-Lab #74 の調査。`voice.log` には `failed … error=TimeoutError` と出る）
- まだ測っていない：箱庭と同時に動かしたときの音切れと描画（VOICE.md の V05）、モデルのファイルが OS のキャッシュにないときの読み込み、ほかの PC

## 速さ（Irodori、CPU だけの PC）

2026-12-10、Core i5-1335U・メモリ 16 GB の PC で、文字を出してから音が鳴りはじめるまでを測った。

| 場合 | 秒 |
| --- | ---: |
| 録音したセリフ | 0.4〜0.5 |
| 一度読んだ文 | 0.4 |
| はじめての短い文（モデルを読み込み済み） | 47 |
| はじめての短い文（モデルの読み込みから） | 134 |
| はじめての 3 文のチャット（届いた文から順に） | 34（文の間に約 24 秒の無音が 2 回） |

別の PC（Ryzen 5 4600H・GTX 1650 Ti 4 GB）で、音声 2.36 秒の文を作る時間（2026-12-11。同じ文を続けて作ったとき）：

| モデル | 動かすところ | 読み込み（秒） | 1 回目（秒） | 2 回目から（秒） |
| --- | --- | ---: | ---: | ---: |
| v5 Small MF（4 ステップ） | GPU、最後だけ CPU | 35 | 4.7 | 3.0〜3.1 |
| v5 Small MF（4 ステップ） | CPU だけ | 33 | 11.7 | 4.7〜4.9 |
| v5 Small（20 ステップ） | GPU、最後だけ CPU | 57 | 10.9 | 4.8〜5.1 |
| v5 Small（4 ステップ） | CPU だけ | — | 15.3 | 12.0〜12.2 |

いちばん速い MF 版を入れるのがおすすめ。GPU のメモリは最大で約 2.4 GB を使う。

セリフの録音を足すときは、Irodori の環境のある PC で `tools/voice/record.py` を動かす（`tools/voice/lines.json` の文を録音し、`presets.json` に足す）。

`voice.log` の「ckpt path or config path does not exist! Downloading …」は、いつも出る（ダウンロードはせず、`hf-cache` のものを使う）。

うまくいかないときは、`%LOCALAPPDATA%\dev.oyasumidopatec.nemu\voice.log` を見る。`NEMU_VOICE_TIMING=1` を付けて起動すると、段階ごとの秒数が出る。
