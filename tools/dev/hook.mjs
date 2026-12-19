// Claude Code（.claude/settings.json）と Codex（.codex/hooks.json）の共通のフック。clone すれば、どの PC でも動く。
// - start：始まりに、この作業の状態と再開地点を短く渡す（目安 4 KB。lib/resume.mjs の brief）
// - tool ：書き込んではいけない先への操作を止める。git push・gh pr create の前に、開発記録の漏れを見る
// - stop ：区切りごとに、作業の事実を下書き（Git の管理の外）に保存する。コードを変えたのに記録がなければ、
//          事実を入れた記録を作り、書くことを 1 回だけ知らせる
// フックが動かないときは、同じことを CLI でする：dev.mjs brief・record --save・record
// 予期しないエラー：start・stop は作業を止めず、次の始まりに知らせる。tool は、書き込みに見える操作だけを止める（読むだけの操作は通す）。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { editedFiles, judge, looksLikeWrite } from "./lib/guard.mjs";
import { check, collect, needsRecord, warnings } from "./lib/records.mjs";
import { brief, saveFacts, syncRecord } from "./lib/resume.mjs";
import { git, mainCheckout, stateDir } from "./lib/sh.mjs";
import { scrub } from "./lib/drafts.mjs";

const here = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const refuse = (text) => { console.error(text); process.exitCode = 2; };
const NL = "\n";
/** どの AI か。NEMU_AI があればそれ。なければ、フックに渡る手がかりから（分からなければ空） */
export const aiOf = (input, env = process.env) => env.NEMU_AI ?? (/codex/i.test(String(input.transcript_path ?? "")) ? "codex" : env.CLAUDE_PROJECT_DIR ? "claude" : "");

export const isPush = (command) => /\bgit\b[^\n;&|]*\bpush\b|\bgh\s+pr\s+create\b/.test(command);

function print(top) {
  const marks = [git(["rev-parse", "HEAD"], { cwd: top }), git(["diff", "HEAD"], { cwd: top, quiet: true }), git(["status", "--porcelain"], { cwd: top })];
  return createHash("sha256").update(marks.join(NL)).digest("hex");
}
function memory(id) {
  const file = join(stateDir(), `session-${String(id).replace(/[^\w-]/g, "").slice(0, 60) || "none"}.json`);
  let data = {};
  try { data = JSON.parse(readFileSync(file, "utf8")); } catch {}
  return { data, save: (d) => { mkdirSync(stateDir(), { recursive: true }); writeFileSync(file, JSON.stringify(d)); } };
}

/** フックの失敗の控え。次の始まりに 1 回だけ知らせる */
const failures = () => join(stateDir(), "hook-failures.json");
function noteFailure(hook, e) {
  try {
    let list = [];
    try { list = JSON.parse(readFileSync(failures(), "utf8")); } catch {}
    mkdirSync(stateDir(), { recursive: true });
    writeFileSync(failures(), JSON.stringify([...list, { at: new Date().toISOString(), hook, message: scrub(e?.message ?? e, 200) }].slice(-5)));
  } catch {} // 手元に書けないときは、残せない
}
function takeFailures() {
  try {
    const list = JSON.parse(readFileSync(failures(), "utf8"));
    rmSync(failures(), { force: true });
    return list.length ? `注意：前にフックが失敗した（${list.map((f) => `${f.hook}：${f.message}`).join(" / ")}）。止める条件・記録の保存が効いていなかったかもしれない${NL}${NL}` : "";
  } catch { return ""; }
}

/** 書こうとしているファイルが、main のままの元のフォルダの中か。Git が無視するもの・.git の中は数えない */
export function inMain(file, { cwd, main = mainCheckout(), run = git } = {}) {
  const norm = (p) => resolve(p).replace(/\\/g, "/").toLowerCase(), full = isAbsolute(file) ? file : join(cwd, file);
  if (!norm(full).startsWith(`${norm(main)}/`) || norm(full).startsWith(`${norm(main)}/.git/`)) return false;
  if (run(["branch", "--show-current"], { cwd: main, quiet: true }) !== "main") return false;
  return run(["check-ignore", "-q", full], { cwd: main, quiet: true }) === null;
}

