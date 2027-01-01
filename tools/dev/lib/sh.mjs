// git と gh を呼ぶ。シェルを通さないので、Issue の文字がコマンドとして動くことはない。
// GitHub への書き込みは、設定にあるリポジトリ（areas.json の repo）だけに限る。
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { config } from "./config.mjs";

export class Stop extends Error {}

/** 読むだけの指定（dev.mjs の --read-only か、環境変数 NEMU_READONLY=1）。.git の中の控え・下書き・記録も書かない */
export const readOnly = () => /^(1|true)$/i.test(process.env.NEMU_READONLY ?? "");

function run(file, args, { input, cwd, quiet = false } = {}) {
  // 読むだけのときは、git status が index を書き直すのも止める
  const r = spawnSync(file, args, { input, cwd, encoding: "utf8", maxBuffer: 1 << 28, windowsHide: true, ...(readOnly() ? { env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } } : {}) });
  if (r.error) throw new Stop(`${file} を動かせない：${r.error.message}`);
  if (r.status !== 0) {
    if (quiet) return null;
    const e = new Stop(`${file} ${args.slice(0, 3).join(" ")} が失敗した：${(r.stderr || r.stdout).trim().slice(0, 600)}`);
    e.output = `${r.stdout}${r.stderr}`;
    throw e;
  }
  return r.stdout;
}

export const git = (args, opt) => run("git", ["-c", "core.quotepath=off", ...args], opt)?.replace(/\s+$/, "") ?? null;
export const gh = (args, opt) => run("gh", args, opt);
export const api = (method, path, body, opt = {}) => {
  const out = gh(["api", "--method", method, `repos/${config.repo}/${path}`, ...(body ? ["--input", "-"] : [])], { ...opt, input: body && JSON.stringify(body) });
  return out ? JSON.parse(out) : null;
};
/** gh をそのまま動かし、失敗しても出力を返す。GraphQL の部分的な応答（data と errors の両方）を読むため */
export function ghRaw(args, { input } = {}) {
  const r = spawnSync("gh", args, { input, encoding: "utf8", maxBuffer: 1 << 28, windowsHide: true });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", error: r.error?.message ?? null };
}
export function graphql(query, variables = {}) {
  return JSON.parse(gh(["api", "graphql", "--input", "-"], { input: JSON.stringify({ query, variables }) })).data;
}

/** 動く Python。Windows では、python・python3 が Microsoft Store の空の入口のことがあるので、実際に動かして確かめる */
export function python() {
  const base = join(process.env.LOCALAPPDATA ?? "", "Programs/Python"), own = existsSync(base) ? readdirSync(base).filter((d) => /^Python3\d+$/.test(d)).map((d) => join(base, d, "python.exe")) : [];
  for (const [file, ...args] of [["python3"], ["py", "-3"], ["python"], ...own.map((p) => [p])]) {
    if (spawnSync(file, [...args, "-c", "print(42)"], { encoding: "utf8", windowsHide: true }).stdout?.trim() === "42") return [`"${file}"`, ...args].join(" ");
  }
  return null;
}

export const root = (cwd) => git(["rev-parse", "--show-toplevel"], { cwd });
/** 全部の worktree で共有する、コミットされない置き場所（.git の中） */
export const stateDir = () => join(resolve(git(["rev-parse", "--git-common-dir"])), "nemu-dev");
export const mainCheckout = () => dirname(resolve(git(["rev-parse", "--git-common-dir"])));

export function assertRepo() {
  const url = git(["remote", "get-url", "--push", "origin"], { quiet: true }) ?? "";
  const name = /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(url)?.[1];
  if (name?.toLowerCase() !== config.repo.toLowerCase()) throw new Stop(`origin の push 先が ${config.repo} ではない（${url || "なし"}）。書き込まずに止めた`);
}

export function worktrees() {
  return (git(["worktree", "list", "--porcelain"]) ?? "").split(/\n\n+/).filter(Boolean).map((block) => ({
    path: /^worktree (.+)$/m.exec(block)?.[1],
    branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? null,
  }));
}

/** base から変わったファイル。コミットしていないもの・新しいものも数える。
 * rename は前と後の両方を数える（名前を変えたら、元の場所の検査も選ぶ）。
 * 比べる元を読めないときは null（呼ぶ側は「分からない」として扱う。変わったものがないのと同じにしない） */
export function changedFiles({ base = "origin/main", head, cwd } = {}) {
  const from = git(["merge-base", base, head ?? "HEAD"], { cwd, quiet: true });
  if (!from) return null;
  const list = (args) => git(args, { cwd, quiet: true })?.split("\n").filter(Boolean) ?? null;
  const diff = list(["diff", "--name-only", "--no-renames", from, ...(head ? [head] : [])]);
  const extra = head ? [] : list(["ls-files", "--others", "--exclude-standard", "--full-name", ":/"]);
  return diff && extra ? [...new Set([...diff, ...extra])] : null;
}
