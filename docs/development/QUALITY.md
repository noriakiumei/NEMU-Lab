# テストと CI

## 何を動かすか

変更したファイルから、要るテストだけを選ぶ。選び方は `tools/dev/ci-plan.mjs` の 1 か所で、CI と手元が同じものを使う。

```powershell
node tools/dev/dev.mjs test
```

| 変更 | 動くもの | 場所 |
| --- | --- | --- |
| すべて | 記録・秘密の文字・用語・リンク・道具のテスト | Linux、1 分ほど |
| 画面・3D・動き（`app/src` など） | `npm test`、型チェック、ビルド | Linux |
| Rust・Tauri・依存の版・モデル・Rust が読む画面のファイル | アプリ全体のテスト・clippy・インストーラー | Windows |
| 記憶・人格の中核（`experience/`） | 上の行に加えて、中核の整形・テスト・clippy | Windows |
| 同期サーバー（`server/`） | 型チェック | Linux |
| 文書だけ | 最初の行だけ | Linux |

- 画面だけの変更で、試すためのインストーラーが欲しいときは、手で動かす（`gh workflow run app-build.yml --ref <ブランチ>`、または Actions の Run workflow）。
- 下書き（Draft）の PR では Windows を動かさない。直しを続ける間は下書きにし、できたら「Ready for review」にする。
- 選び方に迷うファイルは、多めに動かす側に倒す。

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
| キャッシュ | 10 GB | 1.6 GB |
| LFS | 保存 10 GiB、転送 月 10 GiB | 60 MB。CI はキャッシュから読む |

支払い方法を登録していなければ、使い切った時点で止まるだけで、請求は来ない。登録しているかは未確認（本人しか見られない）。
止まったときは、手元で `dev.mjs test --all` を通し、結果を記録に書いてマージしてよい。

**キャッシュ**：PR で作ったものは、その PR でしか読めない。`main` で作ったものは、すべての PR が読める。Rust の依存（`Cargo.lock`）が `main` で変わったときだけ `main` でも動かし、使い回せるようにする。7 日使わないと GitHub が消すので、そのあとの最初のビルドは長い（Actions の「アプリのビルド」を `main` で動かすと作り直せる）。

## 配布

インストーラーは Artifacts だけに置く。Releases・Pages・自動更新は使わない。リリースを始めるときは、署名・更新・戻し方を決めてから、決定として残す。
