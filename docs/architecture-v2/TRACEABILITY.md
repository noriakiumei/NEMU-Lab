# 要件から根拠までの追跡表

**目的・責任**　現状の証拠とV2の提案を混ぜない。入力は旧版の設計、ソース、過去のログ。出力は `根拠 → 課題 → 要件 → 正本 → 試験` の対応。R01〜R11、A01〜A20。読み方は、気になる動作の発生経路を特定し、同じ版の証拠だけを合否に使う。

## 調査の境界

2026-12-15。パスの基準を `pre-06/app/src-tauri/` とする。HEAD は `feature/local-memory-lab` の `654a46534824d5a08bf3eaaab9a294d113e27dfa`。**作業ツリーにはこのコミット以降の未確定変更がある**。HEADだけでは試作を再現できない。通常版・試作ソース・ビルド済み試作・V2は別物。

|資料|確認範囲|証拠としての扱い|
|---|---|---|
|NEMU-Personality-Memory-Design(1).md|会話に保持されたレビュー版1.0の本文、全22章|旧仕様。係数、研究引用、目標を実測扱いしない|
|NEMU-Personality-Proposal(1).md、NEMU-Personality-Research.pdf、NEMU-memory-guide_12_14.pdf|旧設計02.1、13、22の参照記述のみ。今回ローカル原本未確認|二次情報。外部取得・論文照合なし|
|docs/memory-lab.md、docs/memory-lab-verification.md、試作のtestsとexamples|前作業の保持本文、現存ログ・実装の該当箇所と照合|動作条件を限定する|
|試験記録|既存の合成データのログと利用者報告|実DB・失敗時のDB・鍵は開かず、試験再実行なし|

### 現行経路

|入口|処理と保存先|確認できたこと / 限界|
|---|---|---|
|通常起動|`src/main.rs` → `src/lib.rs::run` → `memory::init`。`chat/mod.rs::chat_send`、`room.rs`、`history.rs` → 頭脳と `memory::serve` → `memory/mod.rs` の search/get/write/edit|Markdownと会話履歴、起動時文脈、想起、Dreaming、ファイル同期の経路。個人チャットとグループの会話切替と記憶所有者は別概念。試作SQLiteへの全面切替はない|
|隔離した本体画面|`nemu.exe --memory-profile` → `src/memory_lab.rs::run_integrated`。`app/src/memory-chat.ts` が chat.ts、house.ts を接続 → memory_lab IPC → Lab::execute|同じ画面部品を利用。LocalRules と試作Storeを使用。通常の外部頭脳・認証・同期の合格を意味しない|
|単独試作|`src/lab_main.rs`、memory-lab.ts または標準入出力ドライバ → 同じ Lab::execute|画面・ドライバ・コアを分離して記録する|
|箱庭|`src/life/sim.rs::State::advance`、`life/nelka.rs`。試作は `advance_world` → `personality.rs::commit_life`|既存時計と欲求を再利用。日記の文章に複数人物が現れる。発生源だけでは主語が決まらない|
|試作の正本|`experience/src/schema.sql` と schema-v2〜v4.sql、lib.rs、keys.rs、db.rs、session.rs|SQLiteの内部スキーマ番号4と本設計の名称V2を区別。暗号化本文、出典、証拠辺、失効、FTS、表示確定が存在|

### 版を区別した検証記録

|区分|記録|解釈|
|---|---|---|
|過去に実装・検証|利用者報告で単独画面と本体隔離画面の再起動・IPC成功。初回2024 ms、再開33 ms、両方の終了警告0|その実行に限る。1412の恒久解消は判定不能|
|過去のコア|`%TEMP%/nemu-lab-1215/upkeep-unit.log` の完走、旧検証書の45件。cohort-unit.log は追加の100体試験を含み sync 開始で記録終了|後者全体を合格に数えない。実AI・主観評価は未確認|
|再現した不具合の記録|`%TEMP%/NEMU-local-check/result-d103f874-d6ad-4622-8748-faeb70176ecf.txt`。型・Vite・Rust合格後 driver exit 1。EXE SHA256先頭 `119a559f2563`|同ビルドの80件計測は [PERFORMANCE](PERFORMANCE.md)。実機報告はUSERのpref_likeとSIMのdiary。元の事象は誤検索であり、誤削除の発生証拠ではない|
|実装済み・版未検証|直近の japanese.rs、tests/japanese.rs、app/src/memory-search-probe.ts とドライバ・画面の変更|語境界とID確認の追加をソースで確認。これらを含む再ビルド・合格記録は未確認|
|部分実装|自由文、他者帰属、目標、内省、復旧、模擬同期、モデル差替え|下表の範囲で再利用を検討|
|未実装|V2の意味キー、証拠単位の分割、検証付き抽出契約、世代連動の全体移行|V2合格は0件。今回の作業範囲は設計のみ|

**例外・性能**　版の紐付け不能な数値は比較に使わない。公開・私用の領域は探索せず、再調査は該当モジュールとログ断片に限る。旧原本と実機環境の差分は未解決。

