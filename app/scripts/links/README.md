# つなぎを測る道具

行動記録ファイル（`app/src/behavior-record/play.json`）の、つなぎ方の候補を、画面なしで動かして測ります。決めた理由は `docs/decisions/027-foot-planted-gait.md` にあります。

| ファイル | すること |
| --- | --- |
| `sweep.mjs` | 候補をまとめて測り、よいものを選ぶ。`--write` で行動記録ファイルに書く |
| `sim.mjs` | 候補を 1 つ動かして測る（測るものの一覧もここ） |
| `fuzz.mjs` | 動き A の途中で動き B を始めて、つなぎ目で体が飛んで見えるところを探す（A と B のすべての組み合わせ）。`--until <日時>` で、その時刻まで測りつづける |
| `record.mjs` | 行動記録ファイルを読む・足す・確かめる |
| `bundle.mjs` | アプリのソースを、Node で動かせる形にまとめる |

`app/` で動かします。

```powershell
node scripts/links/sweep.mjs --write
```

動きの切りかえ（動き A の途中で動き B に変わる）の点を測り直して書くとき：

```powershell
node scripts/links/fuzz.mjs --out node_modules/.nemu-links-fuzz --write
```

つなぎを直したら、`record.mjs add` で行動記録ファイルに 1 件足します（[書き方](../../src/behavior-record/README.md)）。

人が見比べた点は、行動記録ファイルの `human` に 0〜1 で書きます。点を書いた候補は、`--write` で書きかえません。
