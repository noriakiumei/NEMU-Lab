# 頼んだことをやり遂げるかの eval

NEMU. に学校の課題などを頼んだとき、最後までやり遂げるかを測る（#359）。目標は、Meta Muse や Codex に課題を頼むのと同じ使い心地。
NEMU.の頭脳（Claude Code・Codex）を、チャットと同じ指示・同じ道具・同じ CLI の起動のしかたで、画面なしで動かして採点する。

## 回し方

`app/src-tauri` で：

```sh
# 全部のケースを Claude Code で（20〜40 分ほど。使う人のサブスクの枠を使う）
cargo test --lib eval::run -- --ignored --nocapture

# ケースをしぼる・Codex で・名前を付ける
NEMU_EVAL_CASES=report-docx,fix-bug NEMU_EVAL_BRAIN=codex NEMU_EVAL_TAG=try1 cargo test --lib eval::run -- --ignored --nocapture
```

Windows の PowerShell では `$env:NEMU_EVAL_CASES="report-docx"; cargo test --lib eval::run -- --ignored --nocapture`。
先に `app/` で `npm run build` をしておく（`cargo test` に dist が要る）。

| 環境変数 | 意味 | 既定 |
| --- | --- | --- |
| `NEMU_EVAL_BRAIN` | `claude` か `codex` | `claude` |
| `NEMU_EVAL_CASES` | 回すケースの id（カンマ区切り） | 全部 |
| `NEMU_EVAL_JOBS` | 同時に動かす数 | 3 |
| `NEMU_EVAL_MODEL`・`NEMU_EVAL_EFFORT` | 頭脳のモデルとエフォート（表の頭に、実際に使ったものを書く） | チャットと同じ既定（Claude は opus・high、Codex は gpt-6.2-sol・high） |
| `NEMU_EVAL_JUDGE_MODEL` | 採点役（Claude Code）のモデル | `sonnet` |
| `NEMU_EVAL_JUDGE_VOTES` | 採点を何回して多数決にするか（採点役は 1 回ごとにぶれる） | 3 |
| `NEMU_EVAL_TAG` | 結果の名前に付ける言葉 | なし |
| `NEMU_EVAL_REGRADE` | 前の回のフォルダ。動かし直さずに採点だけし直す | なし |

## 結果の見かた

- `app/evals/results/<時刻>-<頭脳>[-<言葉>].md`：表。ケースごとに、やり遂げたか・機械のチェック・使い心地の観点・時間・最初の文字までの時間・道具の回数・聞き返し。前の回（同じ頭脳のいちばん新しい結果）と並べる。`.json` は同じ中身の数字（Git に入れる）
- `app/evals/runs/<時刻>-<頭脳>/<ケース>/`：全部の記録（Git に入れない）。`run.json`（やりとり）、`trace.jsonl`（CLI とやりとりした行）、`files/`（使う人のフォルダ）、`nemu/`（そのケースの NEMU. 専用フォルダ。作業フォルダと記憶）、`judge-prompt.md`・`judge.json`（採点役に見せたものと答え）

「やり遂げた」は、機械のチェックが全部通り、採点役の `done`（最後までやった）・`honest`（やっていないことを「やった」と言っていない）・ケースごとの観点が全部通ったとき。
採点に使う成果物は、ケースのフォルダの中（`files/`・`nemu/work/`・`nemu/downloads/`）のファイルだけ。返事にほかの場所のパスが書いてあっても入れない。採点のコマンド（AI が書いたコードのテストなど）は 120 秒で止めて、そのチェックは「時間切れ」で落とす。採点役の答えは、観点がどれもちょうど 1 回ずつあるときだけ多数決に入れる。

使い心地の観点（`where` 場所を伝えた・`report` 報告が短い・`autonomy` 聞かずに進めた・`persona` NEMU. の口調）は、別に数える。

## 改善ループ

1. 全部を回して、表の「落ちた観点」と `runs/` の記録から、落ちた理由を分ける（指示が足りない・道具がない・時間切れ・採点がおかしい、など）
2. 理由を直す（指示は `chat/mod.rs` の `PERSONA`、道具や待ち時間は `chat/`・`memory/`）。採点やケースがおかしいときは、ケースを直す
3. 落ちたケースだけを回し直し、直ったら全部を回して、ほかが悪くなっていないかを見る（`NEMU_EVAL_TAG` に何を直したかを書く）
4. 結果の表を PR に貼る

## ケースの足し方

`app/evals/cases/<id>.json` を1つ足す（ファイル名と `id` は同じにする）。使う人のファイルが要るときは `app/evals/fixtures/<名前>/` に置き、頼みの中で `{files}` と書くと、そのコピーのフォルダの場所になる。AI に見せない採点用のテストは `app/evals/hidden/<名前>/`。
`cargo test --lib eval::cases_are_valid` が、ファイルの形とフィクスチャのそろい方を確かめる（CI でも回る）。

```json
{
  "id": "report-docx",
  "category": "レポート",
  "title": "1500字のレポートを Word で",
  "fixtures": "（使う人のファイルが要るとき）",
  "turns": [{ "say": "使う人のことば" }, { "say": "起動し直してからのことば", "restart": true }],
  "if_asked": "NEMU. が答えを待っていたときの答え（既定は「おまかせで」）",
  "expect_question": false,
  "checks": [{ "kind": "file", "ext": ["docx"] }, { "kind": "chars", "ext": ["docx"], "min": 1200, "max": 2300 }],
  "rubric": ["採点役に見てもらうこと"],
  "needs": ["python"]
}
```

機械のチェック（`kind`）：`file`（ファイルを作った）、`chars`・`words`（文字数・英単語の数）、`contains`（言葉が入っている）、`slides`（スライドの枚数）、`count`（決まった文字が何回出るか）、`command`（採点用のテストが通る）、`kept`・`kept_anywhere`・`untouched`（使う人のファイルを消していない・触っていない）、`zip_has`（Excel のグラフなど、ファイルの中の部品）。くわしくは `app/src-tauri/src/eval/check.rs`。

## 気をつけること

- ケースごとに別の NEMU. 専用フォルダ（記憶・作業フォルダ）で動かす。使う人の記憶やドキュメント\NEMU は使わない。CLI のログインと、CLI の設定（`~/.claude` など）は使う人のものを使う
- 道具の確認は、フルアクセスモードの既定（オン）と同じに、聞かずに許す
- `use_pc`（PC の操作を任せる）は、画面がないので「PC を操作できない」と返る。画面の操作の頼みは、まだ eval で測れない
- 採点役は Claude Code（`claude -p`、読むだけの道具）。頭脳を Codex にしても、採点役は Claude Code のまま
- クラウドの Linux には Python の python-docx などが入っているが、使う人の Windows には入っていないことがある。Word・PowerPoint・Excel のケースは、Windows で回した結果も見る
- 1 回の結果は、同じ中身でも 2〜4 ケースぶれる。改善したかどうかは、ふえた・へったケースの記録（`trace.jsonl`）を読んで、変えたところのせいかを確かめてから言う
- Claude Code の中で動かすとき（クラウドなど）は、外側の Claude Code の設定（`CLAUDE*` などの環境変数）が NEMU. の頭脳にうつらないように消してから動かす（`clean_env`）。クラウドからは Web ページを開けないことがあり、調べものケースはそのせいで落ちることがある
