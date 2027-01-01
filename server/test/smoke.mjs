// 手元のサーバー（npm run dev）に、招待・つなぐ・ファイル・メッセージを一通り送って確かめる。
// 使い方：npm run dev のあと、別のターミナルで NEMU_SYNC_URL=http://127.0.0.1:8787 ADMIN_TOKEN=... npm test
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const BASE = process.env.NEMU_SYNC_URL ?? "http://127.0.0.1:8787";
const ADMIN = process.env.ADMIN_TOKEN ?? "local-admin-token-1234567890";
const sha = (s) => createHash("sha256").update(s).digest("hex");

async function call(method, path, { token, body, headers = {}, raw } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined && !raw ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const type = res.headers.get("content-type") ?? "";
  const data = type.includes("json") ? await res.json() : await res.text();
  return { status: res.status, data, headers: res.headers };
}

const step = (name) => console.log(`- ${name}`);

step("合言葉がないと招待コードを作れない");
assert.equal((await call("POST", "/v1/invites", { body: { name: "x" } })).status, 401);
assert.equal((await call("POST", "/v1/invites", { token: "wrong-admin-token-000000", body: { name: "x" } })).status, 401);

step("招待コードでデスクトップ PC が入る");
const invite = await call("POST", "/v1/invites", { token: ADMIN, body: { name: "こうのすけ" } });
assert.equal(invite.status, 200);
assert.match(invite.data.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
const desk = await call("POST", "/v1/join", { body: { code: invite.data.code.toLowerCase().replace(/-/g, " "), device: "デスクトップ" } });
assert.equal(desk.status, 200, JSON.stringify(desk.data));
const A = desk.data.token;

step("同じ招待コードは 2 回使えない");
assert.equal((await call("POST", "/v1/join", { body: { code: invite.data.code, device: "x" } })).status, 403);

step("トークンがないと読めない");
assert.equal((await call("GET", "/v1/me")).status, 401);
assert.equal((await call("GET", "/v1/me", { token: "nemu_nope" })).status, 401);

step("つなぐコードでノート PC が同じ人に入る");
const pairCode = await call("POST", "/v1/pair", { token: A });
const note = await call("POST", "/v1/join", { body: { code: pairCode.data.code, device: "ノート" } });
assert.equal(note.status, 200);
assert.equal(note.data.user.id, desk.data.user.id);
const B = note.data.token;
const me = await call("GET", "/v1/me", { token: B });
assert.equal(me.data.devices.length, 2);

step("別の人（別の招待）は、こうのすけのファイルを見られない");
const other = await call("POST", "/v1/invites", { token: ADMIN, body: { name: "梅" } });
const C = (await call("POST", "/v1/join", { body: { code: other.data.code, device: "梅の PC" } })).data.token;

step("箱庭を進める端末を決める");
assert.equal((await call("PUT", "/v1/main", { token: A })).data.main_device, desk.data.device.id);
assert.equal((await call("GET", "/v1/me", { token: B })).data.user.main_device, desk.data.device.id);

step("はじめてのファイルを置く・読む");
const put1 = await call("PUT", "/v1/files?path=memory/2026-12-11.md", { token: A, raw: "- 10:00 起きた\n" });
assert.equal(put1.status, 200, JSON.stringify(put1.data));
assert.equal(put1.data.hash, sha("- 10:00 起きた\n"));
const got = await call("GET", "/v1/files?path=memory/2026-12-11.md", { token: B });
assert.equal(got.data, "- 10:00 起きた\n");
assert.equal(got.headers.get("x-hash"), put1.data.hash);
assert.equal((await call("GET", "/v1/files?path=memory/2026-12-11.md", { token: C })).status, 404);

step("前に見た hash が違えば 409");
const stale = await call("PUT", "/v1/files?path=memory/2026-12-11.md", { token: B, raw: "x", headers: { "if-match": sha("old") } });
assert.equal(stale.status, 409);
assert.equal(stale.data.hash, put1.data.hash);
const fresh = await call("PUT", "/v1/files?path=memory/2026-12-11.md", { token: B, raw: "- 10:00 起きた\n- 11:00 ごはん\n", headers: { "if-match": put1.data.hash } });
assert.equal(fresh.status, 200);
assert.equal((await call("PUT", "/v1/files?path=memory/2026-12-11.md", { token: A, raw: "y" })).status, 409, "空の If-Match は新しいファイルだけ");

step("変わったファイルの一覧（パスごとに新しいものだけ）");
await call("PUT", "/v1/files?path=MEMORY.md", { token: A, raw: "# 長期記憶\n" });
const list = await call("GET", "/v1/changes?after=0", { token: B });
assert.deepEqual(list.data.changes.map((c) => c.path), ["memory/2026-12-11.md", "MEMORY.md"]);
assert.equal(list.data.changes[0].hash, fresh.data.hash);
const after = await call("GET", `/v1/changes?after=${list.data.next}`, { token: B });
assert.equal(after.data.changes.length, 0);
assert.equal(after.data.next, list.data.next);
assert.equal((await call("GET", "/v1/changes?after=0", { token: C })).data.changes.length, 0);

step("消す（消したあとは、空の If-Match で置き直せる）");
const del = await call("DELETE", "/v1/files?path=MEMORY.md", { token: B, headers: { "if-match": sha("# 長期記憶\n") } });
assert.equal(del.status, 200);
const afterDel = await call("GET", `/v1/changes?after=${list.data.next}`, { token: A });
assert.deepEqual(afterDel.data.changes.map((c) => [c.path, c.deleted]), [["MEMORY.md", true]]);
assert.equal((await call("GET", "/v1/files?path=MEMORY.md", { token: A })).status, 404);
assert.equal((await call("PUT", "/v1/files?path=MEMORY.md", { token: A, raw: "# 新\n" })).status, 200);

step("あやしいパスは断る");
for (const bad of ["../x", "/abs", "a//b", "a\\b", "a/./b"]) {
  assert.equal((await call("PUT", `/v1/files?path=${encodeURIComponent(bad)}`, { token: A, raw: "x" })).status, 400, bad);
}

step("メッセージ（同じ id は 1 つ）");
const m1 = await call("POST", "/v1/messages", { token: B, body: { id: "phone-1", room: "nemu", author: "user", text: "起きてる？" } });
const m2 = await call("POST", "/v1/messages", { token: B, body: { id: "phone-1", room: "nemu", author: "user", text: "起きてる？" } });
assert.equal(m1.data.seq, m2.data.seq);
const msgs = await call("GET", "/v1/messages?after=0", { token: A });
assert.deepEqual(msgs.data.messages.map((m) => m.text), ["起きてる？"]);
assert.equal((await call("GET", "/v1/messages?after=0", { token: C })).data.messages.length, 0);

step("端末を切ると、そのトークンは使えない");
assert.equal((await call("DELETE", `/v1/devices/${note.data.device.id}`, { token: A })).status, 200);
assert.equal((await call("GET", "/v1/me", { token: B })).status, 401);

step("サーバーを立てた人は一覧を見られる");
const users = await call("GET", "/v1/users", { token: ADMIN });
assert.ok(users.data.users.length >= 2);

console.log("ok");
