// 開発基盤の受け入れ試験（INF-007、#39）。本物の dev.mjs・hook.mjs を、模擬の GitHub と一時的なリポジトリで通しで動かす。
//   node tools/dev/tests/acceptance/run.mjs [S07 X02 …] [--json 出力先] [--keep]
//   node tools/dev/tests/acceptance/run.mjs --real-map   本物の GitHub を読むだけで、CLI とマップの判定を比べる
// 場面は cases.mjs。本物の予約・Issue には書かない。実際の AI は動かさない（AI が打つコマンドを代わりに打つ模擬）。
// 時間がかかるので CI では動かさない。1 つ 1 つの関数のテストは ../*.test.mjs。
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const top = join(here, "../../../..");
const argv = process.argv.slice(2), opt = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : null);
const only = argv.filter((a) => /^[SX]\d\d$/.test(a));
export const box = mkdtempSync(join(tmpdir(), "nemu-accept-"));
// 道具は origin の push 先の URL を確かめるので、裸のリポジトリのパスを同じ形にする
export const bare = join(box, "github.com/noriakiumei/NEMU-Lab.git");
const stateFile = join(box, "state.json"), FAKE = pathToFileURL(join(here, "fake-gh.mjs")).href;

// ---- 道具 ----
export const sh = (file, args, o = {}) => spawnSync(file, args, { encoding: "utf8", windowsHide: true, maxBuffer: 1 << 28, ...o });
export const git = (cwd, ...args) => { const r = sh("git", args, { cwd }); if (r.status) throw new Error(`git ${args.join(" ")}：${r.stderr}`); return r.stdout.trim(); };
const envFor = (fault) => ({ ...process.env, NEMU_AI: "", NEMU_FAKE_STATE: stateFile, NEMU_FAKE_BARE: bare, NEMU_FAKE_FAULT: fault ?? "", GITHUB_HEAD_REF: "", GITHUB_ACTIONS: "" });
export const say = (r) => ({ code: r.status, text: `${r.stdout ?? ""}${r.stderr ?? ""}` });
export const node = (cwd, ...args) => say(sh(process.execPath, args, { cwd }));
/** 本物の dev.mjs を、模擬の gh で動かす */
export const cli = (cwd, args, { fault, tool = join(cwd, "tools/dev/dev.mjs") } = {}) => say(sh(process.execPath, ["--import", FAKE, tool, ...args], { cwd, env: envFor(fault) }));
export const cliAsync = (cwd, args) => new Promise((done) => {
  const p = spawn(process.execPath, ["--import", FAKE, join(cwd, "tools/dev/dev.mjs"), ...args], { cwd, env: envFor() });
  let text = "";
  for (const s of [p.stdout, p.stderr]) s.on("data", (d) => (text += d));
  p.on("close", (code) => done({ code, text }));
});
/** フックの模擬：AI の道具が渡すのと同じ形の入力を、手で渡す */
export const hook = (cwd, kind, input) => say(sh(process.execPath, ["--import", FAKE, join(cwd, "tools/dev/hook.mjs"), kind], { cwd, env: envFor(), input: JSON.stringify({ cwd, session_id: "accept", ...input }) }));
export const bash = (cwd, command) => hook(cwd, "tool", { tool_name: "Bash", tool_input: { command } });
export const write = (cwd, file, text) => { mkdirSync(dirname(join(cwd, file)), { recursive: true }); writeFileSync(join(cwd, file), text); };
export const read = (cwd, file) => readFileSync(join(cwd, file), "utf8");
export const commit = (cwd, message) => { git(cwd, "add", "-A"); git(cwd, "commit", "-qm", message); return git(cwd, "rev-parse", "HEAD"); };
export const push = (cwd) => git(cwd, "push", "-q", "-u", "origin", "HEAD");

