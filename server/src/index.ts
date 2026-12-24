/**
 * NEMU. の同期サーバー（Cloudflare Workers ＋ D1 ＋ R2）。
 * PC の NEMU. どうし（あとでスマホも）で、記憶・箱庭・写真・設定とチャットをそろえる。
 * ふだんの NEMU. はローカルだけで動き、設定の「クラウドにつなぐ」でここにつないだ端末だけが使う。
 *
 * - 使う人を作れるのは ADMIN_TOKEN を持つ人（サーバーを立てた人）が作った招待コードだけ。チームのメンバーだけが入れる
 * - 端末はそれぞれ自分のトークンを持つ（あとから 1 台だけ切れる）。2 台目は、1 台目で作った「つなぐコード」で同じ人に入る
 * - ファイルは変更のログ（changes）に足していく。同じパスのいちばん新しい行がいまの中身。中身は R2 に hash の名前で置く
 * - 書くときは「前に見た hash」（If-Match）を送る。食い違えば 409 で、端末が取り込んでから送り直す
 *
 * API の一覧は README.md。
 */

export interface Env {
  DB: D1Database;
  BLOBS: R2Bucket;
  ADMIN_TOKEN?: string;
}

/** 1 ファイルの大きさの上限（写真が入る大きさ） */
const MAX_FILE = 25 * 1024 * 1024;
/** 1 つのメッセージの長さの上限 */
const MAX_TEXT = 20_000;
/** 招待コードの有効期限 */
const INVITE_DAYS = 7;
/** 変更を一度に返す数の上限 */
const PAGE = 500;
/** 最後に使った時刻を書き直す間隔（毎回書くと D1 の書き込みが増える） */
const SEEN_EVERY_MS = 10 * 60 * 1000;
/** 招待コードに使う文字（0/O・1/I/L のような見間違えやすい文字を除く） */
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

type Device = { id: string; user_id: string; name: string; last_seen: string | null };

class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await route(request, env);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, ...e.extra }, e.status);
      console.error(e);
      return json({ error: "サーバーでエラーが起きた" }, 500);
    }
  },
};

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method;
  const path = url.pathname.replace(/\/+$/, "");

  if (method === "GET" && (path === "" || path === "/v1/health")) {
    return json({ ok: true, service: "nemu-sync", version: 1 });
  }
  if (method === "POST" && path === "/v1/invites") return createInvite(request, env);
  if (method === "GET" && path === "/v1/users") return listUsers(request, env);
  if (method === "POST" && path === "/v1/join") return join(request, env);

  const device = await authDevice(request, env);
  if (method === "GET" && path === "/v1/me") return me(env, device);
  if (method === "POST" && path === "/v1/pair") return pair(env, device);
  if (method === "PUT" && path === "/v1/main") return setMain(env, device);
  if (method === "DELETE" && path.startsWith("/v1/devices/")) return revoke(env, device, decodeURIComponent(path.slice(12)));
  if (method === "GET" && path === "/v1/changes") return changes(url, env, device);
  if (path === "/v1/files") {
    const filePath = checkPath(url.searchParams.get("path"));
    if (method === "GET") return getFile(env, device, filePath);
    if (method === "PUT") return putFile(request, env, device, filePath);
    if (method === "DELETE") return deleteFile(request, env, device, filePath);
  }
  if (path === "/v1/messages") {
    if (method === "POST") return postMessage(request, env, device);
    if (method === "GET") return listMessages(url, env, device);
  }
  throw new HttpError(404, "そんな API はない");
}

// ---- 招待と端末 ----

/** サーバーを立てた人だけ：新しい使う人（チームのメンバー）の招待コードを作る */
async function createInvite(request: Request, env: Env): Promise<Response> {
  requireAdmin(request, env);
  const body = await readJson(request);
  const name = str(body.name, "name", 40);
  return json(await newInvite(env, null, name));
}

/** サーバーを立てた人だけ：使う人と端末の一覧 */
async function listUsers(request: Request, env: Env): Promise<Response> {
  requireAdmin(request, env);
  const users = await env.DB.prepare("SELECT id, name, main_device, created_at FROM users ORDER BY created_at").all();
  const devices = await env.DB.prepare(
    "SELECT id, user_id, name, created_at, last_seen, revoked_at FROM devices ORDER BY created_at",
  ).all();
  return json({ users: users.results, devices: devices.results });
}

