# データベースと更新契約

**目的・責任**　R02〜R10、N01、N02、N05。A04〜A16、A19。入力は確認済み操作・権限・節・根。出力は受付、イベント、証拠辺、投影版、失効印。ここでは物理定義を所有する。意味は [MEMORY](MEMORY.md)、障害時の正本は [MIGRATION](MIGRATION.md)。以下は未実行の設計例。既存schema-v2.sqlへの追記を意図しない。

## 1　何をどこに置くか

一つの発言は封筒、独立した節は中のカードに相当する。残したいカードまで消さずに済むよう、封筒には本文を置かない。発言表示は残存カードから作る。検索用語も人格値も作り直せる。1プロファイル1DB、1書込担当。添付ファイルと実行ログはDBに複写しない。

```mermaid
erDiagram
  SCOPE ||--o{ RECEIPT : accepts
  SCOPE ||--o{ EVENT : limits
  RECEIPT ||--o{ EVENT : produces
  EVENT ||--o| CLAIM : asserts
  CLAIM ||--|{ PERIOD_VERSION : tracks
  EVENT ||--o{ EDGE : parent
  EVENT ||--o{ EDGE : child
  EVENT ||--o{ CONTRIBUTION : grounds
  PROJECTION ||--o{ CONTRIBUTION : folds
  EVENT ||--o| USAGE_COUNT : counts
  EVENT ||--o| INTENTION : schedules
  EVENT ||--o{ CITATION : cites
  SCOPE ||--o{ ENTITY : names
  SCOPE ||--o{ JOB : queues
```

`event.seq` は局所的な挿入順。外部参照に使うIDと別。episodeは一意なグループIDだけを持ち、専用表を置かない。根の内容はevent、命題のキーはclaim、人格の集計はprojection。派生した文章は必ずeventとedgeを持つ。FTSは`rowid=seq` の再作成可能な索引。失効台帳は親を削除しても残すのでFKを置かない。

## 2　DDLの最小構成