## 原因と変更方針

行番号は調査時点、`E/` は `experience/src/`。リスクは実際の障害と分けて記す。

|課題|判断と根拠|V2で変える境界|要件 / 試験|
|---|---|---|---|
|P01|確認。E/lib.rs:341以降 handle は特定の発言と接尾辞で分岐。未知は note になり得る|発言→構造候補→採否。固定台詞は例示用に限定|R01,R02 / A01,A20|
|P02|旧EXEで確認。「プリンが好き」USER 69ad23a4…と「宿題のプリント」SIM ffff6f4a…は別ID。前者の削除後、利用者のコピー試験で他255件不変。新ソースの解消は未確認|字句候補と意味の認定を分離。対象IDで削除|R06,R09 / A02,A12|
|P03|実装あり、拡張性に懸念。E/japanese.rs:47,207,242 の構成語一覧と3段分割・別名分岐は語彙依存。未登録複合語の取りこぼし率は未測定|辞書を任意の境界情報に限定。未知を保留し探索は残す|R01,R06 / A03,A20|
|P04|構造上の問題。E/lib.rs:171–172,386–398 と schema-v2.sql。新しい好みが同室の既存好み全体を閉じる。現状はプリン例中心で異なる好みの消失は実証なし|主体・属性・対象・条件・範囲・有効期間で競合を判定|R05 / A04,A05|
|P05|部分対応。かな・幅・少数の言い換えは扱う。主語省略、冗談、引用が重なる自由文全般の裏付けはない|出典と発話態度を分け、曖昧なら未確定|R01,R11 / A01,A08|
|P06|部分対応。E/search.rs:98 は自然想起を USER に制限、E/lifecycle.rs:77 は上位の発言を引用。ユーザーの伝聞も USER なので、主体の事実とは限らない|用途別ゲート。日記の探索と本人の申告を区別|R04,R06 / A06–A09|
|P07|リスク確認。examples/quality.rs は1日範囲の定型8群、画面は固定シードと台詞。正解IDを先に固定する点は有用|別筆者の封印集合、未知語・対照例。業務ロジックから試験IDを排除|R01,R07 / A17,A20|
|P08|E/provider.rs:56,96 は行為決定後に候補台詞を選ぶ。保護は良いが自由文の検証経路がない|抽出・生成を提案APIに限定。事実化はローカル|R11 / A08,A19|
|P09|負荷上限は一部のみ。E/lib.rs:231 は部屋のstateを消去。personality.rs:319 は256行ずつ最後までループ。1ページの上限は1処理の上限にならない|影響キー別の汚染印、再開位置、期限と応答分離|R07,R09 / A11,A16|
|P10|一部解決。LocalRules と保存先は分離済み。通常の頭脳セッションと隔離版では経路が違い、実モデル変更は未実証|モデル非依存のID・状態・再生規則。モデル別に短命な能力を発行|R10 / A13–A15|
|P11|追加。schema.sql の UNIQUE(room,source,kind) では1発言で同種の複数の好みを表しにくい。dialogue は発話単位であり一部だけ忘れると残部を扱いづらい|独立した節のID、複合文の再表示は残存節だけ|R02,R09 / A04,A12|
|P12|追加。E/maintenance.rs:26 はSQLite外の restore.guard を更新。DBとの同時確定はできず、中断時に復旧が止まり得る。両方の古いコピーが戻る脅威もある|外部失効台帳を先に永続化して再開可能に。古い一式の復元を禁止|R09,R10 / A12,A13|
|P13|追加。E/search.rs:105 は新しいrowid順の制限後に本文を再検査。新しい類似語の集中で古い正解が候補外になり得る|意味キーの予約枠、期間検索と打切り表示。該当なしと区別|R06 / A02,A16|
|P14|追加。`src/memory_lab.rs::advance_world` は長い空白を直近48時間へ制限。未計算期間の出来事は存在しない|時計の空白を明示。日記を推測で埋めない|R08 / A13,A17|

### 故障を分ける例

「おやつ」→下位語「プリン」→二文字列「プリ」「リン」。どちらも「プリント」にある。索引の役割は候補を落としすぎないこと。旧経路では部分一致が最終判定まで残った。さらに旧試験の「先頭を忘れる」は順位を本人確認に流用していた。別々に防止する必要がある。食べたことが本当でも、食べた人や本人の好みは別の命題である。

## 要件 → 正本 → 判定

対応先は将来の実装責務。V2で実装済みという意味はない。判定値、条件、入力、反例は [ACCEPTANCE](ACCEPTANCE.md) の同じ試験IDだけを参照する。複数試験への対応は一つでも不適合なら要件合格を保留する。