/** 招待コード（または、つなぐコード）を使って、この端末のトークンをもらう */
async function join(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request);
  const code = normalizeCode(str(body.code, "code", 40));
  const deviceName = str(body.device, "device", 60);
  const now = new Date().toISOString();
  // 使った印を先に付ける（同じコードで 2 台が同時に入れないように）
  const invite = await env.DB.prepare(
    "UPDATE invites SET used_at = ?1 WHERE code_hash = ?2 AND used_at IS NULL AND expires_at > ?1 RETURNING user_id, name",
  )
    .bind(now, await sha256(code))
    .first<{ user_id: string | null; name: string | null }>();
  if (!invite) throw new HttpError(403, "コードが違うか、使用済みか、期限が切れている");

  let userId = invite.user_id;
  const statements: D1PreparedStatement[] = [];
  if (!userId) {
    userId = crypto.randomUUID();
    statements.push(
      env.DB.prepare("INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)").bind(userId, invite.name ?? deviceName, now),
    );
  }
  const deviceId = crypto.randomUUID();
  const token = `nemu_${randomToken()}`;
  statements.push(
    env.DB.prepare("INSERT INTO devices (id, user_id, name, token_hash, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?)").bind(
      deviceId,
      userId,
      deviceName,
      await sha256(token),
      now,
      now,
    ),
  );
  await env.DB.batch(statements);
  const user = await env.DB.prepare("SELECT id, name, main_device FROM users WHERE id = ?").bind(userId).first();
  return json({ token, user, device: { id: deviceId, name: deviceName } });
}

/** 自分の端末の一覧と、箱庭を進める端末 */
async function me(env: Env, device: Device): Promise<Response> {
  const user = await env.DB.prepare("SELECT id, name, main_device FROM users WHERE id = ?").bind(device.user_id).first();
  const devices = await env.DB.prepare(
    "SELECT id, name, created_at, last_seen FROM devices WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at",
  )
    .bind(device.user_id)
    .all();
  return json({ user, device: { id: device.id, name: device.name }, devices: devices.results });
}

/** 同じ人の別の端末（ノート PC・スマホ）をつなぐコードを作る */
async function pair(env: Env, device: Device): Promise<Response> {
  return json(await newInvite(env, device.user_id, null));
}

/** 箱庭を進める端末を、この端末にする */
async function setMain(env: Env, device: Device): Promise<Response> {
  await env.DB.prepare("UPDATE users SET main_device = ? WHERE id = ?").bind(device.id, device.user_id).run();
  return json({ main_device: device.id });
}

/** 端末を切る（なくした PC など）。自分の端末だけ */
async function revoke(env: Env, device: Device, id: string): Promise<Response> {
  const now = new Date().toISOString();
  const done = await env.DB.prepare("UPDATE devices SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL")
    .bind(now, id, device.user_id)
    .run();
  if (!done.meta.changes) throw new HttpError(404, "その端末はない");
  await env.DB.prepare("UPDATE users SET main_device = NULL WHERE id = ? AND main_device = ?").bind(device.user_id, id).run();
  return json({ revoked: id });
}