async function start(input, top) {
  // GitHub につながらなくても、手元の分は渡す
  let issues = "";
  try {
    const { load } = await import("./lib/github.mjs");
    const { brief: issueBrief } = await import("./lib/report.mjs");
    issues = issueBrief(load(), 5);
  } catch (e) { issues = `Issue は読めなかった（${e.message.slice(0, 120)}）。あとで node tools/dev/dev.mjs status で見る`; }
  console.log(takeFailures() + brief({ cwd: top, session: input.session_id, ai: aiOf(input), issues }));
  memory(input.session_id).save({ print: print(top) });
}

function tool(input, top) {
  const name = String(input.tool_name ?? ""), command = String(input.tool_input?.command ?? ""), at = input.cwd ?? top;
  const edits = editedFiles(name, input.tool_input).map((path) => ({ path, main: inMain(path, { cwd: at }) }));
  const why = judge({ tool: name, command, input: input.tool_input ?? {}, edits, branch: git(["branch", "--show-current"], { cwd: top, quiet: true }) ?? "" });
  if (why) return refuse(`止めた：${why}。${edits.some((e) => e.main) ? "" : "本人がこの作業で頼んだ場合でも、本人に操作してもらう。"}`);
  if (name === "apply_patch" || !isPush(command) || !git(["rev-parse", "--verify", "origin/main"], { cwd: top, quiet: true })) return;
  const found = collect({ cwd: top });
  for (const w of warnings(found)) console.error(`注意：${w}`);
  const errors = check(found);
  if (errors.length) refuse(`開発記録のチェックで止めた。直してコミットしてから、もう一度実行する。${NL}${errors.map((e) => `- ${e}`).join(NL)}`);
}

async function stop(input, top) {
  if (input.stop_hook_active) return;
  const { data, save } = memory(input.session_id);
  // 事実は、区切りごとに保存する（途中で落ちても、ここまでの事実が残る）
  const { f } = saveFacts({ cwd: top, session: input.session_id, ai: aiOf(input) });
  const head = git(["rev-parse", "HEAD"], { cwd: top });
  // 始まりから何も変えていない（質問だけなど）・同じコミットでもう知らせた、なら黙る
  if (!data.print || data.print === print(top) || data.told === head) return;
  const made = f.key && f.changed.some(needsRecord) ? await syncRecord({ cwd: top, session: input.session_id, ai: aiOf(input), create: true, deep: false }) : null;
  const errors = check(collect({ cwd: top, worktree: true }));
  if (!errors.length) return;
  save({ ...data, told: head });
  const about = made?.created ? `${NL}事実を入れた記録を作った：${made.path}。判断と理由・問題と原因・確かめたこと・未検証・次の再開地点を書く` : made?.path ? `${NL}この作業の記録：${made.path}` : "";
  refuse(`作業の区切りなら、開発記録を書いてから終える。まだ途中なら、このまま終えてよい（同じ知らせは、次にコミットするまで出ない）。${about}${NL}${errors.map((e) => `- ${e}`).join(NL)}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) {
  let raw = "";
  try {
    if (!process.stdin.isTTY) raw = readFileSync(0, "utf8");
    if (process.env.NEMU_HOOK_FAIL === process.argv[2]) throw new Error("試験のための失敗"); // 失敗したときの動きを試す（厳しくなる側だけ）
    const input = JSON.parse(raw || "{}");
    // 別の worktree で動いているときは、そちらを見る。ほかのリポジトリにいるときは、このファイルのある場所を使う
    if (input.cwd && !existsSync(input.cwd)) input.cwd = here; // 片づけた作業場所にいるときなど
    let top = input.cwd ? git(["rev-parse", "--show-toplevel"], { cwd: input.cwd, quiet: true }) : null;
    const common = (cwd) => git(["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, quiet: true });
    if (!top || common(top) !== common(here)) top = here;
    process.chdir(top);
    const run = { start, tool, stop }[process.argv[2]];
    if (run) await run(input, top);
  } catch (e) {
    noteFailure(process.argv[2], e);
    if (process.argv[2] === "tool" && looksLikeWrite(raw)) refuse(`止めた：フックが失敗し、書き込んでよい操作か確かめられなかった（${scrub(e?.message ?? e, 200)}）。読むだけの操作は続けられる。直らなければ本人に知らせる`);
  }
}
