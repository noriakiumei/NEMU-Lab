# NEMU. の同期サーバー

ふだんの NEMU. は PC の中だけで動く。このサーバーを立てて、設定の「クラウドにつなぐ」で URL と招待コードを入れた PC だけが、同じ人のほかの PC と記憶・日記・箱庭・写真・ルーティンをそろえる（アプリ側は `app/src-tauri/src/sync/`）。決めた理由は [`docs/decisions/036-cloud-sync.md`](../docs/decisions/036-cloud-sync.md)。

- Cloudflare Workers ＋ D1（表）＋ R2（ファイルの中身）。自分とチームで使うくらいなら無料の枠に収まる見込み（D1 は 1 日に書く行 10 万・読む行 500 万、R2 は 10 GB。2026/12 の Cloudflare の料金ページ）
- 入れるのは、サーバーを立てた人が作った招待コードを持つ人だけ（チームのメンバー）。人ごとにデータが分かれ、ほかの人のファイルは読めない
- 端末（PC）ごとにトークンが別。なくした PC だけを切れる

## 立てる（サーバーを立てる人が 1 回だけ）

Cloudflare のアカウントと Node.js が要る。このフォルダで：

```
npm install
npx wrangler login
npx wrangler d1 create nemu-sync        # 出た database_id を wrangler.toml に書く
npx wrangler r2 bucket create nemu-sync
npx wrangler secret put ADMIN_TOKEN     # 招待コードを作るための合言葉（16 文字以上、ほかの人に教えない）
npm run deploy                           # 表を作って、Worker を置く
```

出た URL（`https://nemu-sync.<アカウント>.workers.dev`）が、NEMU. の設定に入れるサーバーの URL。

## メンバーを招く

メンバー 1 人に 1 つ、招待コードを作って渡す（7 日だけ、1 回だけ使える）。

```
curl -X POST https://nemu-sync.<アカウント>.workers.dev/v1/invites \
  -H "authorization: Bearer <ADMIN_TOKEN>" -H "content-type: application/json" \
  -d '{"name":"梅"}'
```

メンバーは、NEMU. の設定の「クラウドにつなぐ」に URL と招待コードを入れる。2 台目（ノート PC）は、1 台目の設定で「ほかの端末をつなぐコード」を作って入れる（同じ人として入る）。

だれがどの端末でつないでいるかは `GET /v1/users`（同じ合言葉）で見られる。

## 手元で動かす

```
printf 'ADMIN_TOKEN=local-admin-token-1234567890\n' > .dev.vars
npm run dev                              # http://127.0.0.1:8787
npm test                                 # 別のターミナルで。API を一通り呼んで確かめる
```

アプリ側を本物のサーバーにつないで 2 台分の同期を回すテスト：`app/src-tauri/` で
`NEMU_SYNC_TEST_URL=http://127.0.0.1:8787 NEMU_SYNC_TEST_ADMIN=local-admin-token-1234567890 cargo test against_a_local_server -- --ignored`

## API

トークンは `authorization: Bearer <token>`。返事は JSON、断るときは `{"error": "…"}`。

| API | だれが | すること |
| --- | --- | --- |
| `POST /v1/invites` `{name}` | 合言葉 | 新しいメンバーの招待コード `{code, expires_at}` |
| `GET /v1/users` | 合言葉 | メンバーと端末の一覧 |
| `POST /v1/join` `{code, device}` | だれでも | コードを使って、この端末のトークン `{token, user, device}` |
| `GET /v1/me` | 端末 | 自分と同じ人の端末の一覧、箱庭を進める端末（`user.main_device`） |
| `POST /v1/pair` | 端末 | 同じ人のほかの端末をつなぐコード |
| `PUT /v1/main` | 端末 | 箱庭を進める端末を、この端末にする |
| `DELETE /v1/devices/<id>` | 端末 | 端末を切る（自分の端末だけ） |
| `GET /v1/changes?after=<seq>` | 端末 | `after` より後に変わったファイル（パスごとにいちばん新しいもの）`{changes, next, more}` |
| `GET /v1/files?path=<path>` | 端末 | ファイルの中身（`x-hash` にその sha256） |
| `PUT /v1/files?path=<path>` | 端末 | ファイルを置く。`if-match` に前に見た hash（はじめては空）。ほかの端末が先に書いていたら 409 |
| `DELETE /v1/files?path=<path>` | 端末 | ファイルを消す。`if-match` は PUT と同じ |
| `POST /v1/messages` `{id, room, author, text, at?}` | 端末 | チャットのメッセージを足す（同じ `id` は 1 つ）。スマホから話しかけるため |
| `GET /v1/messages?after=<seq>` | 端末 | `after` より後のメッセージ |

ファイルは変更のログ（`changes`）に足していくだけで、同じパスのいちばん新しい行がいまの中身。中身は R2 に `u/<人>/<sha256>` の名前で置く（古い中身は消していない）。
