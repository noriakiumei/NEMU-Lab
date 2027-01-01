-- 追加の情報は試験プロファイルのDBにのみ収める。個人フォルダは移行しない。
INSERT INTO meta VALUES ('wall','-1'),('revision','0');
ALTER TABLE item ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1));
ALTER TABLE item ADD COLUMN quiet INTEGER NOT NULL DEFAULT 0 CHECK(quiet BETWEEN 0 AND 2);
ALTER TABLE item ADD COLUMN review INTEGER NOT NULL DEFAULT 0;
CREATE INDEX review_due ON item(room,review,rid) WHERE kind='note' AND pinned=0 AND quiet<2;
CREATE INDEX by_room_id ON item(room,rid);
CREATE TABLE citation(
 seq INTEGER PRIMARY KEY,
 token TEXT NOT NULL UNIQUE REFERENCES receipt(token),
 id TEXT NOT NULL REFERENCES item(id) ON DELETE CASCADE,
 shown INTEGER NOT NULL DEFAULT 0
) STRICT;
PRAGMA user_version=3;
