# 032: 写真は Antigravity（agy）の画像生成でも作れるようにする

- 日付：2026-12-10
- 決めた人：こうのすけ（「AGY からも画像生成できるようにしよう」「最初 Codex の方がいいかな」）
- 前の決定：[030: 写真は Codex CLI の画像生成で作る](030-photos-by-codex.md)、[031: 頭脳に Antigravity を足す](031-antigravity-brain.md)

## 決めたこと

- 写真を描く CLI に、Codex のほかに agy（`generate_image` の道具）を足す。先に Codex で描き、描けなければ（Codex がなければ）agy で描く。描けなかった CLI は 6 時間後回しにする（agy は Google 側が 500 を返すと、やり直しで 2 分半かかってから失敗するため）。どちらも入っていなければ、写真の代わりに文だけを流す（030 と同じ）
- agy には `agy --input-format stream-json --output-format stream-json --dangerously-skip-permissions` に頼みを 1 行で渡す。参考画（nemu.jpg・nelka.jpg）は作業フォルダに置き、`generate_image` の `ImagePaths` に渡すよう頼む
- できた写真は、作業フォルダの photo.*（なければ `~/.gemini/antigravity-cli/brain/` のいちばん新しい画像。agy が置く参考画の写しは外す）を写真のフォルダに置く。PNG 以外もあるので、1 日の枚数は PNG・JPEG・WebP を数える
- チャットで添付した写真は、agy の stream-json が文しか受け取らないので、ファイルの場所をことばに書き足し、agy に開いて見てもらう（写真のフォルダは `--add-dir` で足す）

## 理由

- Codex の写真は PC で何枚もできている。agy は描けるか分からないので後ろにし、Codex がない人・Codex で描けなかったときに agy で描く
- 12/10 に PC（agy 1.5.28、個人の Google アカウント）で試すと、`generate_image` は headless からも呼ばれ、参考画も渡せた。ただし Google 側が毎回 HTTP 500 を返し、1 枚もできなかった。Codex が先なら、agy が描けなくても写真は止まらない

## まだ確かめていないこと

- agy で写真が本当にできるか（500 が直るか、個人のアカウントで使えるか）。できた画像がどこに置かれるか
- 確かめ方：`app/src-tauri` で `cargo test --lib photo_real_agy -- --ignored --nocapture`
