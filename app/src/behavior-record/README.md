# 行動記録ファイル

つなぎ（中間アニメーション）の設計・理由・設定値・測った点・直した記録を、全部ここに残します。ファイルの形は `schema.json` で決めていて、テストが確かめます。

| ファイル | 中身 | 読むとき・書くとき |
| --- | --- | --- |
| `log.jsonl` | 設計（`design`）と直した記録（`fix`）。1 行に 1 件 | つなぎを直す前に読む。直したら `add` で足す。書いた行は書きかえず、決まりが変わったら、`replaces` に前の `id` を書いた行を足す |
| `play.json` | アプリが読む設定値（`settings`）と、つなぎ方の候補と重み（`rows`） | 数を変えたら `log.jsonl` にも足す。候補の点は `sweep.mjs --write` が書く |
| `switches.jsonl` | 動き A（`from`）の途中で動き B（`to`）に変わるときの点。1 行に 1 組。ない組は、飛んで見える所が見つからなかった | `fuzz.mjs --write` が書く。人の点（`human`）だけは手で書く。全部は読まず、`switch` で引く |
| `schema.json` | 上の 3 つの項目の名前と意味 | 項目を変えるとき |

点は 0〜1 で、1 がいちばんよい。`ai` は測った点、`human` は人が見比べた点（まだなら `null`）。

`app/` で動かします。

```powershell
node scripts/links/record.mjs show
```

```powershell
node scripts/links/record.mjs find ひざ
```

```powershell
node scripts/links/record.mjs switch idle:look
```

```powershell
node scripts/links/record.mjs add <1 件の JSON を書いたファイル>
```

```powershell
node scripts/links/record.mjs check
```

- `show`：いま使っている設計と、新しい順の直した記録
- `find <言葉>`：その言葉が入った記録（置きかえられた前の決まりも出る）
- `switch <動き> [<動き>]`：その動きからの切りかえの点（悪い順）
- `add <ファイル>`：形を確かめてから、`log.jsonl` の最後に足す（`date` を省くと今日）
- `check`：全部のファイルの形を確かめる