```sql
PRAGMA foreign_keys=ON;
PRAGMA journal_mode=WAL;
PRAGMA synchronous=FULL;
PRAGMA temp_store=MEMORY;

CREATE TABLE control(
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 profile BLOB NOT NULL UNIQUE CHECK(length(profile)=16),
 epoch INTEGER NOT NULL CHECK(epoch>=1),
 policy_v INTEGER NOT NULL, rules_v INTEGER NOT NULL, index_v INTEGER NOT NULL,
 mode TEXT NOT NULL CHECK(mode IN ('ready','blocked','recovering'))
) STRICT;
CREATE TABLE scope(
 id BLOB PRIMARY KEY CHECK(length(id)=16),
 acl BLOB NOT NULL, audience_v INTEGER NOT NULL, rev INTEGER NOT NULL,
 blocked INTEGER NOT NULL CHECK(blocked IN(0,1))
) STRICT;
CREATE TABLE receipt(
 op BLOB PRIMARY KEY CHECK(length(op)=16), scope BLOB NOT NULL REFERENCES scope(id),
 digest BLOB, epoch INTEGER NOT NULL, at INTEGER NOT NULL,
 stage TEXT NOT NULL CHECK(stage IN ('accepted','finished','revoked')),
 UNIQUE(scope,op)
) STRICT;
CREATE TABLE entity(
 scope BLOB NOT NULL REFERENCES scope(id), id BLOB NOT NULL CHECK(length(id)=16),
 class INTEGER NOT NULL, label BLOB NOT NULL, PRIMARY KEY(scope,id)
) STRICT;
CREATE TABLE event(
 seq INTEGER PRIMARY KEY AUTOINCREMENT,
 id BLOB UNIQUE NOT NULL CHECK(length(id)=16),
 scope BLOB NOT NULL REFERENCES scope(id), op BLOB NOT NULL,
 source BLOB NOT NULL, part INTEGER NOT NULL CHECK(part>=0),
 episode BLOB NOT NULL CHECK(length(episode)=16),
 origin TEXT NOT NULL CHECK(origin IN
 ('USER','NEMU','NELKA','SIMULATION','OBSERVATION','INFERENCE','AI_GENERATED','CANON','LEGACY')),
 kind TEXT NOT NULL CHECK(kind IN ('root','report','claim','hypothesis','summary','decision','plan')),
 at INTEGER NOT NULL, recorded INTEGER NOT NULL, payload BLOB NOT NULL,
 validity TEXT NOT NULL CHECK(validity IN('active','disputed','invalid')),
 pinned INTEGER NOT NULL CHECK(pinned IN(0,1)),
 retention INTEGER NOT NULL CHECK(retention BETWEEN 0 AND 2),
 review_at INTEGER, UNIQUE(scope,source,part), UNIQUE(scope,id),
 FOREIGN KEY(scope,op) REFERENCES receipt(scope,op)
) STRICT;
CREATE INDEX event_time ON event(scope,at DESC,seq DESC);
CREATE INDEX event_case ON event(scope,episode,seq);
CREATE INDEX review_due ON event(scope,review_at,seq)
 WHERE pinned=0 AND validity='active';
CREATE TABLE claim(
 id BLOB PRIMARY KEY, scope BLOB NOT NULL, k BLOB NOT NULL,
 subj BLOB NOT NULL, pred INTEGER NOT NULL, obj BLOB NOT NULL, cond BLOB NOT NULL,
 sign INTEGER NOT NULL CHECK(sign IN(-1,0,1)), modality INTEGER NOT NULL,
 certainty INTEGER NOT NULL CHECK(certainty BETWEEN 0 AND 1000),
 starts INTEGER NOT NULL, ends INTEGER, closed_seq INTEGER,
 CHECK(ends IS NULL OR starts<ends),
 FOREIGN KEY(scope,id) REFERENCES event(scope,id) ON DELETE CASCADE
) STRICT;
CREATE INDEX fact_key ON claim(scope,k,starts DESC,id);
CREATE INDEX by_actor ON claim(scope,subj,pred,obj,starts);
CREATE TABLE period_version(
 id BLOB NOT NULL REFERENCES claim(id) ON DELETE CASCADE,
 known_seq INTEGER NOT NULL, starts INTEGER NOT NULL, ends INTEGER,
 seal BLOB NOT NULL, PRIMARY KEY(id,known_seq),
 CHECK(ends IS NULL OR starts<ends)
) STRICT;
CREATE TABLE edge(
 parent BLOB NOT NULL REFERENCES event(id) ON DELETE RESTRICT,
 child BLOB NOT NULL REFERENCES event(id) ON DELETE CASCADE,
 bundle INTEGER NOT NULL CHECK(bundle>=0), role INTEGER NOT NULL,
 PRIMARY KEY(parent,child,bundle,role), CHECK(parent<>child)
) STRICT;
CREATE INDEX proofs ON edge(child,bundle,parent);
CREATE TABLE projection(
 scope BLOB NOT NULL REFERENCES scope(id), k BLOB NOT NULL, v INTEGER NOT NULL,
 cursor INTEGER NOT NULL, dirty_from INTEGER, epoch INTEGER NOT NULL,
 value BLOB, PRIMARY KEY(scope,k)
) STRICT;
CREATE TABLE contribution(
 scope BLOB NOT NULL, k BLOB NOT NULL, cause BLOB NOT NULL,
 vote BLOB NOT NULL, at INTEGER NOT NULL, effect BLOB NOT NULL,
 PRIMARY KEY(scope,k,vote),
 FOREIGN KEY(scope,k) REFERENCES projection(scope,k) ON DELETE CASCADE,
 FOREIGN KEY(scope,cause) REFERENCES event(scope,id) ON DELETE RESTRICT
) STRICT;
CREATE INDEX by_cause ON contribution(cause,scope,k);
CREATE INDEX replay ON contribution(scope,k,at,vote);
CREATE TABLE usage_count(
 id BLOB PRIMARY KEY REFERENCES event(id) ON DELETE CASCADE,
 hits INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0,
 days INTEGER NOT NULL DEFAULT 0, last_day INTEGER
) STRICT;
CREATE TABLE citation(
 display BLOB NOT NULL, id BLOB NOT NULL REFERENCES event(id) ON DELETE CASCADE,
 purpose INTEGER NOT NULL, epoch INTEGER NOT NULL, shown INTEGER NOT NULL CHECK(shown IN(0,1)),
 PRIMARY KEY(display,id,purpose)
) STRICT;
CREATE TABLE intention(
 id BLOB PRIMARY KEY REFERENCES event(id) ON DELETE CASCADE,
 due INTEGER NOT NULL, expires INTEGER NOT NULL, stage TEXT NOT NULL,
 lease BLOB, CHECK(due<expires),
 CHECK(stage IN ('waiting','claimed','shown','cancelled','expired','uncertain'))
) STRICT;
CREATE INDEX intent_due ON intention(stage,due);
CREATE TABLE job(
 scope BLOB NOT NULL REFERENCES scope(id), kind TEXT NOT NULL, k BLOB NOT NULL,
 epoch INTEGER NOT NULL, cursor INTEGER NOT NULL, cutoff INTEGER NOT NULL,
 payload BLOB, PRIMARY KEY(scope,kind,k)
) STRICT;
CREATE TABLE tombstone(
 token BLOB PRIMARY KEY, epoch INTEGER NOT NULL, reason INTEGER NOT NULL
) STRICT;
CREATE INDEX tomb_epoch ON tombstone(epoch);
CREATE VIRTUAL TABLE terms USING fts5(
 grams, tokenize='ascii',content='',contentless_delete=1,detail=none
);
```

