// 作業場所と重なりの試験（INF-003、#35）。一時的なリポジトリ（origin も手元の裸のリポジトリ）だけを使う。
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { conflicts, contractsOf, plannedPaths } from "../lib/contracts.mjs";
import { git } from "../lib/sh.mjs";
import { changedWithRenames, cleanupPlan, merged, precious, removeWorktree, unsaved, worktreeOf } from "../lib/workspace.mjs";

Object.assign(process.env, { GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example.invalid", GIT_CONFIG_NOSYSTEM: "1" });

/** origin（裸）・main の clone・作業ブランチの worktree を作る */
function repo() {
  const top = mkdtempSync(join(tmpdir(), "nemu-ws-")), origin = join(top, "origin.git"), main = join(top, "main"), wt = join(top, "wt");
  git(["init", "--quiet", "--bare", "-b", "main", origin]);
  git(["clone", "--quiet", origin, main]);
  const commit = (cwd, file, text, msg = file) => { writeFileSync(join(cwd, file), text); git(["add", "-A"], { cwd }); git(["commit", "--quiet", "-m", msg], { cwd }); };
  commit(main, "a.txt", "a\n");
  git(["push", "--quiet", "origin", "main"], { cwd: main });
  git(["worktree", "add", "--quiet", "-b", "fix/1", wt, "origin/main"], { cwd: main });
  return { top, origin, main, wt, commit };
}

test("残っている変更：コミットしていない・push していないものを見つける", () => {
  const r = repo();
  assert.equal(unsaved("fix/1", r.main), null);
  writeFileSync(join(r.wt, "b.txt"), "b\n");
  assert.match(unsaved("fix/1", r.main), /コミットしていない変更/);
  git(["add", "-A"], { cwd: r.wt });
  git(["commit", "--quiet", "-m", "b"], { cwd: r.wt });
  assert.match(unsaved("fix/1", r.main), /push していないコミットが 1 件/);
  git(["push", "--quiet", "-u", "origin", "fix/1"], { cwd: r.wt });
  assert.equal(unsaved("fix/1", r.main), null);
});

test("main に入ったかは、手元の古い main ではなく最新の origin/main で決める", () => {
  const r = repo();
  r.commit(r.wt, "b.txt", "b\n");
  git(["push", "--quiet", "-u", "origin", "fix/1"], { cwd: r.wt });
  // 別の端末で origin の main に入れる（手元の main は古いまま）
  const other = join(r.top, "other");
  git(["clone", "--quiet", r.origin, other]);
  git(["merge", "--quiet", "--no-ff", "-m", "merge", "origin/fix/1"], { cwd: other });
  git(["push", "--quiet", "origin", "main"], { cwd: other });
  assert.equal(merged("fix/1", r.main), false, "fetch する前は入っていない");
  git(["fetch", "--quiet", "origin"], { cwd: r.main });
  assert.equal(merged("fix/1", r.main), true);
  assert.notEqual(git(["rev-parse", "main"], { cwd: r.main }), git(["rev-parse", "origin/main"], { cwd: r.main }), "手元の main は古い");
  // 逆：手元の main にだけ入れても、入ったことにしない
  const r2 = repo();
  r2.commit(r2.wt, "c.txt", "c\n");
  git(["merge", "--quiet", "fix/1"], { cwd: r2.main });
  assert.equal(merged("fix/1", r2.main), false);
});

test("片づけてよいのは、main に入り・残りがなく・今いる場所でも元のフォルダでもない worktree だけ", () => {
  const w = "C:/x/NEMU-Lab.worktrees/fix-1", main = "C:/x/NEMU-Lab";
  assert.equal(cleanupPlan({ worktree: w, main, here: main, isMerged: true, left: null, ignored: [] }).remove, true);
  assert.match(cleanupPlan({ worktree: w, main, here: main, isMerged: true, left: null }).why, /調べられなかった/);
  assert.equal(cleanupPlan({ worktree: w, main, here: main, isMerged: false, left: null }).remove, false);
  assert.equal(cleanupPlan({ worktree: w, main, here: main, isMerged: true, left: "コミットしていない変更" }).remove, false);
  assert.match(cleanupPlan({ worktree: w, main, here: `${w}/`, isMerged: true, left: null }).why, /今いる/);
  assert.match(cleanupPlan({ worktree: main, main, here: w, isMerged: true, left: null }).why, /元のフォルダ/);
  assert.equal(cleanupPlan({ worktree: null, main, here: main, isMerged: true, left: null }).remove, false);
});

test("finish の片づけは、Git が無視する作り直せないファイルを消さない（NEMU-Lab#58）", () => {
  const make = () => {
    const r = repo();
    r.commit(r.main, ".gitignore", "node_modules/\ntarget/\ndist\n.env*\n*.db\nlogs\n");
    git(["push", "--quiet", "origin", "main"], { cwd: r.main });
    git(["reset", "--quiet", "--hard", "origin/main"], { cwd: r.wt });
    const put = (file) => { mkdirSync(join(r.wt, file, ".."), { recursive: true }); writeFileSync(join(r.wt, file), "架空\n"); };
    return { ...r, put, remove: () => removeWorktree({ branch: "fix/1", path: r.wt, main: r.main, here: r.main }) };
  };
  const a = make();
  for (const f of [".env.local", "app/local.db", "logs/debug.txt", "node_modules/x/index.js"]) a.put(f);
  assert.deepEqual(precious(a.wt).sort(), [".env.local", "app/local.db", "logs/"]);
  assert.match(a.remove().why, /\.env\.local/);
  assert.ok(existsSync(join(a.wt, "app/local.db")));
  // 作り直せるものだけなら、今までどおり片づく
  const b = make();
  for (const f of ["node_modules/x/index.js", "app/target/debug/a.o", "app/dist/index.html"]) b.put(f);
  assert.deepEqual(precious(b.wt), []);
  // 確かめたあとに足されたら、消さない（消す直前に確かめ直す）
  b.put(".env");
  assert.match(b.remove().why, /\.env/);
  assert.ok(existsSync(join(b.wt, ".env")));
  const c = make();
  c.put("node_modules/x/index.js");
  assert.deepEqual(c.remove(), { removed: true, why: "" });
  assert.ok(!existsSync(c.wt));
});

test("worktree の .git（予約の控えの置き場所）は、worktree ごとに違う", () => {
  const r = repo();
  const a = worktreeOf("fix/1", r.main), b = worktreeOf("main", r.main);
  assert.ok(a.gitDir && b.gitDir && a.gitDir !== b.gitDir);
  assert.equal(worktreeOf("nai", r.main), null);
});

test("rename は前と後の名前の両方を、変えたファイルに数える", () => {
  const r = repo();
  r.commit(r.main, "messages.ts", "export const a = 1;\n".repeat(20));
  git(["push", "--quiet", "origin", "main"], { cwd: r.main });
  git(["fetch", "--quiet", "origin"], { cwd: r.wt });
  git(["reset", "--quiet", "--hard", "origin/main"], { cwd: r.wt });
  renameSync(join(r.wt, "messages.ts"), join(r.wt, "messages-v2.ts"));
  git(["add", "-A"], { cwd: r.wt });
  git(["commit", "--quiet", "-m", "rename"], { cwd: r.wt });
  assert.deepEqual(changedWithRenames({ cwd: r.wt }).sort(), ["messages-v2.ts", "messages.ts"]);
});

test("重なり：同じファイル・名前を変えたファイル・変更予定・違うファイルの同じ約束", () => {
  const mine = { files: ["app/src/messages.ts", "tools/dev/lib/claims.mjs"], scope: [] };
  const hits = conflicts(mine, [
    { name: "同じファイル", files: ["tools/dev/lib/claims.mjs"] },
    { name: "rename の前", files: ["app/src/messages.ts", "app/src/messages2.ts"] },
    { name: "同じ約束", files: ["app/src-tauri/src/messages.rs"] },
    { name: "予定だけ", files: [], scope: ["tools/dev/lib/"] },
    { name: "スキーマ", files: ["app/src-tauri/experience/src/schema-v7.sql"] },
    { name: "関係ない", files: ["docs/voice.md"] },
  ]);
  const by = Object.fromEntries(hits.map((h) => [h.name, h]));
  assert.deepEqual(by["同じファイル"].files, ["tools/dev/lib/claims.mjs"]);
  assert.deepEqual(by["同じファイル"].contracts, ["claims"]);
  assert.deepEqual(by["rename の前"].files, ["app/src/messages.ts"]);
  assert.deepEqual(by["同じ約束"].files, []);
  assert.deepEqual(by["同じ約束"].contracts, ["messages"]);
  assert.deepEqual(by["予定だけ"].planned, ["tools/dev/lib/"]);
  assert.ok(by["予定だけ"].contracts.includes("claims"));
  assert.equal(by["スキーマ"], undefined);
  assert.equal(by["関係ない"], undefined);
});

test("共通の境目：決めた 9 つの約束を、それぞれのファイルから見つける", () => {
  const cases = {
    "sqlite-schema": "app/src-tauri/experience/src/schema-v6.sql", "tauri-ipc": "app/src/backend-tauri.ts", messages: "app/src-tauri/src/messages.rs",
    sync: "server/src/index.ts", "ai-session": "app/src-tauri/experience/src/session.rs", "voice-io": "app/src-tauri/src/hear/runtime.rs",
    "dev-data": "tools/dev/lib/model.mjs", claims: "tools/dev/lib/claims.mjs", ci: ".github/workflows/check.yml",
  };
  for (const [key, file] of Object.entries(cases)) assert.deepEqual(contractsOf([file]), [key], file);
});

test("Issue の本文の「変更予定の場所」から、パスを抜き出す", () => {
  const body = "## 対象\n\n`refs/claims/` は対象\n\n## 変更予定の場所\n\n`tools/dev/lib/claims.mjs`、`tools/dev/dev.mjs`（`start`・`pause`）、`tools/dev/tests/`\r\n\n## テスト\n\n`api` を差し替える";
  assert.deepEqual(plannedPaths(body), ["tools/dev/lib/claims.mjs", "tools/dev/dev.mjs", "tools/dev/tests/"]);
  assert.deepEqual(plannedPaths("本文だけ"), []);
});
