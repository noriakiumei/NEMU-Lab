# V2の作業規則

## いま有効な規則（2026-12-17 以降）

リポジトリ直下の [`AGENTS.md`](../../AGENTS.md) が元の規則。ここには、このフォルダの文書を直すときの決まりだけを書く。ぶつかったら直下の `AGENTS.md` が勝つ。NEMU-Lab に移る前の規則は 2026-12-17 に消した（Git の履歴にある）。

1. 正本にだけ定義を書く。ほかの文書からは相対リンクと ID（R・N・A・P・V2-・RV-・D）で指す。パスはリポジトリの中の相対パスで書き、PC ごとの絶対パスを書かない。
2. `PROGRESS`・`DEBUG_LOG`・`KNOWN_ISSUES`・`IMPROVEMENTS`・`IMPLEMENTATION_STATUS` は 2026-12-17 までの記録。新しく足さない。仕様の文書は、変わったところを書き換える。
3. 判断の根拠を **資料記載 / ソース確認 / 実測 / 仮定 / 提案 / 未確認** に分ける。前の版の合格を、新しい版の合格として書き写さない。模擬の確認と実機・実AIの確認を分ける。
4. 認証情報、個人情報、実際の会話、実AI試験の生データ、個人の DB を書かない。

### どの文書に書くか

|変わったこと|書くところ|
|---|---|
|作業をした（毎回）|[`docs/records/`](../records/README.md) に 1 ファイル|
|測定の結果|[PERFORMANCE](PERFORMANCE.md)|
|不具合・確かめていない改善の案|NEMU-Lab の Issue（`領域:人格・記憶`）|
|方式の選択|[DECISIONS](DECISIONS.md)（リポジトリ全体に関わるものは `docs/decisions/`）|
|要件・合格条件・構成|[REQUIREMENTS](REQUIREMENTS.md)、[ACCEPTANCE](ACCEPTANCE.md)、[ARCHITECTURE](ARCHITECTURE.md)、[TRACEABILITY](TRACEABILITY.md)|
|起動・移行・復旧の手順|[MIGRATION](MIGRATION.md)|