async function newInvite(env: Env, userId: string | null, name: string | null) {
  const code = randomCode();
  const now = new Date();
  const expires = new Date(now.getTime() + INVITE_DAYS * 86_400_000);
  await env.DB.prepare("INSERT INTO invites (code_hash, user_id, name, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
    .bind(await sha256(normalizeCode(code)), userId, name, now.toISOString(), expires.toISOString())
    .run();
  return { code, expires_at: expires.toISOString() };
}

// ---- ファイル ----

/** `after` より後に変わったファイル（パスごとにいちばん新しいものだけ）。`next` を次の `after` にする */
async function changes(url: URL, env: Env, device: Device): Promise<Response> {
  const after = Number(url.searchParams.get("after") ?? "0");
  if (!Number.isSafeInteger(after) || after < 0) throw new HttpError(400, "after は 0 以上の整数");
  const rows = await env.DB.prepare(
    `SELECT seq, path, hash, size, deleted, device_id AS device, at FROM changes c
     WHERE user_id = ?1 AND seq > ?2
       AND seq = (SELECT MAX(seq) FROM changes WHERE user_id = ?1 AND path = c.path)
     ORDER BY seq LIMIT ?3`,
  )
    .bind(device.user_id, after, PAGE + 1)
    .all<{ seq: number; path: string; hash: string; size: number; deleted: number; device: string; at: string }>();
  const list = rows.results.slice(0, PAGE).map((r) => ({ ...r, deleted: r.deleted === 1 }));
  const more = rows.results.length > PAGE;
  // 返すものがなくても、ほかのパスの古い行を飛ばして進めるように、いまのいちばん新しい seq を返す
  let next = list.length ? list[list.length - 1].seq : after;
  if (!more) {
    const last = await env.DB.prepare("SELECT MAX(seq) AS seq FROM changes WHERE user_id = ?").bind(device.user_id).first<{ seq: number | null }>();
    next = Math.max(next, last?.seq ?? 0);
  }
  return json({ changes: list, next, more });
}

async function latest(env: Env, userId: string, path: string) {
  return env.DB.prepare(
    "SELECT seq, hash, size, deleted FROM changes WHERE user_id = ? AND path = ? ORDER BY seq DESC LIMIT 1",
  )
    .bind(userId, path)
    .first<{ seq: number; hash: string; size: number; deleted: number }>();
}

async function getFile(env: Env, device: Device, path: string): Promise<Response> {
  const row = await latest(env, device.user_id, path);
  if (!row || row.deleted) throw new HttpError(404, "そのファイルはない");
  const blob = await env.BLOBS.get(blobKey(device.user_id, row.hash));
  if (!blob) throw new HttpError(404, "ファイルの中身が見つからない");
  return new Response(blob.body, {
    headers: { "content-type": "application/octet-stream", "x-hash": row.hash, "x-seq": String(row.seq) },
  });
}

/**
 * ファイルを置く。If-Match に、この端末が前に見た hash（はじめてなら空）を入れる。
 * サーバーのいまの hash と違えば 409（いまの hash を返す）。比べて書くのを 1 つの文でするので、2 台が同時に書いても片方だけ通る
 */
async function putFile(request: Request, env: Env, device: Device, path: string): Promise<Response> {
  const base = ifMatch(request);
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_FILE) throw new HttpError(413, "ファイルが大きすぎる");
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > MAX_FILE) throw new HttpError(413, "ファイルが大きすぎる");
  const hash = await sha256(bytes);
  // 中身を先に置く（同じ中身なら同じ名前なので、置き直しても害はない）
  await env.BLOBS.put(blobKey(device.user_id, hash), bytes);
  return record(env, device, path, base, hash, bytes.byteLength, false);
}

async function deleteFile(request: Request, env: Env, device: Device, path: string): Promise<Response> {
  return record(env, device, path, ifMatch(request), "", 0, true);
}

async function record(env: Env, device: Device, path: string, base: string, hash: string, size: number, deleted: boolean) {
  const row = await env.DB.prepare(
    `INSERT INTO changes (user_id, path, hash, size, deleted, device_id, at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
     WHERE COALESCE((SELECT hash FROM changes WHERE user_id = ?1 AND path = ?2 ORDER BY seq DESC LIMIT 1), '') = ?8
     RETURNING seq`,
  )
    .bind(device.user_id, path, hash, size, deleted ? 1 : 0, device.id, new Date().toISOString(), base)
    .first<{ seq: number }>();
  if (!row) {
    const now = await latest(env, device.user_id, path);
    throw new HttpError(409, "ほかの端末が先に書いた", { hash: now?.hash ?? "", seq: now?.seq ?? 0 });
  }
  return json({ seq: row.seq, hash, deleted });
}

/** If-Match（前に見た hash）。ないときは空（はじめて置く・消えたあとに置く） */
function ifMatch(request: Request): string {
  const value = (request.headers.get("if-match") ?? "").trim().replace(/^"|"$/g, "");
  if (value && !/^[0-9a-f]{64}$/.test(value)) throw new HttpError(400, "If-Match は sha256 の hash");
  return value;
}