|ID|定義の正本|担当する境界|主要なデータ|判定ID|
|---|---|---|---|---|
|R01|[節の分割・候補の確定条件](RETRIEVAL.md)|interpret / admit|Frameと原文位置|A01–03,A08,A20|
|R02|[Event v1 と独立単位](MEMORY.md)|ledger|event, receipt, edge|A04,A09–13|
|R03|[用途別の記憶と寿命](MEMORY.md)|projection / maintenance|event, projection, intention|A05,A09,A11–13,A17|
|R04|[権限と出典の境界](ARCHITECTURE.md)|scope / life_bridge|scope, Provenance, edge|A06–09,A19|
|R05|[意味キーと時間](MEMORY.md)|claim resolver|claim, event.validity|A04,A05,A10–12|
|R06|[目的別の7段階](RETRIEVAL.md)|retrieval / admission|terms, claim, citation|A02,A03,A05–09,A12,A16|
|R07|[時間尺度と行為選択](PERSONALITY.md)|projection / policy|contribution, projection|A09–11,A13,A17–19|
|R08|[自律生活と目標](PERSONALITY.md)|life_bridge / goals|intention, effect, life::State|A06,A07,A13,A15–18|
|R09|[再固定と失効](MEMORY.md)|ledger / recovery|edge, tombstone, job, Fence|A09–13,A16|
|R10|[モデル非依存の応答](AI_INTERFACE.md)|provider / session|turn, Lease, Expected|A13–15,A19|
|R11|[提案と採用の境界](AI_INTERFACE.md)|validator / policy|Frame, ModelOutput, evidence_ids|A01,A08,A14,A15,A19,A20|
|N01|[閲覧目的と最小権限](ARCHITECTURE.md)|gateway|scope, Lease|A06,A07,A12,A19|
|N02|[取引と失効](DATABASE.md)|writer / recovery|receipt, epoch, Fence|A08–13|
|N03|[キャラクターの体験](VISION.md)|presentation|ActPlan, 盲検評価|A17,A18,A20|
|N04|[未知と保留](RETRIEVAL.md)|interpret|admission, 要確認理由|A01,A14,A15,A20|
|N05|[資源上限と測定](PERFORMANCE.md)|maintenance|job, 資源標本|A16|
|N06|[互換と切替](MIGRATION.md)|adapters|manifest, 版, 失効世代|A10,A13,A14,A20|

## 旧詳細設計22章の継承先

|旧章|扱い|V2での参照先|
|---|---|---|
|01 概要|端末主体の経験、訂正可能性を維持|[VISION](VISION.md)|
|02 現行分析|通常版、試作、旧EXE、未検証差分を分離|本書の調査表|
|03 人格モデル|固定核と可変傾向。相手の心理診断は行わない|[PERSONALITY](PERSONALITY.md)|
|04 全体構成|入力受理と出力採用を別段階にする|[ARCHITECTURE](ARCHITECTURE.md)|
|05 人格形成|発生根と再生順を追加|[PERSONALITY](PERSONALITY.md)|
|06 記憶と出典|話者、主体と発生経路を独立化|[MEMORY](MEMORY.md)|
|07 欲求|時計を共用。気分と行動への補正を分ける|[PERSONALITY](PERSONALITY.md)|
|08 ER図|単一のitemから節と根拠束へ|[DATABASE](DATABASE.md)|
|09 表と索引|同種複数命題と時間索引を追加|[DATABASE](DATABASE.md)|
|10 API|端末の所有権とモデル提案を分割|[AI_INTERFACE](AI_INTERFACE.md)|
|11 計算|支持度は継承、保持と採用を分離|[PERSONALITY](PERSONALITY.md)、[RETRIEVAL](RETRIEVAL.md)|
|12 AI文脈|別名、短い根、遅延出力棄却|[AI_INTERFACE](AI_INTERFACE.md)|
|13 比較|同時抽出、軽量境界、現行維持を再評価|[DECISIONS](DECISIONS.md)|
|14 容量|100万件、復旧費、削除印、短命な処理費を追加|[PERFORMANCE](PERFORMANCE.md)|
|15 移行|凍結・単一切替・拒否条件|[MIGRATION](MIGRATION.md)|
|16 復旧|失効処理途中の再開を追加|[MIGRATION](MIGRATION.md)|
|17 保護|非言語の漏洩、旧台帳の巻き戻しも対象|[ARCHITECTURE](ARCHITECTURE.md)、[PERFORMANCE](PERFORMANCE.md)|
|18 評価|封印集合、保留の採点、模擬と実モデルの区別|[ACCEPTANCE](ACCEPTANCE.md)|
|19 具体例|8日間の独立根と撤回、半年・1年の対照|[PERSONALITY](PERSONALITY.md)、[ACCEPTANCE](ACCEPTANCE.md)|
|20 順序|最初に複数対象と部分削除を通す|[MIGRATION](MIGRATION.md)|
|21 人の判断|容量、原文、鍵、接続の条件|[README](README.md)|
|22 参考資料|旧文献情報のみ。新たな外部照会・有効性追認なし|[DECISIONS](DECISIONS.md)、本書の調査範囲|
