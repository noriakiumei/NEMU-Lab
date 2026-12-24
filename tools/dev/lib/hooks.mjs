// フック（hook.mjs）の中身。始まり・道具の前・区切りで動く。失敗したときの扱いは hook.mjs。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DIRECT } from "../local.mjs";
import { editedFiles, judge } from "./guard.mjs";
import { bodyErrors, check, collect, needsRecord, warnings } from "./records.mjs";
import { brief, saveFacts, syncRecord } from "./resume.mjs";
import { git, mainCheckout, readOnly, stateDir } from "./sh.mjs";

export const here = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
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
  return { data, save: (d) => { if (readOnly()) return; mkdirSync(stateDir(), { recursive: true }); writeFileSync(file, JSON.stringify(d)); } };
}

/** main に直接入れてよいファイル（local.mjs の DIRECT）か */
// AI への指示になるもの（どの深さの AGENTS.md・CLAUDE.md、. で始まるフォルダ）は、一覧に当たっても入れない
export const isDirect = (file, list = DIRECT) => { const f = file.replace(/\\/g, "/"); return !/(^|\/)(\.|(agents|claude)(\.local)?\.md$)/i.test(f) && list.some((re) => re.test(f)); };
/** main から push すると入るものが、直接入れてよいファイルだけか。分からなければ false */
export function directOnly(top, list = DIRECT, run = git) {
  if (!list.length || run(["branch", "--show-current"], { cwd: top, quiet: true }) !== "main") return false;
  // コミットごとに見る（あとのコミットで元に戻したものも、履歴には入るため）
  const out = run(["log", "-m", "--no-renames", "--format=", "--name-only", "origin/main..HEAD"], { cwd: top, quiet: true });
  const files = out?.split("\n").filter(Boolean) ?? [];
  return files.length > 0 && files.every((f) => isDirect(f, list));
}