### 列と符号化規則

|格納群|フィールド契約|
|---|---|
|control、scope|profileは鍵と結び付く不透明ID。epochは全体失効世代、revは室内の意味変更番号。検索のヒットだけではrevを増やさない。aclは暗号化したroom、observer、読者、目的、発行版。audience_v変更でリースを全廃。mode / blocked は公開の可否|
|receipt|opは受付ID。digestは室別鍵による入力MAC、epochは受付時、atは記録時。T1 accepted、T2 finished。取消後はdigestをNULLにしrevoked。再送に古い内容を返さない|
|entity|classは人物・対象・案件等。labelに暗号化表示名と確認済みの別名根を格納。無関係な別室とIDを共有しない。最後の参照の撤回で孤立した名前も消去|
|event|sourceは室限定の発生源MAC。partは同じ原入力内で安定した節・命題・役割の通番。根と命題に別番号を予約。at、recordedは発生と記録。originは経路、kindは役割。retentionは通常0、低優先1、休眠2。review_atは次回判定。表示履歴は残存するroot/report/decisionの投影|
|payload|版付き認証暗号で、節本文・原位置・speaker・subject・predicate・object・participants・context・時間精度・適用期間・極性・発話態度・確度・抽出経路・規則版を格納。節の独立暗号化を必須とし、同じ発話の他対象を含めない。claimの索引列と不一致なら閉鎖|
|claim|kは意味キーのMAC。subj/obj/condは範囲別識別タグ、predは版付き述語コード。対象が不要な述語のみ専用の空タグ。signは負/不明/正、modalityはMEMORY記載順に0始まり。starts/endsは適用期間。closed_seqは終了を記録した順序、根を消しても本文を含まない閉鎖境界を保持。更新時にpayloadの期間も同時に再封印|
|period_version|有効期間を「認識した順」に保存する。最初の行は命題のseq、変更時は変更イベントのseq。sealは対象IDと期間・順序に対する認証タグ。claim側の期間は最新版を高速に読む投影。誤認として無効化された版は以後の照会対象から外す|
|edge|親→子。bundle内は全根必要、異なるbundleは代替証拠。roleは申告・参加・結果・制限・表現等。子seqが親より大きいことを挿入時に検証。別範囲の辺は共有許可契約が整うまでは禁止|
|projection / contribution|kは人格成分等の範囲別キー、vは規則版。cursorは反映済みseq、dirty_fromは最古の再生対象時刻、valueは暗号文。causeは証拠束を持つ判断イベントか単独根、voteは独立案件と役割のMAC、effectは暗号化した差分。取消で先に差分を外す|
|usage_count / citation|hitsは検索露出、usedは表示採用、daysは利用日数、last_dayは最終日。displayは画面へ発行する表示単位、purposeは検索と利用を区別。shownの0→1の更新成功時だけ加算。使用済表示票は期限後整理し、期限外受領を拒否|
|intention / job|due、expiresは有効区間。leaseは起動世代・期限・確保ID。jobは保守種別・影響キー・世代・走査位置・打切り位置、payloadは暗号化した再開情報。途中で増えた行は次の処理へ|
|tombstone / terms|tokenは削除IDと再取り込み防止用の元参照の各MAC、reasonは取消種別。生本文を残さない。gramsは室・分割版ごとのHMAC先頭128ビットの小文字hexを空白区切り、同一語は1件。位置と頻度は本文から再計算|

