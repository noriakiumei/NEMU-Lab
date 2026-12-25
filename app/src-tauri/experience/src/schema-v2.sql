-- v2。実験用のSQLite内にのみ適用。会話は再学習しない。
CREATE TABLE dialogue (
  seq INTEGER PRIMARY KEY, room TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE REFERENCES receipt(token),
  at INTEGER NOT NULL, body TEXT NOT NULL
) STRICT;
CREATE INDEX room_seq ON dialogue(room,seq DESC);
CREATE TABLE closed_preference(
  id TEXT PRIMARY KEY REFERENCES item(id) ON DELETE CASCADE,
  until INTEGER NOT NULL
) STRICT;
INSERT INTO closed_preference
  SELECT older.id,min(newer.at) FROM item older JOIN item newer
  ON newer.room=older.room AND newer.rid>older.rid
  WHERE older.kind IN ('pref_like','pref_dislike') AND newer.kind IN ('pref_like','pref_dislike')
  GROUP BY older.id;
PRAGMA user_version=2;