/** 同期するファイルのパス：/ 区切りの相対パス。.. や空の段は断る */
export function checkPath(path: string | null): string {
  if (!path || path.length > 300) throw new HttpError(400, "path がない・長すぎる");
  if (path.startsWith("/") || path.includes("\\") || path.includes("\0")) throw new HttpError(400, "path は / 区切りの相対パス");
  if (path.split("/").some((part) => part === "" || part === "." || part === "..")) throw new HttpError(400, "path に使えない段がある");
  return path;
}

function blobKey(userId: string, hash: string) {
  return `u/${userId}/${hash}`;
}

// ---- メッセージ（チャット。スマホから送ったものを PC が読んで返事する） ----

async function postMessage(request: Request, env: Env, device: Device): Promise<Response> {
  const body = await readJson(request);
  const id = str(body.id, "id", 80);
  const room = str(body.room, "room", 40);
  const author = str(body.author, "author", 40);
  const text = str(body.text, "text", MAX_TEXT, true);
  const at = body.at === undefined ? new Date().toISOString() : str(body.at, "at", 40);
  const row = await env.DB.prepare(
    `INSERT INTO messages (user_id, id, room, author, text, at, device_id) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, id) DO UPDATE SET id = excluded.id RETURNING seq`,
  )
    .bind(device.user_id, id, room, author, text, at, device.id)
    .first<{ seq: number }>();
  return json({ seq: row?.seq });
}

async function listMessages(url: URL, env: Env, device: Device): Promise<Response> {
  const after = Number(url.searchParams.get("after") ?? "0");
  if (!Number.isSafeInteger(after) || after < 0) throw new HttpError(400, "after は 0 以上の整数");
  const rows = await env.DB.prepare(
    "SELECT seq, id, room, author, text, at, device_id AS device FROM messages WHERE user_id = ? AND seq > ? ORDER BY seq LIMIT ?",
  )
    .bind(device.user_id, after, PAGE + 1)
    .all<{ seq: number }>();
  const list = rows.results.slice(0, PAGE);
  return json({ messages: list, next: list.length ? list[list.length - 1].seq : after, more: rows.results.length > PAGE });
}

// ---- 鍵 ----

function requireAdmin(request: Request, env: Env) {
  const token = bearer(request);
  if (!env.ADMIN_TOKEN || env.ADMIN_TOKEN.length < 16) throw new HttpError(500, "サーバーに ADMIN_TOKEN（16 文字以上）が入っていない");
  if (!token || !safeEqual(token, env.ADMIN_TOKEN)) throw new HttpError(401, "サーバーを立てた人の合言葉が違う");
}

async function authDevice(request: Request, env: Env): Promise<Device> {
  const token = bearer(request);
  if (!token) throw new HttpError(401, "トークンがない");
  const device = await env.DB.prepare(
    "SELECT id, user_id, name, last_seen FROM devices WHERE token_hash = ? AND revoked_at IS NULL",
  )
    .bind(await sha256(token))
    .first<Device>();
  if (!device) throw new HttpError(401, "トークンが違うか、この端末は切られている");
  const now = Date.now();
  if (!device.last_seen || now - Date.parse(device.last_seen) > SEEN_EVERY_MS) {
    await env.DB.prepare("UPDATE devices SET last_seen = ? WHERE id = ?").bind(new Date(now).toISOString(), device.id).run();
  }
  return device;
}

function bearer(request: Request): string | null {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

// ---- 小さな道具 ----

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    // 下で断る
  }
  throw new HttpError(400, "JSON のオブジェクトを送って");
}

function str(value: unknown, name: string, max: number, allowEmpty = false): string {
  if (typeof value !== "string") throw new HttpError(400, `${name} がない`);
  const text = value.trim();
  if ((!allowEmpty && !text) || text.length > max) throw new HttpError(400, `${name} が空か長すぎる`);
  return text;
}

export async function sha256(data: string | ArrayBuffer): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 12 文字の招待コード（4 文字ずつ - でつなぐ） */
function randomCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const chars = [...bytes].map((b) => CODE_CHARS[b % CODE_CHARS.length]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
}

/** 打ち間違えを許す：空白と - を取り、大文字にする */
export function normalizeCode(code: string): string {
  return code.replace(/[\s-]/g, "").toUpperCase();
}
