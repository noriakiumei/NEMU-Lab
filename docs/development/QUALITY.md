# テストと CI

## 何を動かすか

変更したファイルから、要るテストだけを選ぶ。選び方は `tools/dev/ci-plan.mjs` の 1 か所で、CI と手元が同じものを使う。

```powershell
node tools/dev/dev.mjs test
```

| 変更 | 動くもの | 場所 |
| --- | --- | --- |
| すべて | 記録・秘密の文字・用語・リンク・道具のテスト・2 つのモデルが LFS のポインターか | Linux、1 分ほど |
| すべて（ビルドのワークフロー） | 動かすものを選ぶ | Linux、1 分ほど |
| 画面・3D・動き（`app/src` など） | `npm test`、型チェック、ビルド | Linux |
| Rust・Tauri・依存の版・モデル・`.gitattributes`・外から取るものの期待値（`tools/dev/supply.json`）・Rust が読むファイル（`nemu-character.md` など） | アプリ全体のテスト・clippy・インストーラー・外から取るものとモデルの確かめ | Windows |
| 記憶・人格の中核（`experience/`） | 上の行に加えて、中核の整形・テスト・clippy | Windows |
| 同期サーバー（`server/`） | 型チェック | Linux |
| 文書だけ | 最初の 2 行だけ | Linux |
| どこに当たるか分からないファイル・比べる元が分からない・ビルドのワークフロー | 全部 | Linux・Windows |

- 画面だけの変更で、試すためのインストーラーが欲しいときは、手で動かす（`gh workflow run app-build.yml -R noriakiumei/NEMU-Lab --ref <ブランチ>`、または Actions の Run workflow）。
- 下書き（Draft）の PR では Windows を動かさない。直しを続ける間は下書きにし、できたら「Ready for review」にする。
- 選び方に迷うファイルは、多めに動かす側に倒す。

**選び漏れを防ぐしくみ**（INF-006）

- `.md`・`.txt` でも、実行に効く文書（`tools/dev/lib/runtime-files.mjs`）は除かない。
- rename・削除は、前と後の両方の名前で選ぶ。
- どの検査にも当たらず、「軽いチェックで足りる」場所（`ci-plan.mjs` の `LIGHT_ONLY`）にもないファイルがあれば、全部を動かす。新しい場所を作ったら `LIGHT_ONLY` か検査の条件に足す（`plan.test.mjs` が、今のファイルがすべて分類されているかを見る）。
- 比べる元のコミットを読めないときは、「変わったものがない」とせず、全部を動かす。
- CI は、PR の `ci-plan.mjs` と main の `ci-plan.mjs` の両方で選んで和を取る。PR の側で選び方を弱めても、main の選び方より少なくならない。
- 変更の種類ごとの期待表は `plan.test.mjs`。前後の比較は開発記録（`docs/records/2026/2026-12-17-2243-38-ci-supply.md`）。

## 外から取るもの・モデル

| もの | 期待する値 | 見るところ |
| --- | --- | --- |
| sherpa-onnx の DLL（`k2-fsa/sherpa-onnx` のリリース） | `tools/dev/supply.json` の版・大きさ・SHA-256。`build.rs` にも同じ値（`supply.test.mjs` が比べる） | Windows のビルドは `supply.mjs fetch` で取り、合わなければ展開しないで止める。手元の `build.rs` も同じ |
| `nemu.vrm`・`nelka.vrm`（Git LFS） | Git に入ったポインターの OID と大きさ | 軽いチェックは 2 つともポインターか（`supply.mjs pointers`）。Windows のビルドは実体の SHA-256・VRM の形・ビルドの出力・アプリへの埋め込み・インストーラーの大きさ（`models`・`embedded`） |

- 期待する値は、取ったその場のファイルから計算しない。版を上げるときは、リリースの `digest`（GitHub が計算した値）と `checksum.txt` など、取ったファイルとは別のところから読み、`supply.json` の `trust` に確かめ方を書く。確かめられないときは上げない。
- 期待と違えば、ビルドは止まる。期待の値を直すのは、上の手順で別のところから確かめたときだけ。

## 検査を変える PR

検査（ワークフロー・`ci-plan.mjs`・`supply.mjs` など）と、AI の権限（`.claude/`・`.codex/`・`hook.mjs`・`lib/guard.mjs`・`AGENTS.md` など）を決めるファイルを変える PR は、PR 自身が検査の中身や止める条件を決めてしまう。だから、CI が通っても AI はマージしない（`dev.mjs ci` が止める。一覧は `ci-plan.mjs` の `GATE_FILES`）。本人がその PR を見て、マージを明示したときだけ入れる。

## 領域ごとの確かめ方

| 領域 | 自動 | 人か実機 |
| --- | --- | --- |
| SQLite | 移行・復元・強制終了のテスト（`experience`）。前の版のスキーマから上げるテストを必ず足す | 個人の DB では試さない |
| 3D・動き | つなぎ・足・歩きのテスト | 見た目は本人。動画で見せる |
| 声・音 | 待ち行列・停止・形式のテストは模擬で | 聞こえ方・遅れは実機 |
| AI 連携 | 偽の CLI と模擬の返事 | 実際の AI は、本人が頼んだときだけ |
| セキュリティ | 秘密の文字、許可の判定のテスト | 権限・外への送信が増える変更は、PR の先頭に書く |
| パフォーマンス | 決まった入力の時間を測るテスト（ゆるい上限） | CPU・メモリは同じ PC で前後を測る。CI の数字は比べない |

