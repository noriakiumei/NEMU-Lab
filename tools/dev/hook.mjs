// Claude Code（.claude/settings.json）と Codex（.codex/hooks.json）の共通のフック。clone すれば、どの PC でも動く。
// - start：始まりに、この作業の状態と再開地点を短く渡す（目安 4 KB。lib/resume.mjs の brief）
// - tool ：書き込んではいけない先への操作を止める。git push・gh pr create の前に、開発記録の漏れを見る
// - stop ：区切りごとに、作業の事実を下書き（Git の管理の外）に保存する。コードを変えたのに記録がなければ、
//          事実を入れた記録を作り、書くことを 1 回だけ知らせる
// フックが動かないときは、同じことを CLI でする：dev.mjs brief・record --save・record
// 予期しないエラーでは作業を止めない（黙って通す）。最後の確認は CI がする。
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { judge } from "./lib/guard.mjs";
import { check, collect, needsRecord, warnings } from "./lib/records.mjs";
import { brief, saveFacts, syncRecord } from "./lib/resume.mjs";
import { git, stateDir } from "./lib/sh.mjs";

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

async function start(input, top) {
  // GitHub につながらなくても、手元の分は渡す
  let issues = "";
  try {
    const { load } = await import("./lib/github.mjs");
    const { brief: issueBrief } = await import("./lib/report.mjs");
    issues = issueBrief(load(), 5);
  } catch (e) { issues = `Issue は読めなかった（${e.message.slice(0, 120)}）。あとで node tools/dev/dev.mjs status で見る`; }
  console.log(brief({ cwd: top, session: input.session_id, ai: aiOf(input), issues }));
  memory(input.session_id).save({ print: print(top) });
}

function tool(input, top) {
  const command = String(input.tool_input?.command ?? "");
  const why = judge({ tool: String(input.tool_name ?? ""), command, branch: git(["branch", "--show-current"], { cwd: top, quiet: true }) ?? "" });
  if (why) return refuse(`止めた：${why}。本人がこの作業で頼んだ場合でも、本人に操作してもらう。`);
  if (!isPush(command) || !git(["rev-parse", "--verify", "origin/main"], { cwd: top, quiet: true })) return;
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
  try {
    let input = {};
    if (!process.stdin.isTTY) { try { input = JSON.parse(readFileSync(0, "utf8") || "{}"); } catch {} }
    // 別の worktree で動いているときは、そちらを見る。ほかのリポジトリにいるときは、このファイルのある場所を使う
    let top = input.cwd ? git(["rev-parse", "--show-toplevel"], { cwd: input.cwd, quiet: true }) : null;
    const common = (cwd) => git(["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, quiet: true });
    if (!top || common(top) !== common(here)) top = here;
    process.chdir(top);
    const run = { start, tool, stop }[process.argv[2]];
    if (run) await run(input, top);
  } catch {
    // 上の説明のとおり、黙って通す
  }
}
