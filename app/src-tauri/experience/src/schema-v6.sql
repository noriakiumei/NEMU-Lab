-- 現在の本人申告だけを示す。既存データに同時に有効な2件があれば移行を中止する。
CREATE TABLE preference_head(
 room TEXT NOT NULL CHECK(room IN ('nemu','nelka','group')),
 tag TEXT NOT NULL,
 id TEXT NOT NULL UNIQUE REFERENCES preference(id) ON DELETE CASCADE,
 PRIMARY KEY(room,tag)
) STRICT, WITHOUT ROWID;
INSERT INTO preference_head(room,tag,id)
 SELECT i.room,p.object_tag,p.id FROM preference p JOIN item i USING(id)
 WHERE i.origin='USER' AND i.kind IN ('pref_like','pref_dislike')
 AND NOT EXISTS(SELECT 1 FROM closed_preference c WHERE c.id=p.id);
PRAGMA user_version=6;
