-- NEMU. の同期サーバー（server/）の表。説明は server/README.md

-- 使う人（チームのメンバー 1 人に 1 つ）。main_device は箱庭を進める端末
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  main_device TEXT,
  created_at TEXT NOT NULL
);

-- 端末（PC・スマホ）。トークンはハッシュだけを持つ
CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_seen TEXT,
  revoked_at TEXT
);
CREATE INDEX devices_user ON devices(user_id);

-- 招待コード。user_id が空なら新しい使う人、入っていればその人の端末を足す
CREATE TABLE invites (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT,
  name TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

-- ファイルの変更のログ（足すだけ）。同じパスのいちばん新しい行が、いまの中身。中身は R2 に hash の名前で置く
CREATE TABLE changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  path TEXT NOT NULL,
  hash TEXT NOT NULL,
  size INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  device_id TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX changes_path ON changes(user_id, path, seq);
CREATE INDEX changes_user ON changes(user_id, seq);

-- チャットのメッセージのログ（足すだけ）。id は送った端末が決める（同じものを 2 回送っても 1 つ）
CREATE TABLE messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  room TEXT NOT NULL,
  author TEXT NOT NULL,
  text TEXT NOT NULL,
  at TEXT NOT NULL,
  device_id TEXT NOT NULL,
  UNIQUE(user_id, id)
);
CREATE INDEX messages_user ON messages(user_id, seq);
