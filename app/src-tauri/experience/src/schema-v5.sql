-- 開発用。主体は本人のみ。照合用MACを部屋と述語で分け、原文はitemの暗号文のみ。
CREATE TABLE preference(
 id TEXT PRIMARY KEY REFERENCES item(id) ON DELETE CASCADE,
 op TEXT NOT NULL REFERENCES receipt(token),
 part INTEGER NOT NULL CHECK(part BETWEEN 0 AND 15),
 object_tag TEXT NOT NULL,
 subject TEXT NOT NULL CHECK(subject='speaker'),
 predicate TEXT NOT NULL CHECK(predicate='prefers'),
 sign INTEGER NOT NULL CHECK(sign IN(-1,1)),
 UNIQUE(op,part)
) STRICT;
CREATE INDEX by_object ON preference(object_tag,id);
CREATE TABLE op_digest(
 token TEXT PRIMARY KEY REFERENCES receipt(token),
 digest TEXT NOT NULL
) STRICT;
ALTER TABLE citation ADD COLUMN purpose TEXT NOT NULL DEFAULT 'recall' CHECK(purpose IN ('recall','past','fact'));
PRAGMA user_version=5;
