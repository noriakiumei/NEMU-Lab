import assert from "node:assert/strict";
import { test } from "node:test";
import { LOCAL_PATH, RECORD, SECRET, SECTIONS, addedLines, applyAuto, autoTests, belongsTo, check, issueOfBranch, needsRecord, recordName, sections, template, waivedFiles, waiver, warnings, workKey } from "../lib/records.mjs";
import { scrub } from "../lib/drafts.mjs";
import { isPush } from "../lib/hooks.mjs";

const PATH = "docs/records/2026/2026-12-17-1430-voice.md";
const full = SECTIONS.map((s) => `## ${s}\n\nなし\n`).join("\n");
const run = (files, o = {}) => check({ files, added: {}, ...o });
const typo = (files, message = "誤字を直す\n\n開発記録：不要（コメントの誤字だけ）") => [{ sha: "a", message, files }];

test("コードが変わって記録がなければ落ちる。どの領域でも同じ", () => {
  for (const f of ["app/src/chat.ts", "app/src-tauri/experience/src/db.rs", "server/src/index.ts", "tools/dev/dev.mjs", ".github/workflows/a.yml"]) assert.equal(run([f]).length, 1, f);
});
test("項目のそろった記録があれば通る。空の項目は名前を言う", () => {
  assert.deepEqual(run(["app/src/chat.ts", PATH], { records: { [PATH]: full } }), []);
  const errors = run(["app/src/chat.ts", PATH], { records: { [PATH]: full.replace("## 確かめたこと\n\nなし", "## 確かめたこと\n\n<!-- あとで -->") } });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /「確かめたこと」/);
});
test("ひな形のままでは通らない。名前は日本時間の日時で始まる", () => {
  const t = template({ slug: "chat-scroll", issue: 12, key: "issue-12", areas: ["画面"], ai: "codex", now: new Date("2026-12-17T16:05:00Z") });
  assert.equal(t.path, "docs/records/2026/2026-12-18-0105-12-chat-scroll.md");
  assert.match(t.text, /- 作業キー：issue-12/);
  assert.match(t.path, RECORD);
  assert.match(t.text, /#12/);
  assert.equal(run([t.path], { records: { [t.path]: t.text } }).length, 1);
  assert.throws(() => template({ slug: "../x" }));
});
test("文書だけの変更と、コードのフォルダの中の .md は記録がなくてよい", () => {
  assert.deepEqual(run(["docs/voice.md", "app/README.md"]), []);
});
test("記録のフォルダの、決まりに合わない名前を言う", () => {
  assert.equal(run(["docs/records/memo.md"]).length, 1);
  assert.deepEqual(run(["docs/records/README.md"]), []);
});
test("理由のある「不要」は通し、理由のないもの・ひな形のコメントは通さない", () => {
  assert.deepEqual(run(["app/src/chat.ts"], { commits: typo(["app/src/chat.ts"]) }), []);
  assert.equal(run(["app/src/chat.ts"], { commits: typo(["app/src/chat.ts"], "開発記録：不要") }).length, 1);
  assert.equal(waiver(["<!-- 開発記録：不要（理由） -->"]), null);
});
test("文書の絶対パスと、認証情報の形を見つける。値は出さない", () => {
  const own = "C:\\Users\\" + "someone\\repo";
  assert.equal(run([], { added: { "docs/a.md": [own] } }).length, 1);
  assert.deepEqual(run([], { added: { "docs/a.md": ["`%LOCALAPPDATA%\\NEMU`"] } }), []);
  const key = "sk-" + "a".repeat(30);
  const errors = run([], { added: { "app/src/a.ts": [`const k = "${key}"`] } });
  assert.equal(errors.length, 1);
  assert.ok(!errors[0].includes(key));
});
test("差分から、足した行だけを取り出す。改行が CRLF の記録も読める", () => {
  assert.deepEqual(addedLines("--- a/x.md\n+++ b/x.md\n@@ -1 +1,2 @@\n-a\n+b\n+c\n--- a/y\n+++ /dev/null\n-z"), { "x.md": ["b", "c"] });
  assert.equal(sections("# a\r\n## 目的\r\n\r\nb\r\n")["目的"], "b");
});
test("push と PR の作成だけを見分ける", () => {
  assert.ok(isPush("git -C x push origin a"));
  assert.ok(isPush("gh pr create --fill"));
  assert.ok(!isPush("git status; echo push"));
});

// ここから INF-004（#36）
const at = new Date("2026-12-17T11:00:00Z");
test("同じ時刻・同じ短い名前でも、別の作業なら記録の名前がぶつからない", () => {
  const names = [recordName({ slug: "fix", issue: 12, now: at }), recordName({ slug: "fix", issue: 13, now: at }), recordName({ slug: "fix", key: workKey({ branch: "chore/fix" }), now: at }), recordName({ slug: "fix", key: workKey({ branch: "fix/fix" }), now: at })];
  assert.equal(new Set(names).size, 4);
  for (const n of names) assert.match(n, RECORD);
  assert.equal(recordName({ slug: "12-fix", issue: 12, now: at }), names[0], "番号を 2 回付けない");
});
test("作業キーは Issue の番号か、ブランチの名前。main にはない", () => {
  assert.equal(workKey({ issue: 36, branch: "feature/36" }), "issue-36");
  assert.equal(workKey({ branch: "chore/foo-bar" }), "branch-chore-foo-bar");
  assert.equal(workKey({ branch: "main" }), null);
  assert.equal(issueOfBranch("feature/36-records"), 36);
  assert.equal(issueOfBranch("chore/cleanup"), null);
  assert.equal(issueOfBranch("chore/12"), 12);
});
test("この作業の記録か：作業キーで見分け、前の形は Issue の番号で見る", () => {
  assert.ok(belongsTo("# a\n- 作業キー：issue-36\n- Issue：#36\n", { key: "issue-36", issue: 36 }));
  assert.ok(!belongsTo("# a\n- 作業キー：issue-360\n", { key: "issue-36", issue: 36 }));
  assert.ok(belongsTo("# a\n- Issue：#35\n", { key: "issue-35", issue: 35 }));
  assert.ok(!belongsTo("# a\n- Issue：#350\n", { key: "issue-35", issue: 35 }));
  assert.ok(!belongsTo("# a\n- Issue：なし\n", { key: "branch-chore-x" }));
});
test("自動の欄は入れ替えるだけで、AI が書いたところは変えない", () => {
  const t = template({ slug: "x", issue: 1, key: "issue-1", now: at, auto: "- ブランチ：`fix/1`" });
  const written = t.text.replace("## 目的\n\n", "## 目的\n\n自分で書いた\n");
  const again = applyAuto(written, "- ブランチ：`fix/1`\n<!-- nemu-tests: [{\"job\":\"light\",\"sha\":\"abc1234\",\"result\":\"passed\"}] -->");
  assert.match(again, /自分で書いた/);
  assert.equal(again.split("自動：ここから").length, 2, "欄は 1 つだけ");
  assert.equal(autoTests(again)[0].sha, "abc1234");
  assert.match(applyAuto("# 前の形\n\n## 目的\n\na\n", "- x"), /自動：ここから[\s\S]*## 目的/);
});
test("誤字の免除は、そのコミットの変更だけに効く。あとから足した機能は免除しない", () => {
  const commits = [{ sha: "a", message: "誤字\n\n開発記録：不要（誤字だけ）", files: ["app/src/chat.ts"] }, { sha: "b", message: "機能を足す", files: ["app/src/voice.ts"] }];
  const errors = run(["app/src/chat.ts", "app/src/voice.ts"], { commits });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /voice\.ts/);
  assert.ok(!errors[0].includes("chat.ts"));
  assert.match(errors[0], /免除されたのは 1 件/);
  assert.deepEqual(run(["app/src/chat.ts"], { commits: commits.slice(0, 1) }), [], "免除だけなら通る");
});
test("複数のコミットで免除が混ざる：同じファイルを免除のないコミットも変えたら、免除しない", () => {
  const commits = [{ sha: "a", message: "開発記録：不要（誤字）", files: ["app/src/a.ts", "app/src/b.ts"] }, { sha: "b", message: "a を直す", files: ["app/src/a.ts"] }];
  assert.deepEqual([...waivedFiles(commits)], ["app/src/b.ts"]);
  assert.match(run(["app/src/a.ts", "app/src/b.ts"], { commits })[0], /a\.ts/);
  // コミットしていない変更・どのコミットにも出てこない変更も、免除しない
  assert.deepEqual([...waivedFiles(commits.slice(0, 1), ["app/src/b.ts"])], ["app/src/a.ts"]);
  assert.equal(run(["app/src/z.ts"], { commits: commits.slice(0, 1) }).length, 1);
});
test("PR の本文の免除は、記録の要る変更には効かない。文書・誤字だけの PR は今までどおり通る（NEMU-Lab#62）", () => {
  const body = "開発記録：不要（誤字だけ）";
  // 誤字の PR に、あとからコードを足した
  const errors = run(["docs/voice.md", "app/src/a.ts"], { body, commits: [...typo(["docs/voice.md"]), { sha: "b", message: "機能を足す", files: ["app/src/a.ts"] }] });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /a\.ts.*PR の本文の免除は、記録の要る変更には効かない/);
  assert.deepEqual(run(["docs/voice.md", "app/README.md"], { body }), []);
  // 実行に効く Markdown だけの PR も、本文の免除だけでは通らない
  assert.equal(run(["AGENTS.md"], { body }).length, 1);
  assert.deepEqual(run(["AGENTS.md"], { body, commits: typo(["AGENTS.md"]) }), [], "コミットの免除なら通る");
});
test("PR の本文の、PC ごとのパスと認証情報の形を見つける。値は出さない（NEMU-Lab#64）", () => {
  const key = "glp" + "at-" + "a".repeat(20);
  assert.match(run([], { body: `鍵は ${key}` })[0], /認証情報の形/);
  assert.ok(!run([], { body: key })[0].includes(key));
  assert.match(run([], { body: "場所は C:/Users/" + "Taro/x" })[0], /絶対パス/);
  assert.deepEqual(run([], { body: "試し方は docs/setup.md、https://example.com/a" }), []);
});
test("PC ごとの場所と認証情報の形：書き方を変えても見つけ、ふつうの文は残す（NEMU-Lab#64。架空の値）", () => {
  const s = "\\", u = "Users", bad = [`C:/${u}/Taro/x`, `C:${s}${u}${s}Taro`, `c:${s}${s}${u}${s}${s}taro`, `D:${s}work`, "E:/" + "work/x", `/${u}/Taro/x`, "/home/" + "taro/x", "/home/" + "taro", `/c/${u}/taro/x`,
    `${s}${s}fileserver${s}share`, `${s}${s}server${s}共有${s}a`, `${s}${s}サーバー${s}share`, `${s}${s}wsl$${s}Ubuntu${s}x`, `${s}${s}nas${s}d`, `${s.repeat(4)}server${s}${s}share`];
  for (const p of bad) assert.match(`場所は ${p} です`, LOCAL_PATH, p);
  const fine = ["https://example.com/a", "http://x/", `https://example.com/${u}/List/`, "`%LOCALAPPDATA%/NEMU`", `C:${s}Program Files${s}Git`, `C:/${u}/<名前>/x`, `C:${s}${u}${s}…`, `C:/${u}/{name}/x`, `C:/${u}/$USER/x`, `D:${s}…`, "docs/a.md:12", "a:b", `正規表現の ${s}w+${s}s`, `${s}${s}n`, "12:30", "std::io", "/home/runner/work", "src/home/page/x",
    `"..${s}${s}tools${s}${s}dev"`, `.${s}${s}tools${s}${s}dev`, `%LOCALAPPDATA%${s}${s}NEMU${s}${s}data`, `${s}${s}alpha${s}${s}beta`];
  for (const p of fine) assert.doesNotMatch(p, LOCAL_PATH, p);
  // 空白の入った名前も、後ろを残さない
  for (const p of [`C:${s}${u}${s}Taro Yamada${s}a`, `D:${s}My Files${s}secret.txt`]) assert.doesNotMatch(scrub(`場所は ${p}`), /Yamada|Files|secret/, p);
  for (const k of ["xo" + "xb-1234567890-abcdef", "xo" + "xc-1234567890-abcdef", "xo" + "xd-abcdefghij%2B", "hooks.slack" + ".com/services/T000/B000/x", "xa" + "pp-1-A0000000000-1", "gl" + "pat-" + "a".repeat(20), "gl" + "dt-" + "b".repeat(20)]) assert.match(`x ${k} y`, SECRET, k.slice(0, 6));
  for (const k of ["xoxo", "glpat", "global-setting-of-the-application", "feature/12-task-management-for-students-2026"]) assert.doesNotMatch(k, SECRET, k);
});
test("実行に効く文書は、拡張子が .md でも記録が要る", () => {
  for (const f of ["app/src-tauri/src/chat/nemu-character.md", "AGENTS.md", "CLAUDE.md", "docs/development/WORKFLOW.md", ".claude/settings.json", ".github/workflows/check.yml", "app/evals/fixtures/translate-abstract/abstract.txt", "app/public/licenses/LINE-Seed-JP-OFL.txt"]) {
    assert.ok(needsRecord(f), f);
    assert.equal(run([f]).length, 1, f);
  }
  for (const f of ["docs/voice.md", "app/README.md", "tools/bn-walk/README.md", "app/evals/results/a.md", "docs/records/2026/2026-12-17-1430-voice.md"]) assert.ok(!needsRecord(f), f);
  assert.deepEqual(run(["app/src-tauri/src/chat/nemu-character.md"], { commits: [{ sha: "a", message: "開発記録：不要（誤字）", files: ["app/src-tauri/src/chat/nemu-character.md"] }] }), [], "誤字なら免除できる");
});
test("別の作業の記録だけでは通らない", () => {
  const other = "docs/records/2026/2026-12-17-1430-35-x.md";
  const text = full.replace(/^/, "# x\n- 作業キー：issue-35\n- Issue：#35\n\n");
  assert.match(run(["app/src/a.ts", other], { records: { [other]: text }, issue: 36 })[0], /#36 の記録がない/);
  assert.deepEqual(run(["app/src/a.ts", other], { records: { [other]: text }, issue: 35 }), []);
});
test("試験のあとにコードが変わったら知らせる。動かしていない試験は数えない", () => {
  assert.match(warnings({ records: { [PATH]: "" }, staleTests: { [PATH]: [{ name: "軽いチェック", sha: "abc1234def", files: ["app/src/a.ts"] }] } })[0], /今の差分の証拠にはしない/);
  assert.deepEqual(warnings({ records: { [PATH]: "" } }), []);
});