## 料金と無料枠

2026-12-17 に公式の文書で確かめた値（[Actions](https://docs.github.com/en/billing/concepts/product-billing/github-actions)、[単価](https://docs.github.com/en/billing/reference/actions-minute-multipliers)、[LFS](https://docs.github.com/en/billing/concepts/product-billing/git-lfs)）。

| もの | Free の枠 | いまの使い方 |
| --- | --- | --- |
| 実行 | 月 12 ドル分。Linux 0.006 ドル/分、Windows 0.010 ドル/分 | 36 分のビルド 1 回で約 0.36 ドル。月 33 回ほどで使い切る |
| Artifacts | 500 MB | 1 個 81 MB。6 個で埋まるので、7 日で消える設定にしてある |
| キャッシュ | 10 GB | 1.6 GB（Rust の依存・npm・LFS のモデル。LFS は中身を毎回 OID で確かめるので、壊れたものは使われない） |
| LFS | 保存 10 GiB、転送 月 10 GiB | 60 MB。CI はキャッシュから読む |

支払い方法を登録していなければ、使い切った時点で止まるだけで、請求は来ない。登録しているかは未確認（本人しか見られない）。

INF-006 で増えたもの：どの PR でも「動かすものを選ぶ」（Linux、1 回 1 分の切り上げで約 0.006 ドル）が動く。Windows のビルドに、確かめる手順（数十秒）が足される。`.gitattributes`・`supply.json`・`nemu-character.md` と、分類できないファイルの変更で Windows が動くようになった。文書だけの変更では、今までどおり Windows は動かない。

## マージの条件

`AGENTS.md` の「終えるとき」と同じ文。どちらかを変えるときは両方を変える（`repo.test.mjs` が比べる）。

マージの条件：本人がマージを任せている。PR の先頭の SHA で CI が通っている（`dev.mjs ci <番号>` で確かめる。Actions の利用枠が止まったときだけ、同じ SHA で手元の `dev.mjs test --all` が飛ばしなしで通り、その SHA と結果を記録と PR の本文に書けば代わりにしてよい。CI の失敗は代わりにならない）。検査そのものを変える PR は、本人がその PR のマージを明示したときだけ。`gh pr merge <番号> -R noriakiumei/NEMU-Lab --merge --match-head-commit <確かめた SHA>` で入れる。

| 起きたこと | 判断 |
| --- | --- |
| `dev.mjs ci <番号>` が「マージできる」と出た | マージしてよい（任されていれば）。出た SHA を `--match-head-commit` に渡す |
| 要る検査が「飛ばされた」「取り消された」「結果がない」 | 通ったことにしない。動かし直すか、理由を本人に渡して止まる |
| CI が落ちた（テスト・検査・ビルドの失敗） | 直す。手元で通しても代わりにならない |
| ジョブが始まらない・利用枠（spending limit・billing）で止まったと Actions に出る | 利用枠の停止。下の手順で代わりにしてよい |
| CI がまだ動いている・待ちのまま | 待つ。手元の結果で先に入れない |
| 止まった理由が分からない | 利用枠の停止として扱わない。URL を本人に渡して止まる |
| 手元の `test --all` に「動かしていないもの」が出た | 代わりにならない。飛ばしたものを本人に渡して止まる |
| 手元で通したあとに PR へコミットを足した | 新しい先頭の SHA でやり直す |

**利用枠が止まったときの手順**

1. PR のブランチで `node tools/dev/dev.mjs ci <番号> --local` を動かし、PR の先頭の SHA と手元の HEAD が同じか確かめる（違えば `git pull` で合わせる）。
2. その状態で `node tools/dev/dev.mjs test --all` を動かす。「すべて通った」と出て、「動かしていないもの」がないこと。最後に、試した SHA・環境・手元では確かめていないものが出る。
3. 記録の「確かめたこと」と PR の本文に、SHA・環境・`test --all` の結果・止まった Actions の実行の URL を書き、「未検証」に手元で確かめていないものを書く。
4. マージは `gh pr merge <番号> -R noriakiumei/NEMU-Lab --merge --match-head-commit <その SHA>`。間にコミットが足されていれば GitHub が断る。

手元の `test --all` が CI と違うところ（`ci-plan.mjs` の `CI_ONLY`）：sherpa-onnx を取って期待と合うか、モデルがアプリに埋め込まれインストーラーに入ったか、インストーラーを作れるか、PR のタイトル・本文の検査。実機での見た目・音も、この手順では確かめたことにならない。利用枠が止まっただけでは、自動でマージしない（本人がマージを任せていることが要る）。

**キャッシュ**：PR で作ったものは、その PR でしか読めない。`main` で作ったものは、すべての PR が読める。Rust の依存（`Cargo.lock`）が `main` で変わったときだけ `main` でも動かし、使い回せるようにする。7 日使わないと GitHub が消すので、そのあとの最初のビルドは長い（Actions の「アプリのビルド」を `main` で動かすと作り直せる）。

## 配布

インストーラーは Artifacts だけに置く。Releases・Pages・自動更新は使わない。リリースを始めるときは、署名・更新・戻し方を決めてから、決定として残す。
