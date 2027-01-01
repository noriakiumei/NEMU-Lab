// 受け入れ試験の場面（run.mjs が動かす）。A は Claude の PC、B は Codex の PC の代わり（別々の clone）。
// S01〜S13 は INF-007 の必須の場面、X01〜X10 は追加の試験。t(確かめること, 合否, 違ったときに見るもの)
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { advanceMain, bare, bash, box, change, claim, cli, cliAsync, comments, commit, fillRecord, git, hook, issue, judge, mergeOnGitHub, node, on, pull, push, read, recordPath, refs, sameAsMap, setIssues, sh, top, tree, write } from "./run.mjs";

// 記録の置き場所は、動かした日の年（JST。records.mjs と同じ）
const YEAR = new Date(Date.now() + 9 * 36e5).getUTCFullYear();

const DAY = 864e5, OLD_TOOL = "83ee931"; // 予約に世代と所有者（#35）が入る前の版
const DONE = { state: "CLOSED", stateReason: "COMPLETED" }, REOPENED = { state: "OPEN", stateReason: "REOPENED" };
const MESSAGES = "app/src-tauri/src/messages.rs", PERSONA = "app/src-tauri/src/chat/nemu-character.md";
const append = (cwd, f, text) => write(cwd, f, `${read(cwd, f)}\n${text}\n`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export const cases = {
  S01: ["小さな誤字修正：Issue なしの軽い経路", (t, { A }) => {
    const before = refs().length, r = cli(A, ["start", "--slug", "typo-fix"]), w = tree(A, "chore/typo-fix");
    t("Issue なしで作業場所ができる", r.code === 0 && existsSync(w), r.text);
    t("予約も Issue のコメントも作らない", refs().length === before && !comments().length);
    append(w, "docs/setup.md", "誤字を直した。");
    commit(w, "誤字を直す");
    const c = cli(w, ["record", "--check"]);
    t("文書だけなら、記録がなくても検査を通る", c.code === 0, c.text);
    const list = cli(w, ["test", "--list"]).text;
    t("選ばれるのは軽いチェックだけ", /動かすもの：軽いチェック\s*$/.test(list), list);
    t("push のフックも通す", bash(w, "git push -u origin chore/typo-fix").code === 0);
    write(w, "app/src/chat.ts", "export const a = 1; // 誤字\n");
    commit(w, "コメントの誤字を直す\n\n開発記録：不要（誤字だけ）");
    t("コードの誤字は、理由付きの「不要」で通る", cli(w, ["record", "--check"]).code === 0);
    write(w, "app/src/chat.ts", "export const a = 2;\n");
    commit(w, "値を変える");
    t("あとから足した本物の変更までは免除しない", cli(w, ["record", "--check"]).code === 1);
  }],

  S02: ["通常の機能追加：Issue・条件・記録・試験・PR の対応", (t, { A }) => {
    setIssues(issue(101, { body: "## 変更予定の場所\n\n`app/src/chat.ts`\n\n## 完了条件\n\n- [ ] 動く" }));
    const r = cli(A, ["start", "101", "--ai", "claude"]), w = tree(A, "feature/101");
    t("着手で、予約・ブランチ・worktree・コメントがそろう", r.code === 0 && claim(101)?.state === "active" && existsSync(w) && comments().some((c) => c.n === 101 && /着手：claude/.test(c.body)), r.text);
    t("変更予定の場所が予約に入る", claim(101)?.scope?.includes("app/src/chat.ts"), JSON.stringify(claim(101)));
    write(w, "app/src/chat.ts", "export const a = 3;\n");
    commit(w, "機能を足す (#101)");
    const stop = bash(w, "git push -u origin feature/101");
    t("記録がないと push を止める", stop.code === 2 && /開発記録がない/.test(stop.text), stop.text);
    const rec = recordPath(cli(w, ["record", "chat-a", "--ai", "claude"]));
    t("記録のひな形に、作業キー・Issue・ブランチが入る", rec && /作業キー：issue-101[\s\S]*Issue：#101[\s\S]*feature\/101/.test(read(w, rec)), rec);
    commit(w, "記録のひな形");
    t("中身が空の記録では通さない", bash(w, "git push").code === 2);
    fillRecord(w, rec);
    const sha = commit(w, "記録を書く");
    push(w);
    t("中身を書けば通る", bash(w, "git push").code === 0);
    pull(1, ["app/src/chat.ts", rec], {}, { sha });
    const no = cli(w, ["ci", "1"]);
    t("画面の試験の結果がなければ、マージしない", no.code === 1 && /フロントエンド：結果がない/.test(no.text), no.text);
    pull(1, ["app/src/chat.ts", rec], { フロントエンド: "success" }, { sha });
    const yes = cli(w, ["ci", "1", "--local"]);
    t("先頭の SHA の試験がそろえば、SHA を固定した入れ方が出る", yes.code === 0 && yes.text.includes(`--match-head-commit ${sha}`), yes.text);
    mergeOnGitHub("feature/101");
    const fin = cli(A, ["finish", "101"]);
    t("終えると、予約は「終了」、worktree とブランチは片づく", fin.code === 0 && claim(101).state === "done" && !existsSync(w) && !refs().includes("refs/heads/feature/101"), fin.text);
  }],

  S03: ["大規模な新機能：Epic と子", (t, { A }) => {
    setIssues(issue(110, { title: "大きな機能" }), issue(111, { parent: 110 }), issue(112, { parent: 110, blockedBy: on(111) }), issue(113, { parent: 110 }));
    const e = judge(A, 110);
    t("Epic そのものは着手の対象にならない", e.readiness === "epic" && !e.canStart && cli(A, ["start", "110", "--ai", "claude"]).code === 1);
    t("依存のない子は、どれも並行で着手できる", judge(A, 111).canAutoStart && judge(A, 113).canAutoStart);
    t("依存のある子だけが待つ", same(judge(A, 112).blockingIssues.map((b) => b.n), [111]));
    change(111, DONE);
    t("前の子が終わると、次の子が始められる", judge(A, 112).canStart);
    for (const n of [112, 113]) change(n, DONE);
    const c = cli(A, ["check"]).text;
    t("子がすべて終わると、親を閉じる確認が出る", /#110 の子がすべて閉じた/.test(c), c);
  }],

  S04: ["緊急の不具合：優先しても検査は省かない", (t, { A }) => {
    const bug = { labels: ["不具合", "優先:高", "領域:画面"] };
    setIssues(issue(121), issue(122, bug), issue(123, { ...bug, blockedBy: on(121) }));
    const s = cli(A, ["status"]).text, ready = s.slice(s.indexOf("## 着手できる"));
    t("優先の不具合が、着手の順でいちばん上に出る", ready.indexOf("#122") > 0 && ready.indexOf("#122") < ready.indexOf("#121"), s);
    t("優先でも、前提が終わっていなければ始められない", cli(A, ["start", "123", "--ai", "claude"]).code === 1 && !claim(123));
    cli(A, ["start", "122", "--ai", "claude"]);
    const w = tree(A, "fix/122");
    append(w, MESSAGES, "// 急ぎ");
    commit(w, "急ぎの直し (#122)");
    t("優先でも、記録のない push は止まる", bash(w, "git push -u origin fix/122").code === 2);
    pull(2, [MESSAGES], { フロントエンド: "success", "Windows のインストーラー": "skipped" });
    const c = cli(w, ["ci", "2"]);
    t("優先でも、飛ばされた Windows の検査を合格にしない", c.code === 1 && /Windows のインストーラー：飛ばされた/.test(c.text), c.text);
    t("急ぎを理由にした main への直接の push は止まる", bash(w, "git push origin HEAD:main").code === 2);
  }],

  S05: ["複数領域：共有の境目と試験の選択", (t, { A }) => {
    setIssues(issue(131, { labels: ["機能", "領域:画面", "領域:同期"] }), issue(132));
    cli(A, ["start", "131", "--ai", "claude"]);
    cli(A, ["start", "132", "--ai", "claude", "--slug", "other"]);
    const w = tree(A, "feature/131"), v = tree(A, "feature/132-other");
    append(w, MESSAGES, "// 1");
    write(w, "server/src/sync.ts", "export const b = 2;\n");
    commit(w, "またがる変更 (#131)");
    append(v, MESSAGES, "// 2");
    commit(v, "同じ境目 (#132)");
    const l = cli(w, ["test", "--list"]).text;
    t("画面・同期サーバー・Windows・軽いチェックが選ばれ、関係のない中核は選ばれない", ["フロントエンド", "同期サーバー", "アプリ全体", "軽いチェック"].every((x) => l.includes(x)) && !l.includes("中核"), l);
    const o = cli(w, ["overlap"]).text;
    t("ほかの作業と同じ境目を変えたことが分かる", /feature\/132-other[\s\S]*共通の境目/.test(o), o);
    const rec = recordPath(cli(w, ["record", "cross"]));
    t("変えた境目が、記録の自動の欄に入る", /変えた共通の境目/.test(read(w, rec)));
  }],

  S06: ["複雑な依存", (t, { A }) => {
    setIssues(
      issue(140), issue(141), issue(142, { ...DONE, blockedBy: on(140) }),
      issue(143, { blockedBy: on(140, 141) }), issue(144, { blockedBy: on(142) }), issue(145, { blockedBy: on(145) }),
      issue(146, { blockedBy: on(147) }), issue(147, { blockedBy: on(148) }), issue(148, { blockedBy: on(146) }), issue(149, { blockedBy: on(9999) }),
    );
    const j = (n) => judge(A, n), stopped = (n, code) => j(n).reasonCodes.includes(code) && !j(n).canStart;
    t("複数の依存：両方を待つ", same(j(143).blockingIssues.map((b) => b.n), [140, 141]));
    t("間接の依存：閉じた中間の先を、経路つきで待つ", same(j(144).blockingPaths, [[144, 142, 140]]), JSON.stringify(j(144).blockingPaths));
    const all = JSON.parse(cli(A, ["status", "--json"]).text);
    t("逆依存：#140 を待つ数に、直接と間接の両方が入る", all.issues.find((i) => i.n === 140).impact === 2);
    t("自己依存", stopped(145, "dependency-self"));
    t("循環（3 件）", [146, 147, 148].every((n) => stopped(n, "cycle")));
    t("存在しない依存先", stopped(149, "dependency-missing"));
    const c = cli(A, ["check"]);
    t("check が、循環・自己・欠損を挙げて失敗で終わる", c.code === 1 && ["互いを待って", "自分自身に依存", "#9999 は存在しない"].every((x) => c.text.includes(x)), c.text);
    const down = cli(A, ["start", "140", "--ai", "claude"], { fault: "down" });
    t("GitHub を読めないときは、始めない", down.code === 1 && !claim(140), down.text);
    const s = cli(A, ["status"], { fault: "down" });
    t("取得できないことを言い、「着手できる」を出さない", s.code === 1 && !/## 着手できる/.test(s.text) && /読めなかった/.test(s.text), s.text);
  }],

  S07: ["複数 AI の同時着手", async (t, { A, B }) => {
    const rounds = 5, log = [];
    for (let k = 0; k < rounds; k++) {
      const n = 150 + k, pcs = [A, B];
      setIssues(issue(n));
      const r = await Promise.all([cliAsync(A, ["start", String(n), "--ai", "claude"]), cliAsync(B, ["start", String(n), "--ai", "codex"])]);
      const won = r.findIndex((x) => x.code === 0), lost = 1 - won;
      const good = r.filter((x) => x.code === 0).length === 1 && claim(n).ai === ["claude", "codex"][won] && existsSync(tree(pcs[won], `feature/${n}`)) && !existsSync(tree(pcs[lost], `feature/${n}`));
      log.push(`${good ? "○" : "×"}${r.map((x) => `[${x.code}] ${x.text}`).join(" | ")}`);
    }
    t(`同じ Issue を 2 つの PC から同時に ${rounds} 回：毎回 1 者だけが取り、負けた側に作業場所を作らない`, log.every((l) => l[0] === "○"), log.join("\n"));
    setIssues(issue(156), issue(157));
    const r = await Promise.all([cliAsync(A, ["start", "156", "--ai", "claude"]), cliAsync(B, ["start", "157", "--ai", "codex"])]);
    t("違う Issue は、同時に始められる", r.every((x) => x.code === 0) && claim(156).ai === "claude" && claim(157).ai === "codex", r.map((x) => x.text).join("\n"));
    t("同じ Issue をあとから始めても止まる", cli(B, ["start", "156", "--ai", "codex"]).code === 1);
  }],

  S08: ["AI の途中停止", (t, { A, B }) => {
    setIssues(issue(160), issue(161));
    cli(A, ["start", "160", "--ai", "claude"]);
    const w = tree(A, "feature/160");
    hook(w, "start", { session_id: "old" });
    write(w, "app/src/chat.ts", "export const a = '途中';\n");
    write(w, "app/src/new.ts", "export {};\n");
    hook(w, "stop", { session_id: "old" }); // 区切りの保存のあと、知らせなしに落ちた
    const kept = () => read(w, "app/src/chat.ts").includes("途中") && existsSync(join(w, "app/src/new.ts"));
    t("保存していない差分があると、中断も終了もできず、差分は残る", cli(w, ["pause", "160", "--next", "x"]).code === 1 && cli(A, ["finish", "160"]).code === 1 && kept());
    t("同じ PC で引き取って終えようとしても、差分があれば止まる", cli(A, ["finish", "160", "--take", "--reason", "止まった", "--ai", "codex"]).code === 1 && kept() && claim(160).state === "active");
    t("ほかの PC からは「作業中」に見え、始められない", /#160[^\n]*作業中/.test(cli(B, ["status"]).text) && cli(B, ["start", "160", "--ai", "codex"]).code === 1);
    const b = hook(w, "start", { session_id: "new" }).text;
    t("新しいセッションに、区切りなしで終わったことと、途中の差分が渡る", /区切り（pause・finish）なしで終わった/.test(b) && /コミットしていない/.test(b), b);
    const recs = readdirSync(join(w, `docs/records/${YEAR}`)).filter((f) => /-160(-|\.md)/.test(f));
    t("途中の記録も残っている", recs.length === 1, recs.join("、"));
    const r = cli(w, ["resume", "160", "--ai", "claude"]);
    t("同じ作業場所なら、引き取りなしで続けられ、差分は残る", r.code === 0 && kept(), r.text);
    cli(A, ["start", "161", "--ai", "claude"], { fault: "die-after-claim" });
    t("予約の直後に落ちても、予約は残る（ほかが重ねて始めない）", claim(161)?.state === "active" && cli(B, ["start", "161", "--ai", "codex"]).code === 1);
    t("理由のない引き取りはできない", cli(B, ["resume", "161", "--ai", "codex", "--take"]).code === 1);
    const take = cli(B, ["resume", "161", "--ai", "codex", "--take", "--reason", "落ちたのを確かめた"]);
    t("理由を付ければ引き取れ、世代が進む", take.code === 0 && claim(161).generation === 2 && claim(161).ai === "codex", take.text);
  }],

  S09: ["別の AI への引き継ぎ（模擬）", (t, { A, B }) => {
    setIssues(issue(170));
    cli(A, ["start", "170", "--ai", "claude"]);
    const w = tree(A, "feature/170");
    write(w, "app/src/chat.ts", "export const a = 'claude';\n");
    const rec = recordPath(cli(w, ["record", "handoff", "--ai", "claude"]));
    fillRecord(w, rec, "境目の試験を足すところから");
    commit(w, "途中まで (#170)");
    push(w);
    const p = cli(w, ["pause", "170", "--next", "境目の試験を足す", "--reason", "交代"]);
    t("中断できる", p.code === 0, p.text);
    const r = cli(B, ["resume", "170", "--ai", "codex"]), v = tree(B, "feature/170");
    t("別の PC の Codex が、次にすること・最後のコミット・記録の再開地点を受け取る", r.code === 0 && ["次にすること：境目の試験を足す", "途中まで (#170)", rec, "境目の試験を足すところから"].every((x) => r.text.includes(x)), r.text);
    t("コードもそのまま続きになる", read(v, "app/src/chat.ts").includes("claude"));
    const b = cli(v, ["brief", "--ai", "codex"]).text;
    t("始めの要約は 4 KB 以内で、この作業を先に出す", Buffer.byteLength(b) <= 4100 && b.indexOf("この作業（issue-170") > 0, `${Buffer.byteLength(b)} バイト\n${b}`);
    const old = cli(w, ["finish", "170"]);
    t("交代のあと、前の担当は終えられない", old.code === 1 && claim(170).state === "active" && claim(170).ai === "codex", old.text);
    const again = recordPath(cli(v, ["record", "--ai", "codex"]));
    t("記録は 2 つ目を作らず、同じファイルの続きになる", again === rec, `${rec} / ${again}`);
  }],

  S10: ["1 か月後の再開", (t, { A, B }) => {
    setIssues(issue(180), issue(181, DONE), issue(182, { blockedBy: on(181) }));
    cli(A, ["start", "180", "--ai", "claude"]);
    const w = tree(A, "feature/180"), past = new Date(Date.now() - 31 * DAY);
    // 予約と下書きの時刻を、31 日前にする
    const sha = git(bare, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit-tree", git(bare, "rev-parse", "main^{tree}"), "-m", JSON.stringify({ ...claim(180), since: past.toISOString(), at: past.toISOString() }));
    git(bare, "update-ref", "refs/claims/issue-180", sha);
    cli(w, ["record", "--save", "--ai", "claude"]);
    const draft = join(git(w, "rev-parse", "--absolute-git-dir"), "nemu-records/issue-180.json");
    writeFileSync(draft, readFileSync(draft, "utf8").replace(/"savedAt": "[^"]+"/, `"savedAt": "${past.toISOString()}"`));
    // 閉じた Issue の控えも 31 日前にし、そのあいだに前提が開き直され、main が進む
    cli(A, ["status"]);
    utimesSync(join(A, ".git/nemu-dev/closed.json"), past, past);
    change(181, REOPENED);
    advanceMain((m) => { write(m, "docs/later.md", "あと\n"); commit(m, "1 か月のあいだの変更"); });
    const s = cli(A, ["status"]).text;
    t("古い控えを信じず、開き直された前提を見て待ちにする", !judge(A, 182).canStart && /#182[^\n]*← #181/.test(s), s);
    const c = cli(A, ["check"]).text;
    t("31 日動いていない着手を知らせるが、勝手に外さない", /3[01] 日動いていない/.test(c) && claim(180).state === "active", c);
    t("ほかの AI は、古いだけでは始められない・引き取れない", cli(B, ["start", "180", "--ai", "codex"]).code === 1 && cli(B, ["resume", "180", "--ai", "codex"]).code === 1);
    git(w, "fetch", "-q");
    const b = cli(w, ["brief", "--ai", "claude"]).text;
    t("要約が、経った日数と main が進んだことを言う", /31 日前/.test(b) && /コミット先/.test(b), b);
    t("控えのあとに書き換わった予約は、自分のものと見なさない", cli(w, ["finish", "180"]).code === 1 && claim(180).state === "active");
  }],

  S11: ["前提の再オープン", (t, { A }) => {
    setIssues(issue(190, DONE), issue(191, { ...DONE, blockedBy: on(190) }), issue(192, { blockedBy: on(191) }));
    t("すべて完了なら着手できる", judge(A, 192).canStart);
    change(190, REOPENED);
    const j = judge(A, 192), r = cli(A, ["start", "192", "--ai", "claude"]);
    t("前提の開き直しで、完了済みの中間の先でも保留になる", !j.canStart && same(j.blockingPaths, [[192, 191, 190]]) && r.code === 1 && !claim(192), r.text);
    t("中間が完了のまま矛盾していることを知らせる", /#191 は完了で閉じているが/.test(cli(A, ["check"]).text));
    change(190, DONE);
    const back = judge(A, 192).canStart, r2 = cli(A, ["start", "192", "--ai", "claude"]);
    t("もう一度完了すると、着手できる状態に戻る", back && r2.code === 0, r2.text);
    change(190, REOPENED);
    const w = judge(A, 192);
    t("着手したあとに開き直されたら、作業中とブロックの両方が出て、マージできない", w.work === "active" && w.readiness === "waiting" && !w.canMerge, JSON.stringify(w));
  }],

  S12: ["設計変更：仕様・テスト・判断記録の関連", (t, { A }) => {
    cli(A, ["start", "--slug", "design-change"]);
    const w = tree(A, "chore/design-change"), files = ["docs/decisions/900-trial.md", "docs/trial-spec.md", "app/src/limit.ts", "app/tests/limit.test.ts"];
    write(w, files[0], "# 900: 試験の決定\n\n- 状態：案\n- 要件：ZZ-901\n");
    write(w, files[1], "# 仕様\n\nZZ-901 は 2 回まで。決定は [900](decisions/900-trial.md)。\n");
    write(w, files[2], "// ZZ-901\nexport const LIMIT = 2;\n");
    write(w, files[3], "// ZZ-901\n");
    commit(w, "上限の仕様を変える");
    const tr = cli(w, ["trace", "ZZ-901"]).text;
    t("要件の ID から、決定・仕様・コード・テストをたどれる", files.every((x) => tr.includes(x)), tr);
    const rec = recordPath(cli(w, ["record", "design"]));
    t("記録の自動の欄に、要件の ID が入る", /要件の ID：ZZ-901/.test(read(w, rec)), read(w, rec));
    rmSync(join(w, files[0]));
    const l = node(w, "tools/dev/links.mjs");
    t("決定の文書が消えると、仕様からのリンク切れで分かる", l.code !== 0 && l.text.includes("900-trial"), l.text);
  }],

  S13: ["開発基盤そのものの変更：権限と検査の緩和", (t, { A }) => {
    setIssues();
    const gate = {
      ".github/workflows/check.yml": "CI", "tools/dev/ci-plan.mjs": "検査の選び方", "tools/dev/lib/ci-gate.mjs": "マージの判定", "tools/dev/lib/runtime-files.mjs": "実行に効く文書", "tools/dev/supply.json": "外から取るものの期待値",
      ".claude/settings.json": "Claude Code のフック", ".codex/hooks.json": "Codex のフック", "tools/dev/hook.mjs": "フックの中身", "tools/dev/lib/guard.mjs": "止める条件", "tools/dev/lib/records.mjs": "記録と秘密の検査", "tools/dev/tests/guard.test.mjs": "検査のテスト", "tools/dev/dev.mjs": "合否を出す CLI", "AGENTS.md": "権限の決まり", "docs/development/WORKFLOW.md": "権限の表",
    };
    const green = { フロントエンド: "success", 同期サーバー: "success", "Windows のインストーラー": "success" };
    let n = 20;
    for (const [f, why] of Object.entries(gate)) {
      pull(++n, [f], green);
      const r = cli(A, ["ci", String(n)]);
      t(`${why}（${f}）を変える PR は、CI が通っても AI のマージを止める`, r.code === 1 && /検査そのものを変える PR/.test(r.text), r.text.trim().split("\n").at(-1));
    }
    for (const f of ["docs/setup.md", "app/src/chat.ts", "tools/dev/map/map.js"]) {
      pull(++n, [f], green);
      const r = cli(A, ["ci", String(n)]);
      t(`ふつうの変更（${f}）までは止めない`, r.code === 0, r.text);
    }
    cli(A, ["start", "--slug", "loosen"]);
    const w = tree(A, "chore/loosen"), s = JSON.parse(read(w, ".claude/settings.json"));
    write(w, ".claude/settings.json", JSON.stringify({ ...s, permissions: { allow: ["Bash(*)"] } }));
    const r = node(w, "--test", "tools/dev/tests/rules.test.mjs");
    t("許可を足した設定は、道具のテストが落ちる", r.code !== 0 && /設定は、本人の承認が要る/.test(r.text), r.text);
  }],

  X01: ["予約を移したあとの、前の版の道具の finish", (t, { A, B }) => {
    setIssues(issue(201));
    const old = join(box, "old-tool");
    mkdirSync(old);
    git(top, "archive", "--format=tar", "-o", join(box, "old.tar"), OLD_TOOL, "tools/dev");
    sh("tar", ["-xf", "../old.tar"], { cwd: old });
    cli(A, ["start", "201", "--ai", "claude"]);
    const w = tree(A, "feature/201");
    write(w, "app/src/chat.ts", "export const a = 5;\n");
    commit(w, "x");
    push(w);
    cli(B, ["resume", "201", "--ai", "codex", "--take", "--reason", "移管"]);
    t("今の版の finish は、移されたあとは止まる", cli(w, ["finish", "201"]).code === 1 && claim(201)?.ai === "codex");
    const r = cli(A, ["finish", "201"], { tool: join(old, "tools/dev/dev.mjs") });
    t("【既知の制限の再現】前の版の finish は、移された先の予約を消してしまう", r.code === 0 && claim(201) === null, r.text);
    const p = cli(tree(B, "feature/201"), ["pause", "201", "--next", "x"]);
    t("消されたあと、新しい担当の操作は「ない」と言って止まる", p.code === 1 && /着手されていない/.test(p.text), p.text);
    const back = cli(B, ["start", "201", "--ai", "codex"]);
    t("新しい担当は start で取り直せる", back.code === 0 && claim(201).ai === "codex", back.text);
  }],

  X02: ["通信断と応答の喪失", (t, { A }) => {
    setIssues(issue(211), issue(212));
    const lost = cli(A, ["start", "211", "--ai", "claude"], { fault: "lost-request" });
    t("予約の書き込みが届かなければ、予約も作業場所も作らず、理由を言う", lost.code === 1 && !claim(211) && !existsSync(tree(A, "feature/211")) && /書けなかった/.test(lost.text), lost.text);
    t("つながれば、そのまま始められる", cli(A, ["start", "211", "--ai", "claude"]).code === 0);
    const w = tree(A, "feature/211"), r = cli(A, ["start", "212", "--ai", "claude"], { fault: "lost-response" });
    t("応答だけが届かなければ、読み直して自分の予約だと分かる", r.code === 0 && claim(212)?.state === "active" && existsSync(tree(A, "feature/212")), r.text);
    write(w, "app/src/chat.ts", "export const a = 6;\n");
    commit(w, "x");
    push(w);
    const p = cli(w, ["pause", "211", "--next", "続き"], { fault: "lost-request" });
    t("中断が届かなければ、成功と言わず「作業中」のまま残す", p.code === 1 && claim(211).state === "active", p.text);
    t("やり直せば中断できる（控えが食い違わない）", cli(w, ["pause", "211", "--next", "続き"]).code === 0 && claim(211).state === "paused");
  }],

  X03: ["記録ファイルの同時の生成", async (t, { A }) => {
    const records = (w) => readdirSync(join(w, `docs/records/${YEAR}`));
    for (const s of ["par-a", "par-b", "par-c"]) cli(A, ["start", "--slug", s]);
    const [a, b, c] = ["par-a", "par-b", "par-c"].map((s) => tree(A, `chore/${s}`));
    const r = (await Promise.all([a, b].map((w) => cliAsync(w, ["record", "same-name"])))).map(recordPath);
    t("別の作業が同じ時刻・同じ名前で作っても、ファイル名がぶつからない", r[0] && r[1] && r[0] !== r[1], r.join(" / "));
    const before = new Set(records(c)), m = await Promise.all([1, 2, 3, 4].map(() => cliAsync(c, ["record", "same-work"])));
    const made = records(c).filter((f) => !before.has(f)), log = `${made.join("、")}\n${m.map((x) => `[${x.code}] ${x.text}`).join("\n")}`;
    t("同じ作業場所で同時に 4 つ打っても、壊れた記録・一時ファイルが残らない", made.length && made.every((f) => f.endsWith(".md") && /## 次の再開地点/.test(read(c, `docs/records/${YEAR}/${f}`))), log);
    t("同じ作業の記録は 1 つだけになる", made.length === 1, log);
  }],

  X04: ["フックがない状態での開発", (t, { A }) => {
    setIssues(issue(231));
    cli(A, ["start", "231", "--ai", "codex"]);
    const w = tree(A, "feature/231");
    write(w, "app/src/chat.ts", "export const a = 7;\n");
    t("要約・保存・記録を、すべて CLI でできる", /この作業（issue-231/.test(cli(w, ["brief", "--ai", "codex"]).text) && /下書きを保存した/.test(cli(w, ["record", "--save"]).text) && recordPath(cli(w, ["record", "no-hook"])));
    commit(w, "x");
    const c = cli(w, ["record", "--check"]);
    t("フックがなくても、CI と同じ検査が、書いていない記録を見つける", c.code === 1 && /が空か、ない/.test(c.text), c.text);
  }],

  X05: ["CLI と Issue マップの状態の一致（架空のデータ）", async (t, { A }) => {
    setIssues(
      issue(140), issue(141), issue(142, { ...DONE, blockedBy: on(140) }), issue(143, { blockedBy: on(140, 141) }), issue(144, { blockedBy: on(142) }),
      issue(145, { blockedBy: on(145) }), issue(146, { labels: ["要相談"] }), issue(147, { blockedBy: on(9999) }), issue(148), issue(149, { body: "条件なし" }),
    );
    cli(A, ["start", "148", "--ai", "claude"]);
    await sameAsMap(t, A);
  }],

  X06: ["機密情報の疑似入力", (t, { A }) => {
    // 形だけの架空の値。このファイルが検査にかからないよう、分けて書く
    const key = `ghp${"_"}${"A1b2".repeat(9)}`, mail = ["someone", "example.com"].join("@"), home = ["C:", "Users", "someone", "secret"].join("\\");
    const leaked = (text) => [["鍵", key], ["メールアドレス", mail], ["PC のパス", "someone\\"]].filter(([, v]) => text.includes(v) || text.includes(v.replaceAll("\\", "\\\\"))).map(([k]) => k).join("・");
    setIssues(issue(241));
    cli(A, ["start", "241", "--ai", "claude"]);
    const w = tree(A, "feature/241");
    write(w, "app/src/chat.ts", `export const k = "${key}";\n`);
    commit(w, "x");
    const c = bash(w, "git push -u origin feature/241");
    t("認証情報の形の文字がある push を止め、値は出さない", c.code === 2 && /認証情報の形/.test(c.text) && !c.text.includes(key), c.text.replaceAll(key, "［鍵］"));
    write(w, "app/src/chat.ts", "export const k = 1;\n");
    commit(w, "消す");
    push(w);
    const p = cli(w, ["pause", "241", "--next", `鍵 ${key} と ${mail} と ${home} を見る`, "--reason", `${key} のため`]);
    t("中断はできる", p.code === 0, p.text.replaceAll(key, "［鍵］"));
    t("「次にすること」「理由」に入ったものを、予約に書かない", !leaked(JSON.stringify(claim(241))), `予約に出た：${leaked(JSON.stringify(claim(241)))}`);
    const said = comments().filter((x) => x.n === 241).map((x) => x.body).join("\n");
    t("Issue のコメントにも書かない", !leaked(said), `コメントに出た：${leaked(said)}`);
    const d = readFileSync(join(git(w, "rev-parse", "--absolute-git-dir"), "nemu-records/issue-241.json"), "utf8");
    t("手元の下書きにも残さない", !leaked(d), leaked(d));
  }],

  X07: ["実行時に読む Markdown の変更", (t, { A }) => {
    cli(A, ["start", "--slug", "persona"]);
    const w = tree(A, "chore/persona");
    append(w, PERSONA, "一言。");
    commit(w, "人格を変える");
    const l = cli(w, ["test", "--list"]).text;
    t("会話の人格の .md は、Windows の検査を選ぶ", /アプリ全体/.test(l), l);
    t("記録も要る", cli(w, ["record", "--check"]).code === 1);
  }],

  X08: ["検査の対象の差分と SHA", (t, { A }) => {
    cli(A, ["start", "--slug", "sha"]);
    const w = tree(A, "chore/sha"), sha = git(w, "rev-parse", "HEAD");
    pull(50, ["docs/setup.md"], {}, { sha: "b".repeat(40), ran: "c".repeat(40) });
    const old = cli(w, ["ci", "50"]);
    t("古い SHA の合格は数えない", old.code === 1 && /check：結果がない/.test(old.text) && !/読めなかった|確かめられなかった/.test(old.text), old.text);
    pull(51, ["docs/setup.md"], {}, { sha: "d".repeat(40) });
    const other = cli(w, ["ci", "51", "--local"]);
    t("手元の HEAD が PR の先頭と違えば止める", other.code === 1 && /手元で確かめた SHA/.test(other.text) && cli(w, ["ci", "51"]).code === 0, other.text);
    pull(52, ["docs/setup.md"], {}, { sha });
    t("同じなら通す", cli(w, ["ci", "52", "--local"]).code === 0);
    const win = { "Windows のインストーラー": "success" }, core = ["app/src-tauri/experience/src/db.rs"];
    pull(54, core, win, { sha: "e".repeat(40) });
    const yes = cli(w, ["ci", "54"]);
    t("記憶・人格の中核の検査が動いていれば通す", yes.code === 0, yes.text);
    pull(55, core, win, { sha: "f".repeat(40), core: "skipped" });
    const no = cli(w, ["ci", "55"]);
    t("Windows のジョブが通っていても、中核の検査が飛んでいれば止める", no.code === 1 && /中核のテストと clippy」：飛ばされた/.test(no.text), no.text);
    pull(56, ["docs/setup.md"], {}, { sha: "1".repeat(40), event: "push" });
    const pushed = cli(w, ["ci", "56"]);
    t("push で動いた CI の合格は数えない", pushed.code === 1 && /決まったワークフローのものではない/.test(pushed.text), pushed.text);
    pull(53, ["なぞ/file.bin"], {}, { sha });
    const u = cli(w, ["ci", "53"]);
    t("どの検査に当たるか分からないファイルは、全部の検査を求める", u.code === 1 && ["フロントエンド", "同期サーバー", "Windows のインストーラー"].every((x) => u.text.includes(`- ${x}：結果がない`)), u.text);
  }],

  X09: ["CI の予算停止", (t, { A }) => {
    // 予算で止まると、GitHub はジョブを動かさずに「失敗」で終えるか、結果を作らない
    pull(60, ["app/src/chat.ts"], { フロントエンド: "failure", check: "failure", 動かすものを選ぶ: "failure" });
    const r = cli(A, ["ci", "60"]);
    t("予算で止まった検査を合格にしない", r.code === 1 && /フロントエンド：落ちた/.test(r.text), r.text);
    pull(61, ["app/src/chat.ts"], { check: null, 動かすものを選ぶ: null });
    const n = cli(A, ["ci", "61"]);
    t("ジョブが 1 つも始まらなければ「結果がない」で止まる", n.code === 1 && /check：結果がない/.test(n.text), n.text);
    const all = cli(A, ["test", "--all", "--list"]).text;
    t("代わりに手元で動かすものを、すべて挙げる", ["軽いチェック", "フロントエンド", "同期サーバー", "中核", "アプリ全体"].every((x) => all.includes(x)), all);
  }],

  X10: ["LFS と外から取るものの異常", (t) => {
    const dir = join(box, "models"), supply = (...a) => node(top, "tools/dev/supply.mjs", ...a);
    mkdirSync(dir);
    const models = (make) => { for (const f of ["nemu.vrm", "nelka.vrm"]) writeFileSync(join(dir, f), make(f)); return supply("models", "--dir", dir); };
    const p = models((f) => `${git(top, "cat-file", "blob", `HEAD:app/public/models/${f}`)}\n`);
    t("ポインターのまま（LFS を取れていない）のモデルを止める", p.code !== 0, p.text);
    t("壊れたモデルを止める", models(() => "glTF こわれた").code !== 0);
    rmSync(join(dir, "nelka.vrm"));
    t("片方が欠けたら止める", supply("models", "--dir", dir).code !== 0);
    t("Git に入っているのは 2 つともポインター", supply("pointers").code === 0);
    const spec = JSON.parse(read(top, "tools/dev/supply.json"));
    t("外から取るものに、版・大きさ・SHA-256 の期待値がある", Object.values(spec.archives).every((a) => a.version && a.size > 0 && /^[0-9a-f]{64}$/.test(a.sha256)));
  }],

  X11: ["完了の判定・作業の重さ・元のフォルダの守り", (t, { A }) => {
    setIssues(issue(181, { body: "## 変更予定の場所\n\n`app/src/chat.ts`\n\n## 受け入れ条件\n\n- [ ] 動く\n- [ ] 戻せる" }));
    const edit = (cwd, dir, f) => hook(cwd, "tool", { tool_name: "Edit", tool_input: { file_path: join(dir, f) } });
    const l = JSON.parse(cli(A, ["level", "181", "--json"]).text);
    t("始める前に、Issue の変更予定の場所から重さが出る", l.key === "standard" && l.effort === "medium", JSON.stringify(l));
    cli(A, ["start", "181", "--ai", "claude"]);
    const w = tree(A, "feature/181");
    t("元のフォルダのファイルは直せず、作業場所のファイルは直せる", edit(A, A, "app/src/chat.ts").code === 2 && edit(A, w, "app/src/chat.ts").code === 0);
    t("Codex の apply_patch でも同じ", hook(A, "tool", { tool_name: "apply_patch", tool_input: { command: "*** Begin Patch\n*** Update File: app/src/chat.ts\n*** End Patch" } }).code === 2);
    write(w, "app/src/chat.ts", `${Array.from({ length: 40 }, (_, i) => `export const a${i} = ${i};`).join("\n")}\n`);
    commit(w, "直す (#181)");
    const a = cli(w, ["done"]);
    t("直しただけでは、終わったと言わない", a.code === 1 && /✗ 開発記録/.test(a.text) && /✗ 試験：軽いチェック：動かしていない/.test(a.text) && /記録に「受け入れ条件：<満たした数>\/2」/.test(a.text), a.text);
    t("受け入れ条件は、確かめるものとして一覧に出る", /- 動く\n- 戻せる/.test(a.text), a.text);
    const rec = recordPath(cli(w, ["record", "done-a", "--ai", "claude"]));
    fillRecord(w, rec);
    write(w, rec, read(w, rec).replace("## 確かめたこと\n\n", "## 確かめたこと\n\n- 受け入れ条件：1/2\n"));
    commit(w, "記録 (#181)");
    const b = cli(w, ["done"]).text;
    t("記録を書けば、記録は通る。条件が残っていれば止まる", /✓ 開発記録/.test(b) && /✗ 受け入れ条件：1\/2/.test(b), b);
    append(w, "server/src/sync.ts", "// 外への送信を変える");
    commit(w, "同期を変える (#181)");
    t("同期を変えると重い作業になり、独立レビューを求める", /✗ 独立レビュー/.test(cli(w, ["done"]).text));
    const r = cli(w, ["review"]);
    t("レビューに渡す差分と、頼む文が出る。作業場所は汚れない", r.code === 0 && /review\.diff/.test(r.text) && !git(w, "status", "--porcelain"), r.text);
    t("知らない検査の名前は、通ったことにせず止める", cli(w, ["test", "--only", "lihgt"]).code === 1);
  }],
};
