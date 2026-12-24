// 手元の作業場所（worktree とブランチ）を調べる。finish・pause が、消してよいか・残っている変更がないかを決めるのに使う。
// どれも cwd（そのリポジトリのどこか）で git を動かす。テストは一時的なリポジトリで試す。
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import * as local from "../local.mjs";
import { git } from "./sh.mjs";

const shown = (p) => p && resolve(p).replace(/\\/g, "/").toLowerCase();
const list = (cwd) => (git(["worktree", "list", "--porcelain"], { cwd }) ?? "").split(/\n\n+/).filter(Boolean).map((block) => ({
  path: /^worktree (.+)$/m.exec(block)?.[1],
  branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? null,
}));

/** ブランチを持っている worktree と、その .git（予約の控えの置き場所） */
export function worktreeOf(branch, cwd) {
  const w = list(cwd).find((t) => t.branch === branch);
  return w ? { ...w, gitDir: git(["rev-parse", "--absolute-git-dir"], { cwd: w.path }) } : null;
}

/** 残っている変更（コミットしていない・push していない）を言葉で返す。なければ null。先に fetch する */
export function unsaved(branch, cwd) {
  const w = list(cwd).find((t) => t.branch === branch);
  if (w && git(["status", "--porcelain"], { cwd: w.path })) return `コミットしていない変更が ${w.path.replace(/\\/g, "/")} にある`;
  if (!git(["rev-parse", "--verify", `refs/heads/${branch}`], { cwd, quiet: true })) return null;
  git(["fetch", "--quiet", "origin"], { cwd });
  const remote = git(["rev-parse", "--verify", `refs/remotes/origin/${branch}`], { cwd, quiet: true });
  const ahead = +git(["rev-list", "--count", branch, "--not", remote ? `origin/${branch}` : "origin/main", "origin/main"], { cwd });
  return ahead ? `push していないコミットが ${ahead} 件、${branch} にある` : null;
}

/** ブランチの中身が、最新の origin/main にすべて入っているか（手元の main は古いことがあるので見ない）。fetch は呼ぶ側 */
export const merged = (branch, cwd) => !!git(["rev-parse", "--verify", `refs/heads/${branch}`], { cwd, quiet: true }) && git(["merge-base", "--is-ancestor", `refs/heads/${branch}`, "origin/main"], { cwd, quiet: true }) !== null;

/** Git が無視するもののうち、消しても作り直せるもの。ここにないものは、作り直せないとみなす。リポジトリだけのものは local.mjs の REBUILDABLE に足す（パスの正規表現。フォルダは / で終わる） */
const REBUILDABLE = [/(^|\/)(node_modules|target|dist|coverage|__pycache__|\.pytest_cache|\.ruff_cache|\.mypy_cache|\.vite)\//, /\.(pyc|tsbuildinfo)$/, /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/, ...(local.REBUILDABLE ?? [])];

/** Git が無視していて、作り直せると分かっていないファイル・フォルダ。調べられなければ null。git worktree remove は、これを確かめずに消す */
export function precious(path) {
  const out = git(["status", "--porcelain", "-z", "--ignored=matching", "--untracked-files=all"], { cwd: path, quiet: true });
  return out === null ? null : out.split("\0").filter((l) => l.startsWith("!! ")).map((l) => l.slice(3)).filter((f) => !REBUILDABLE.some((r) => r.test(f)));
}

/**
 * worktree を消す。調べてから消すまでに変わったかもしれないので、直前にもう一度確かめる。
 * 返すのは { removed, why }（why は消さなかった理由）。fetch は呼ぶ側
 */
export function removeWorktree({ branch, path, main, here }) {
  const plan = cleanupPlan({ worktree: worktreeOf(branch, main)?.path, main, here, isMerged: merged(branch, main), left: unsaved(branch, main), ignored: precious(path) });
  if (!plan.remove) return { removed: false, why: plan.why };
  git(["worktree", "remove", path], { cwd: main }); // --force は付けない。消せないものは残す
  return { removed: true, why: "" };
}

/**
 * 予約を終えたあと、手元の何を片づけてよいか。
 * worktree：そのブランチの worktree（なければ null）。main：元のフォルダ。here：今いるフォルダ。
 * ignored：precious の結果（null なら調べられなかった）
 * 消すのは、main に入り・残っている変更も作り直せないファイルもなく・今いるところでも元のフォルダでもない worktree と、そのブランチだけ
 */
export function cleanupPlan({ worktree, main, here, isMerged, left, ignored = null }) {
  if (left) return { remove: false, why: left };
  if (!worktree) return { remove: false, branchOnly: isMerged, why: isMerged ? "" : "まだ main に入っていない" };
  if (shown(worktree) === shown(main)) return { remove: false, why: "元のフォルダなので残す" };
  if (!isMerged) return { remove: false, why: "まだ main に入っていない" };
  if (shown(worktree) === shown(here)) return { remove: false, why: "今いる作業場所なので残す（元のフォルダから finish すると片づく）" };
  if (!ignored) return { remove: false, why: "Git が無視しているファイルを調べられなかった" };
  if (ignored.length) return { remove: false, why: `Git の管理の外に、作り直せないかもしれないファイルがある：${ignored.slice(0, 10).join("、")}${ignored.length > 10 ? ` ほか ${ignored.length - 10} 件` : ""}。要るものを移すか、要らないと確かめて消してから、もう一度 finish する` };
  return { remove: true, why: "" };
}

/** base から変わったファイル。rename は前と後の両方を数える（overlap で、名前を変えたファイルとの重なりを見落とさない）。取れなければ null（変更がないのと同じにしない） */
export function changedWithRenames({ base = "origin/main", head, cwd } = {}) {
  if (cwd && !existsSync(cwd)) return null; // 手で消した worktree が一覧に残っている
  const from = git(["merge-base", base, head ?? "HEAD"], { cwd, quiet: true });
  if (!from) return null;
  const lines = (args) => git(args, { cwd, quiet: true })?.split("\n").filter(Boolean) ?? null;
  const rows = lines(["diff", "--name-status", "-M", from, ...(head ? [head] : [])]);
  const extra = head ? [] : lines(["ls-files", "--others", "--exclude-standard", "--full-name", ":/"]);
  return rows && extra ? [...new Set([...rows.flatMap((r) => r.split("\t").slice(1)), ...extra])] : null;
}