// ---- 模擬の GitHub の中身 ----
let state;
const save = () => writeFileSync(stateFile, JSON.stringify(state));
export const issue = (number, o = {}) => ({ number, title: `試験 ${number}`, body: "## 完了条件\n\n- [ ] 動く", labels: ["機能", "領域:画面"], ...o });
export const setIssues = (...issues) => { state = { issues, openPrs: [], prs: {}, pulls: {}, checks: {}, flows: {}, steps: {} }; save(); };
export const change = (n, o) => { Object.assign(state.issues.find((i) => i.number === n), o); save(); };
export const on = (...ns) => ns.map((number) => ({ number }));
export const refs = () => git(bare, "for-each-ref", "--format=%(refname)").split("\n");
export const claim = (n) => { try { return JSON.parse(git(bare, "log", "-1", "--format=%B", `refs/claims/issue-${n}`)); } catch { return null; } };
export const comments = () => (existsSync(`${stateFile}.comments`) ? readFileSync(`${stateFile}.comments`, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
export const judge = (pc, n) => JSON.parse(cli(pc, ["check", String(n), "--json"]).text);
/** PR と、その先頭の SHA の CI の結果。ran は結果の付いた SHA（古い SHA の合格を試すとき）、event は CI を動かしたもの、core は Windows のジョブの中の中核の検査の結論 */
export function pull(n, files, runs = {}, { sha = "a".repeat(40), ran = sha, event = "pull_request", core = "success" } = {}) {
  state.pulls[n] = { sha, files, branch: `chore/pr${n}` };
  const all = { 動かすものを選ぶ: "success", check: "success", ...runs };
  state.checks[sha] = Object.entries(all).filter(([, c]) => c).map(([name, conclusion], k) => ({ id: n * 100 + k, suite: name === "check" ? 1 : 2, name, status: "completed", conclusion, head_sha: ran, app: { slug: "github-actions" } }));
  state.flows[sha] = [[1, "check.yml"], [2, "app-build.yml"]].map(([suite, file]) => ({ suite, path: `.github/workflows/${file}`, event, createdAt: "2026-01-02T00:00:00Z", prs: [n] }));
  for (const r of state.checks[sha]) state.steps[r.id] = [{ name: "記憶・人格の中核のテストと clippy", conclusion: core }];
  save();
}
export const tree = (pc, branch) => join(dirname(pc), "NEMU-Lab.worktrees", branch.replace("/", "-"));
export const recordPath = (r) => /docs\/records\/\S+\.md/.exec(r.text)?.[0];
export function fillRecord(cwd, path, next = "この続きから") {
  let t = read(cwd, path).replace(/\r\n/g, "\n");
  for (const s of ["目的", "判断と理由", "問題と原因", "確かめたこと", "未検証・未解決"]) t = t.replace(`## ${s}\n`, `## ${s}\n\n試験の中身\n`);
  write(cwd, path, t.replace("## 次の再開地点\n", `## 次の再開地点\n\n${next}\n`));
}

// ---- 環境：今の作業場所の基盤と、代わりのアプリのファイルだけを入れた一時リポジトリ ----
const seed = join(box, "seed");
const me = (dir) => { for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.invalid"]]) git(dir, "config", k, v); };
function clone(name) {
  const dir = join(box, name, "NEMU-Lab");
  mkdirSync(dirname(dir), { recursive: true });
  git(box, "clone", "-q", bare.replaceAll("\\", "/"), dir);
  me(dir);
  return dir;
}
function setup() {
  mkdirSync(bare, { recursive: true });
  git(bare, "init", "-q", "--bare", "-b", "main");
  const list = git(top, "ls-files", "-co", "--exclude-standard", "--", "AGENTS.md", "CLAUDE.md", "DESIGN.md", "README.md", ".agents", ".claude", ".codex", ".github", ".gitignore", "docs", "tools", "app/README.md", "app/package.json", "app/src-tauri/src/messages.rs", "app/src-tauri/src/chat/nemu-character.md").split("\n");
  for (const f of list) {
    if (!existsSync(join(top, f)) || !statSync(join(top, f)).isFile()) continue;
    mkdirSync(dirname(join(seed, f)), { recursive: true });
    copyFileSync(join(top, f), join(seed, f));
  }
  write(seed, "app/src/chat.ts", "export const a = 1;\n");
  write(seed, "server/src/sync.ts", "export const b = 1;\n");
  git(seed, "init", "-q", "-b", "main");
  me(seed);
  commit(seed, "試験の土台");
  git(seed, "remote", "add", "origin", bare);
  git(seed, "push", "-q", "origin", "main");
  setIssues();
  return { A: clone("claude-pc"), B: clone("codex-pc") }; // 別々の PC。予約の控えを共有しない
}
/** main を進める（GitHub の上のマージや、ほかの人の変更の代わり） */
export function advanceMain(work) {
  git(seed, "fetch", "-q", "origin");
  git(seed, "reset", "-q", "--hard", "origin/main");
  work(seed);
  git(seed, "push", "-q", "origin", "main");
}
export const mergeOnGitHub = (branch) => advanceMain((m) => git(m, "merge", "-q", "--no-ff", "-m", `Merge ${branch}`, `origin/${branch}`));

/** CLI の判定と、マップが画面に渡す判定を、欄ごとに比べる */
export async function sameAsMap(t, cwd, { real = false } = {}) {
  const port = 4300 + Math.floor(Math.random() * 500), tool = join(cwd, "tools/dev/dev.mjs");
  const p = spawn(process.execPath, [...(real ? [] : ["--import", FAKE]), tool, "map", "--no-open", "--port", String(port)], { cwd, env: real ? process.env : envFor() });
  try {
    const url = await new Promise((done, fail) => {
      p.stdout.on("data", (d) => { const m = /http:\/\/[\w.:]+/.exec(d); if (m) done(m[0]); });
      p.on("exit", () => fail(new Error("マップが終わった")));
      setTimeout(() => fail(new Error("マップが開かない")), 30000).unref();
    });
    const map = await (await fetch(`${url}/data.json`)).json();
    const s = JSON.parse((real ? node(cwd, tool, "status", "--json") : cli(cwd, ["status", "--json"])).text);
    const keys = ["status", "readiness", "work", "canStart", "canAutoStart", "canMerge", "reasonCodes", "waitingFor"], miss = [];
    for (const i of s.issues) {
      const m = map.issues.find((x) => x.n === i.n);
      for (const k of keys) if (JSON.stringify(m?.[k]) !== JSON.stringify(i[k])) miss.push(`#${i.n}.${k}（マップ ${JSON.stringify(m?.[k])}、CLI ${JSON.stringify(i[k])}）`);
    }
    t(`${s.issues.length} 件の Issue の ${keys.length} つの欄が、すべて同じ`, map.issues.length === s.issues.length && !miss.length, miss.slice(0, 10).join("、"));
  } finally { p.kill(); }
}

async function main() {
  const results = [];
  if (argv.includes("--real-map")) {
    await sameAsMap((name, pass, detail) => { console.log(`${pass ? "PASS" : "FAIL"} 本物のデータ：${name}${pass ? "" : `\n${detail}`}`); process.exitCode = pass ? 0 : 1; }, top, { real: true });
    return;
  }
  const { cases } = await import("./cases.mjs"), pcs = setup();
  for (const [id, [title, run]] of Object.entries(cases)) {
    if (only.length && !only.includes(id)) continue;
    const checks = [], at = Date.now();
    rmSync(`${stateFile}.comments`, { force: true });
    const t = (name, pass, detail = "") => checks.push({ name, pass: !!pass, detail: pass ? "" : String(detail).slice(0, 1200).replaceAll(box, "<試験>") });
    try { await run(t, pcs); } catch (e) { t("場面が途中で止まった", false, e.stack); }
    const r = { id, title, result: checks.length && checks.every((c) => c.pass) ? "PASS" : "FAIL", ms: Date.now() - at, checks };
    results.push(r);
    console.log(`${r.result} ${id} ${title}（${checks.filter((c) => c.pass).length}/${checks.length}、${(r.ms / 1000).toFixed(1)} 秒）`);
    for (const c of checks.filter((c) => !c.pass)) console.log(`  ✗ ${c.name}\n    ${c.detail.replace(/\n/g, "\n    ")}`);
  }
  if (opt("--json")) writeFileSync(opt("--json"), JSON.stringify(results, null, 1));
  process.exitCode = results.some((r) => r.result === "FAIL") ? 1 : 0;
}

// cases.mjs がこのファイルを読むので、読み終わってから動かす
setImmediate(async () => {
  try { await main(); } finally {
    if (argv.includes("--keep")) console.log(`残した試験の場所：${box}`);
    else rmSync(box, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); // 今回この道具が作った一時フォルダだけ
  }
});