/** main に直接入れてよい push か。コマンドの全体がこの形のときだけ（ほかのブランチを入れる・消す・別の場所へ移る書き方を通さない） */
const DIRECT_PUSH = /^\s*git push( -q| --quiet)?( origin( main| HEAD:main)?)?\s*$/;
export function directPush({ command, cwd, top, list = DIRECT, run = git }) {
  if (!DIRECT_PUSH.test(command)) return false;
  const common = (d) => run(["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: d, quiet: true });
  return !!common(top) && common(cwd) === common(top) && directOnly(top, list, run);
}

/** 書こうとしているファイルが、main のままの元のフォルダの中か。Git が無視するもの・.git の中は数えない */
export function inMain(file, { cwd, main = mainCheckout(), run = git } = {}) {
  const norm = (p) => resolve(p).replace(/\\/g, "/").toLowerCase(), full = isAbsolute(file) ? file : join(cwd, file);
  if (!norm(full).startsWith(`${norm(main)}/`) || norm(full).startsWith(`${norm(main)}/.git/`)) return false;
  // 元のフォルダの中に作られた worktree（.claude/worktrees/ など）は、元のフォルダではない
  let dir = dirname(full);
  while (!existsSync(dir)) dir = dirname(dir);
  if (norm(run(["rev-parse", "--show-toplevel"], { cwd: dir, quiet: true }) ?? main) !== norm(main)) return false;
  if (run(["branch", "--show-current"], { cwd: main, quiet: true }) !== "main") return false;
  if (isDirect(relative(resolve(main), full))) return false;
  return run(["check-ignore", "-q", full], { cwd: main, quiet: true }) === null;
}

export async function start(input, top) {
  // GitHub につながらなくても、手元の分は渡す
  let issues = "";
  try {
    const { load } = await import("./github.mjs");
    const { brief: issueBrief } = await import("./report.mjs");
    issues = issueBrief(load(), 5);
  } catch (e) { issues = `Issue は読めなかった（${e.message.slice(0, 120)}）。あとで node tools/dev/dev.mjs status で見る`; }
  console.log(brief({ cwd: top, session: input.session_id, ai: aiOf(input), issues }));
  memory(input.session_id).save({ print: print(top) });
}

export function tool(input, top) {
  const name = String(input.tool_name ?? ""), command = String(input.tool_input?.command ?? ""), at = input.cwd ?? top;
  const edits = editedFiles(name, input.tool_input).map((path) => ({ path, main: inMain(path, { cwd: at }) }));
  const place = (dir) => resolve(at, dir.replace(/^(~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|\$USERPROFILE)(?=[\\/]|$)/i, () => homedir()).replace(/^\/([a-zA-Z])\//, "$1:/"));
  const why = judge({ tool: name, ai: aiOf(input), command, input: input.tool_input ?? {}, edits, direct: directPush({ command, cwd: at, top }), branch: git(["branch", "--show-current"], { cwd: top, quiet: true }) ?? "",
    isRef: (dir, n) => { try { return [n, `origin/${n}`].some((r) => git(["rev-parse", "--verify", "--quiet", "--end-of-options", `${r}^{commit}`], { cwd: place(dir), quiet: true })); } catch { return null; } },
    branchOf: (dir) => { try { return git(["branch", "--show-current"], { cwd: place(dir), quiet: true }) ?? ""; } catch { return ""; } } });
  const hint = DIRECT.length && /^main に直接/.test(why ?? "") ? "計画やメモ（local.mjs の DIRECT）だけなら、コミットを済ませてから「git push origin main」だけを打つ（マージのコミットがあれば rebase する）。" : "";
  if (why) return refuse(`止めた：${why}。${hint}${edits.some((e) => e.main) ? "" : "本人がこの作業で頼んだ場合でも、本人に操作してもらう。"}`);
  // PR・Issue・コメントの本文は、GitHub に載る前に見る（読めるファイルだけ。変数で書いた場所は分からない）
  if (/\bgh\s+(pr|issue)\s+(create|edit|comment|review)\b/.test(command)) for (const m of command.matchAll(/(?:--body-file|-F)[=\s]+(?:"([^"$]+)"|'([^']+)'|([^\s"'$;|&]+))/g)) {
    let body = "";
    try { body = readFileSync(place(m[1] ?? m[2] ?? m[3]), "utf8"); } catch {}
    const errors = bodyErrors(body);
    if (errors.length) return refuse(errors.map((e) => `- ${e}`).join(NL));
  }
  if (name === "apply_patch" || !isPush(command) || !git(["rev-parse", "--verify", "origin/main"], { cwd: top, quiet: true })) return;
  const found = collect({ cwd: top });
  for (const w of warnings(found)) console.error(`注意：${w}`);
  const errors = check(found);
  if (errors.length) refuse(`開発記録のチェックで止めた。直してコミットしてから、もう一度実行する。${NL}${errors.map((e) => `- ${e}`).join(NL)}`);
}

export async function stop(input, top) {
  if (input.stop_hook_active || readOnly()) return; // 読むだけのセッションでは、下書きも記録も書かない
  const { data, save } = memory(input.session_id);
  // 事実は、区切りごとに保存する（途中で落ちても、ここまでの事実が残る）
  const { f } = saveFacts({ cwd: top, session: input.session_id, ai: aiOf(input), wait: 3e3 });
  const head = git(["rev-parse", "HEAD"], { cwd: top });
  // 始まりから何も変えていない（質問だけなど）・同じコミットでもう知らせた、なら黙る
  if (!data.print || data.print === print(top) || data.told === head) return;
  // 手で打った record などが動いていて待ち切れないだけなら、記録はそちらが作る。知らせるほうは続ける
  const made = f.key && f.changed.some(needsRecord) ? await syncRecord({ cwd: top, session: input.session_id, ai: aiOf(input), create: true, deep: false, wait: 5e3 }).catch((e) => { if (e.code !== "ELOCKED") throw e; return null; }) : null;
  const errors = check(collect({ cwd: top, worktree: true }));
  if (!errors.length) return;
  save({ ...data, told: head });
  const about = made?.created ? `${NL}事実を入れた記録を作った：${made.path}。判断と理由・問題と原因・確かめたこと・未検証・次の再開地点を書く` : made?.path ? `${NL}この作業の記録：${made.path}` : "";
  refuse(`作業の区切りなら、開発記録を書いてから終える。まだ途中なら、このまま終えてよい（同じ知らせは、次にコミットするまで出ない）。${about}${NL}${errors.map((e) => `- ${e}`).join(NL)}`);
}

/** 別の worktree で動いているときは、そちらを見る。ほかのリポジトリにいるときは、このファイルのある場所を使う */
export async function run(kind, input) {
  if (input.cwd && !existsSync(input.cwd)) input.cwd = here; // 片づけた作業場所にいるときなど
  let top = input.cwd ? git(["rev-parse", "--show-toplevel"], { cwd: input.cwd, quiet: true }) : null;
  const common = (cwd) => git(["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, quiet: true });
  if (!top || common(top) !== common(here)) top = here;
  process.chdir(top);
  await { start, tool, stop }[kind]?.(input, top);
}
