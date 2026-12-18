// 手元の作業場所（worktree とブランチ）を調べる。finish・pause が、消してよいか・残っている変更がないかを決めるのに使う。
// どれも cwd（そのリポジトリのどこか）で git を動かす。テストは一時的なリポジトリで試す。
import { resolve } from "node:path";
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

/**
 * 予約を終えたあと、手元の何を片づけてよいか。
 * worktree：そのブランチの worktree（なければ null）。main：元のフォルダ。here：今いるフォルダ。
 * 消すのは、main に入り・残っている変更がなく・今いるところでも元のフォルダでもない worktree と、そのブランチだけ
 */
export function cleanupPlan({ worktree, main, here, isMerged, left }) {
  if (left) return { remove: false, why: left };
  if (!worktree) return { remove: false, branchOnly: isMerged, why: isMerged ? "" : "まだ main に入っていない" };
  if (shown(worktree) === shown(main)) return { remove: false, why: "元のフォルダなので残す" };
  if (!isMerged) return { remove: false, why: "まだ main に入っていない" };
  if (shown(worktree) === shown(here)) return { remove: false, why: "今いる作業場所なので残す（元のフォルダから finish すると片づく）" };
  return { remove: true, why: "" };
}

/** base から変わったファイル。rename は前と後の両方を数える（overlap で、名前を変えたファイルとの重なりを見落とさない） */
export function changedWithRenames({ base = "origin/main", head, cwd } = {}) {
  const from = git(["merge-base", base, head ?? "HEAD"], { cwd, quiet: true });
  if (!from) return [];
  const rows = (git(["diff", "--name-status", "-M", from, ...(head ? [head] : [])], { cwd, quiet: true }) ?? "").split("\n").filter(Boolean);
  const files = rows.flatMap((r) => r.split("\t").slice(1));
  if (!head) files.push(...(git(["ls-files", "--others", "--exclude-standard", "--full-name", ":/"], { cwd, quiet: true }) ?? "").split("\n").filter(Boolean));
  return [...new Set(files)];
}
