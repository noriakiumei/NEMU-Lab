// Claude Code のフック（.claude/settings.json）。どの PC でも、リポジトリを clone すれば動く。
// - start：セッションの始まりに、Git の状態・いちばん新しい開発記録・未解決の問題の見出しを渡す
// - push：git push・gh pr create の前に開発記録の更新漏れを見て、漏れがあれば止めて理由を返す
// フックの失敗で作業を止めないように、予期しないエラーのときは黙って通す（最後の確認は CI がする）。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PROGRESS, check, collect } from "./check.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
process.chdir(root);
const git = (...args) => {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
};

/** 先頭から n 件の「## 」の節 */
export const latest = (text, n = 1) => text.split(/^(?=## )/m).slice(1, 1 + n).join("").trim();

function start() {
  const progress = latest(readFileSync(PROGRESS, "utf8"), 1).slice(0, 4000);
  const issues = readFileSync("docs/architecture-v2/KNOWN_ISSUES.md", "utf8").split(/^(?=## )/m).slice(1)
    .filter((s) => !/対応状況[^\n]*?(TESTED|RESOLVED|CLOSED|WONT_FIX|IMPLEMENTED)/.test(s)).map((s) => s.split("\n")[0].replace(/^## /, "- "));
  console.log([
    "NEMU-Lab の作業を始める前の確認（AGENTS.md の「開発記録」）。書き込んでよいリモートは origin（noriakiumei/NEMU-Lab）だけ。",
    `## Git\n${git("status", "-sb")}\n${git("log", "--oneline", "-5")}\npush 先：${git("remote", "get-url", "--push", "origin")}`,
    `## いちばん新しい開発記録（${PROGRESS}）\n${progress}`,
    `## 未解決の問題（docs/architecture-v2/KNOWN_ISSUES.md）\n${issues.join("\n") || "なし"}`,
  ].join("\n\n"));
}

function push() {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const command = String(input?.tool_input?.command ?? "");
  if (!/\bgit\b[^\n;&|]*\bpush\b|\bgh\s+pr\s+create\b/.test(command)) return;
  if (!git("rev-parse", "--verify", "origin/main")) return;
  const errors = check(collect({ base: "origin/main" }));
  if (!errors.length) return;
  console.error(`開発記録のチェックで止めた。直してコミットしてから、もう一度実行する。\n${errors.map((e) => `- ${e}`).join("\n")}`);
  process.exit(2);
}

try {
  if (process.argv[2] === "start") start();
  else if (process.argv[2] === "push") push();
} catch {
  // 上の説明のとおり、黙って通す
}