**重要な補足**　対象名・本文をSQLの検索キーにしない。構造化索引も照合後に本体を復号し、元の値と比較する。日付、種類、出現頻度、関連構造は平文メタデータとして残る。鍵管理・改ざん境界は [PERFORMANCE](PERFORMANCE.md)。意図の期日検索は必ずeventと室で照合する。FTS5の利用可否は将来の起動前確認が必要。

## 3　操作単位と競合

```text
BEGIN IMMEDIATE
  control、scope、期待epoch/rev、確認票、禁止印を再確認
  receipt既存なら同一digest・同じ段階だけ再利用。異なる入力はConflict
  T1は入力を一度分類してpart番号を固定し、不変の受付に結び付ける
  検証済み根を作成 → claim/edge → 索引 → 影響キー/投影 → 受付段階を更新
  T2は既存受付と同じturnだけ。新しいpart範囲で一度だけ追加
  scope.revを条件付き更新し、変更数が1でなければROLLBACK
COMMIT
```

例として2対象の同時申告は1つのopに節0と1、各節に根と命題の別partを割り当てる。通番は受付時に割り当て、解析器変更後に再採番しない。同じ種類の複数対象を禁止する一意制約を持たせない。新しい意味キーの作成では同じscopeとkだけを読み、開始時刻が同じ変更はゼロ長区間を作らず失効と再発行にする。

```sql
SELECT e.id,e.payload,c.sign,c.certainty
FROM claim c JOIN event e ON e.id=c.id AND e.scope=c.scope
JOIN scope s ON s.id=e.scope
WHERE c.scope=:allowed AND c.k=:key AND c.starts<=:at
  AND (c.ends IS NULL OR c.ends>:at)
  AND s.blocked=0 AND s.rev=:rev AND e.validity='active'
ORDER BY c.starts DESC,e.seq DESC LIMIT :budget;
```

この例は現在の認識で過去を含む有効時点を引く一次選別。記録当時の照会では現在のstarts/ends条件を使わず、`e.seq<=s_asof` と `known_seq<=s_asof` を満たす最後のperiod_versionの区間に対して時刻を判定する。期間改訂を複数回行った場合にも対応する。期間誤認の訂正では誤った版を除外し、訂正時点以前に有効な版がなければ未確定。失効・削除・権限縮小はas-ofでも無視しない。付与してよい証拠かはRustで再検証する。

## 4　削除・復元と上限

- 親の削除前に逆参照を列挙し、代替束のある子は残存根から新IDへ再計算。旧本文は再利用しない。子から親の順に無効な差分・辺・FTS行・eventを削除。`ON DELETE CASCADE` だけでは影響伝播を表せない。影響する画面、共有先、会話断片、別名、使用履歴も対象。
- 多量の子を持つ親は室を先に閉鎖し、作業位置を保存。再開時にepochが進んでいれば安全側へ統合してやり直す。ジョブ用cursorはseqだけで足りない場合、payloadに最終複合キーを保持。失効を確認できない状態は読出不可。
- 通常の索引変更は差分。新しいtermsを小分けに作る間は新規行と取消を両索引へ反映する。正本は常にeventの一つ。公開前に件数だけでなく対象ID、タグ、復号、孤立辺、禁止印を照合。FTSの機能不足は構造化キーのみと明示。
- SQLiteの表構造だけでは証拠の適格性、部分削除、鍵の消去、ACLを保証しない。DDLの実行、クラッシュ注入、サイズとプラン検証は未実施。

## 5　正本の補足契約

