# 019: NEMU. の記憶を OpenClaw と同じ形（長期記憶・日記・Dreaming）にする

- 日付：2026-12-09
- 決めた人：こうのすけ（2026-12-09 1:09 JST「OpenClawでやろう」。Muse・OrcBot・OpenClaw・Hermes Agent・Letta の作り方を比べたうえで）。細かいところは AI が選んだ
- Issue：#284

## 決めたこと

- 記憶を、ドキュメント\NEMU の Markdown にする。長期記憶は `MEMORY.md`、日記（短期記憶）は `memory/YYYY-MM-DD.md`、Dreaming の記録は `DREAMS.md`（OpenClaw の [Memory](https://app.unpkg.com/openclaw@2026.6.6/files/docs/concepts/memory.md) と同じ名前と役わり）
- 長期記憶は会話のはじめに毎回渡す。今日と昨日の日記は、会話の最初のひとことの前に入れる。古い日記は道具 `memory_search` で探す
- 会話が終わったら最近のやりとり 15 個を `memory/YYYY-MM-DD-HHMM.md` に残す（OpenClaw の session-memory）。会話が長くなったら、CLI が詰める前に、黙って一回「残すことを日記に書いて」と頼む（OpenClaw の memory flush）
- Dreaming：毎日 3 時に、浅い眠り → REM → 深い眠りの順で、何度も思い出された日記の行だけを `MEMORY.md` に移す。点数の式（重み 0.24・0.30・0.15・0.15・0.10・0.06）と閾値（点数 0.8・3 回・3 つの言葉か日・30 日以内・1 回に 10 件まで）は OpenClaw の memory-core 2026.6.6 と同じ。何をしたかと夢日記を `DREAMS.md` に書く（[Dreaming](https://app.unpkg.com/openclaw@2026.6.6/files/docs/concepts/dreaming.md)）
- 前の `memory.json` は、user を `MEMORY.md` に、recent を覚えた日の日記に引っ越し、`memory-old.json` に名前を変えて残す

## 理由

- 前の形（`memory.json` の user・recent）は、NEMU.の頭脳が `remember` を呼んだときしか残らず、会話のはじめにも渡していなかった。短期から長期へ移す仕組みもなかった
- OpenClaw は、長期と短期の分け方・いつ何を読むか・いつ移すかを、ドキュメントとコードで全部公開している。Muse は中身を公開していない。Hermes Agent は自動で移す仕組みがない。Letta は git が要る
- Markdown なら、使う人が開いて読める・直せる

## OpenClaw と変えたところ

- 検索は キーワードだけ（BM25）にした。OpenClaw は埋め込み（embedding）のプロバイダーがあればベクトル検索も混ぜるが、NEMU. は使う人のサブスクの CLI だけで動き、埋め込みの API キーを持たない（OpenClaw もプロバイダーがなければキーワードだけになる）
- 日本語は 2 文字ずつ（bigram）で引く。OpenClaw の FTS5 の trigram では「好き」のような 2 文字の言葉で引けないため
- 日記の箇条書きは 1 行ずつを 1 つのまとまりにした（OpenClaw は 4 行までまとめる）。NEMU. の日記は 1 行が 1 つの出来事で、まとめると関係ない行まで一緒に長期記憶に移るため
- Dreaming は、はじめからオンにした（OpenClaw ははじめオフ）。こうのすけが「寝ているあいだにまとめる」案を選んだため。設定画面でオフにできる
- 日記に残す頼みは、文脈の長さの 75% を越えたら出す（OpenClaw は「文脈の長さ − 2 万 − 4 千トークン」）。Claude Code・Codex は自分で早めに詰めるので、それより前に頼む
- 書く道具は `memory_write`（1 行足す）と `memory_edit`（直す・消す）にした。OpenClaw の頭脳はふつうのファイルの道具で書くが、NEMU. ではファイルの道具を使う前に使う人に聞くことがあり（フルアクセスモードがオフのとき）、記憶を書くたびに聞かないようにするため
- 夢日記は、チャットの会話に混ぜないよう、CLI を道具なしで 1 回だけ起動して書いてもらう。CLI が使えなければ書かない（昇格はする）

## 検討したほかの案

- Muse 風（Memory.md・Soul.md・Identity.md）：中身の作り方が公開されていない
- Hermes Agent 風（`MEMORY.md`・`USER.md` に字数の上限、自動では移さない）：AI が書き忘れると残らない
- Letta 風（記憶を git で管理し、裏のエージェントが整理）：使う人の PC に git が要る

## 影響（変わること・注意すること）

- 道具の名前が変わった（`remember`・`recall` → `memory_write`・`memory_search` など）。`chat/agent.rs` の `--allowedTools` も合わせた
- 夜 3 時を過ぎて最初に起動しているとき、Dreaming のために CLI が 1 回起動する（夢日記。1 回 2 分まで）
- 埋め込みがないので、言いかえ（「おやつ」と「プリン」）では見つからない。見つけたいときは、NEMU.の頭脳が言葉を変えて何回か探す

変更：2026-12-28 「内緒」「言わないで」などと言われた話（パスワードもふくむ。見分けは `talk::secret`）は、会話の終わりの日記に入れない。使う人のことばも、それへの返事も、グループでほかの子が受けた返事も外す。「今の内緒ね」だけなら、すぐ前のやりとりまでさかのぼる。その話に答えているあいだは、記憶に書く道具と `tell_sibling` も使わせない。前に残った日記には触らない（NEMU-Lab #314）
