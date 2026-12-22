# Discord との連携

「Umaのサーバー」を、GitHub Actions の「Discord」ワークフローから読む・書く。定期には動かさない。

| リポジトリ | 読める | 書ける |
| --- | --- | --- |
| study-plan | 全部 | 勉強計画 |
| NEMU-Lab | nemu | nemu |
| for-pixiv | for-pixiv | for-pixiv |
| grad-exam | 院試 | 院試 |
| research | 研究 | 研究 |

この表の正本は、study-plan の `tools/kit/children.json`。

## 守り方

- **Discord の側**：リポジトリごとに別のボットを使い、チャンネルの権限で見えるもの・書けるものを分ける。これが本当の境目。1 つのボットを使い回すと、境目は下の「道具の側」だけになる。
- **道具の側**：`discord.mjs` が `channels.json` にないチャンネルを断る。用語辞書の「使わない」の表記・認証情報・メールアドレス・PC のパスがある文は送らない。メンションは飛ばさない。
- トークンは GitHub のシークレット `DISCORD_BOT_TOKEN` だけに置く。チャット・ファイルに書かない。

## はじめの設定（本人がする）

リポジトリごとに 1 回。

1. [Discord の Developer Portal](https://discord.com/developers/applications) で「New Application」。名前はリポジトリの名前にする。
2. 「Bot」で「Message Content Intent」をオン、「Public Bot」をオフにする（Public Bot をオフにできないときは、「Installation」の Install Link を None にしてから）。
3. 「Bot」の「Reset Token」で出たトークンを、GitHub のリポジトリの Settings → Secrets and variables → Actions → New repository secret に、`DISCORD_BOT_TOKEN` という名前で入れる。
4. `https://discord.com/oauth2/authorize?client_id=<Application ID>&scope=bot&permissions=0&guild_id=1517510636744212694` を開いて、サーバーに入れる。`permissions=0` なので、ここでは何の権限も付かない。
5. Discord で、使わせるチャンネルの「チャンネルの編集」→「権限」にボットを足し、上の表のとおり「チャンネルを見る」「メッセージ履歴を読む」「メッセージを送信」を許可する。みんなに見えるチャンネルは、使わせないボットを足して「チャンネルを見る」を × にする。study-plan のボットは、「勉強計画」のほかで「メッセージを送信」を × にする。
6. Actions の「Discord」を `check` で動かす。表とずれていれば ✗ で出る。

## 動かし方

Actions の「Discord」→ Run workflow。AI は `lab-discord` の Skill の手順で動かす。

| すること | 中身 |
| --- | --- |
| `check` | ボットの権限が表のとおりか |
| `read` | 新しいものから指定の件数を、古い順に出す（スレッドの中は読まない） |
| `post` | 1 つのチャンネルに書く。2000 字を超えたら、行の切れ目で分ける |

読んだ中身は、非公開のリポジトリの実行ログに残る。残す日数は、リポジトリの Settings → Actions → General で変えられる。
