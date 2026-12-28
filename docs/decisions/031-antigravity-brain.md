# 031: 頭脳に Antigravity（agy）を足す

- 日付：2026-12-10
- 決めた人：こうのすけ（「Antigravity 対応しよう」）。つなぎ方は AI が選んだ
- 前の決定：[012: チャットの中身は CLI に任せる](012-chat-with-cli.md)

## 決めたこと

- Google の Antigravity CLI（`agy`）を、Claude Code・Codex に並ぶ 3 つ目の頭脳にする。チャット・ルーティン・AI に任せる・夢日記などの 1 回だけの頼みの、どれでも選べる
- チャットは `agy --input-format stream-json --output-format stream-json` を起動しっぱなしにし、`{"event":"user","message":{"content":…}}` を 1 行ずつ送る。`step_update`（`step_type` が `agent_response`）の `text_delta` を少しずつ流し、`result` で返事を終える
- agy には性格の文・MCP の設定を渡す引数がないので、頭脳ごとの設定フォルダ（ドキュメント\NEMU\logs\nemu-chat-…）に `AGENTS.md`（性格の文）と `.agents/mcp_config.json`（記憶の道具）を置き、そこで起動する。作業フォルダは `--add-dir` で足し、指示にも書く
- agy には止める行（Claude Code の interrupt）も、道具の許可を聞く行もない。止めるときは CLI ごと終わらせ、次の頼みで起動し直す（記憶は NEMU. 側にあるので消えない）。道具はフルアクセスモードなら `--dangerously-skip-permissions` で全部許し、オフなら agy の既定（許可の要る道具は断られる）
- agy のモデルの名前はエフォートまで入っている（`gemini-4-hydrogen-high`）。メニューではモデル（Gemini 4 Hydrogen）とエフォートに分けて見せ、起動するときに付け直す
- 探す場所：PATH と、公式のインストーラーの置き場所（%LOCALAPPDATA%\agy\bin\agy.exe）

## 理由

- PC（agy 1.5.28、Google アカウントでログイン）で試したところ、起動しっぱなしにすると 2 回目からは約 2 秒で返事が始まり、文脈も続いた。作業フォルダの `AGENTS.md` と `.agents/mcp_config.json` は読まれた
- 性格の文を最初のことばにまぜる方法もあるが、会話が詰められたときに消える。`AGENTS.md` なら毎回の指示に入る

## 変えるとき

- 既定のモデルは `cli.rs` の `ANTIGRAVITY_MODEL`。agy が会話の途中でモデルを替える方法を持ったら、起動し直さずに替える（`Agent::change`）

変更：2026-12-28 声のまま渡す設定をオンにしたときは、stream-json ではなく `agy acp` で話す。[092](092-voice-to-antigravity.md)