- **命題の一意性**　意味の同一性と出来事の一意性は別。Kが同じ別日の発言を重複とみなさない。`source` は安定した入力起点、`part` は受理時に決める節番号×16＋役割番号。役割0は発話節、1はその主命題、2〜14は補助、15は予約。1節に独立命題が複数なら先に分割する。T2は同一節の新しい根を増やせない。1つの入力は最大64節、超過は本人に分割を求める。
- **再現可能なID**　opは試行ごとではなくユーザー操作ごとに一つ。event.idは初回の取引で乱数生成、受付・source・partで既存IDを解決する。再起動後に同じ元操作から別IDを発行しない。部分削除後は対応する元のreceipt全体をrevokedにして再配送を止める。残存節は自身のeventと根で独立して読める。検索・表示などの短期操作は短命な表示票だけで重複を防ぎ、失効後に新たな同一表示として受け付けない。
- **定義の所有者**　永続列のclaimは派生なので根への辺を必須とする。eventのpayloadは機微な論理値、索引は認証済み原文の派生。解釈の確定前はevent.kind=rootで「その節を言った」以外に使用しない。条件が変わっても、暗号鍵や語彙版だけの変更で人格の根を再発行しない。
- **室と人物**　室内の行為者、発話者、観察者は別ID。複数キャラが同じ公開事象を受け取るときは、同じ物理起点を各視点で参照し、同一の視点・役割では二重に集計しない。個室の影響は共有の生活状態へ逆流させない。相互の根を必要とする室間共有は初版では拒否する。
- **時刻と競合**　同じ時刻の順序は `(at, seq, id)`。失効操作は全体epoch、通常の意味変更は当該scope.revのみ増やす。無関係な室の投影は根を再照合して新しいepochへ再封印できる。拒否印を先に照合する処理を省かない。書込みに競合があれば開始前に限り20・80・320 msの最大3回、期限が短い処理は先にBUSYを返す。処理途中の部分再実行は禁止。

## 端末限定開発版での物理保存（2026-12-16）

現行の開発DBは schema.sql と schema-v2〜v6.sql。新しいアプリ専用領域に限り、Store::open_durable が管理する。V2の最終設計と開発用スキーマは異なる。運用手順は [MIGRATION](MIGRATION.md) 5節。

|管理ファイル|意味・失敗時の扱い|
|---|---|
|owner.lock|Windows の共有禁止ハンドル。存在だけで稼働判定せず、ハンドル取得失敗なら二重起動を拒否|
|key.dpapi / v2.profile|Windowsユーザーで保護した鍵、選択保存プロファイルの識別。既存領域での鍵再発行を拒否|
|active.ref|認証暗号化した現用ファイル名。通常は memory.db、復旧後は recovered-乱数.db。欠落で空DBを作らない|
|restore.guard|現在のepochに対するMAC。pendingは暗号化した削除元の室とID、switchは好み等の差替え前世代。本文を記録しない|
|snapshot.ref|スロット番号・失効世代・バックアップ全体のHMACを認証暗号化。指定外のスロットを自動採用しない|
|backup-0.db / backup-1.db|SQLiteバックアップをステージで作り、検査後に交互に公開。認証対象を単一ファイルに固定。旧スロットは次の更新まで残り得る|

- SQLite WAL と synchronous=FULL。失効対象の削除直前にガードを置換し、コミット後に墓標・原本の不在と世代を照合して確定する。中断時、開始世代なら削除意図だけを再生、終了世代なら検査だけ行う。意図に含まれない追加入力・訂正メッセージは復元しない。希望の差替えはSQLiteのコミット結果に従う。未完了のままバックアップから起動しない。
- 初回の正常応答、失効世代変更、64回のrevision更新、変更があり前回から6時間経過した操作時、変更ありの正常終了、手動更新が契機。別の常駐タイマーはなし。自動更新の失敗後は同一世代で5分間連続試行を避け、手動と終了時は再試行できる。
- SQLite APIで取得したコピー上で整合性、外部キー、本文の復号と認証、投影、会話、索引行、FTSを確認し、検査後のファイル全体のHMACを算出。自動保全では重い検査を既存のワーカープールに移す。検査終了後に現用の失効世代と直近の公開状態を再照合し、古い作業を破棄する。旧版からのスキーマ移行前にはコピーとSQL整合性を検証。移行一式をトランザクションで実行し、未知の版は拒否する。
- 全件検証・コピーは O(N)。自動保全で正本をロックするのは主にコピー作成と結果公開。手動・終了時・旧コピー検査中の失効は同期保全で待ち得る。検査失敗は後続操作で画面に通知する。作業中のコピーは通常の解放時に破棄するが、強制終了時のステージ・失敗した復旧候補・退避DBの自動消去は未実装。同一ディスクの障害、OSのアカウント喪失、電断によるファイル名更新の耐久性は保証しない。初回作成が中断し識別ファイルが不足する場合も初期化せず停止する。
