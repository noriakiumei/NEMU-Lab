-- 表示の確保と確定を区別。接続が切れただけでは再送しない。
CREATE TABLE delivery(
 token TEXT PRIMARY KEY REFERENCES receipt(token),
 id TEXT NOT NULL REFERENCES intent(id) ON DELETE CASCADE,
 epoch INTEGER NOT NULL,
 expires INTEGER NOT NULL,
 stage TEXT NOT NULL CHECK(stage IN ('claimed','shown','not_sent','unknown','cancelled'))
) STRICT;
CREATE INDEX delivery_by_plan ON delivery(id);
CREATE UNIQUE INDEX single_claim ON delivery(id) WHERE stage='claimed';
CREATE INDEX intent_due ON intent(status,start,end);
CREATE TABLE closed_policy(
 id TEXT PRIMARY KEY REFERENCES item(id) ON DELETE CASCADE,
 until INTEGER NOT NULL
) STRICT;
INSERT INTO closed_policy SELECT older.id,min(newer.at) FROM item older JOIN item newer
 ON newer.room=older.room AND newer.rid>older.rid
 WHERE older.kind IN ('alone','allow') AND newer.kind IN ('alone','allow') GROUP BY older.id;
PRAGMA user_version=4;
