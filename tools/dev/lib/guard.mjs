// AI が打とうとしているコマンド・道具を見て、してはいけない書き込みを止める（フックから使う）。
// 見落としを減らすためのもので、完全な壁ではない。文章の中に出てくる名前（PR の本文など）では止めない。
import { config } from "./config.mjs";

const TEAM = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:)?(OyasumiDopaTec|p2hacks2026)\//i;
const WRITE_GROUPS = /^(issue|pr|label|release|workflow|run|secret|variable|cache|ruleset|repo)$/;
const NOTIFY = /__(request_review|post_to_thread|post_digest|sync_issue|split_issue|tidy_pr|link_pr|close_review)$/;

/** コマンドを、引用符を考えて分ける。ヒアドキュメントの中身は文章なので捨てる */
export function commands(text) {
  const src = text
    .replace(/<<-?\s*(['"]?)([\w-]+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2(?=\s|$)/g, "$3\n")
    .replace(/@(['"])\r?\n[\s\S]*?\r?\n\1@/g, " TEXT ");
  const list = [];
  let words = [], word = "", quote = null, some = false;
  const endWord = () => { if (some) words.push(word); word = ""; some = false; };
  const endCommand = () => { endWord(); if (words.length) list.push(words); words = []; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote) { if (c === quote) quote = null; else word += c; continue; }
    if (c === "'" || c === '"') { quote = c; some = true; }
    else if (/[;&|\n(){}]/.test(c)) endCommand();
    else if (/\s/.test(c)) endWord();
    else { word += c; some = true; }
  }
  endCommand();
  return list.map((w) => { while (w.length && /^\w+=/.test(w[0])) w.shift(); return w; }).filter((w) => w.length);
}

export function judge({ tool = "", command = "", branch = "" }) {
  if (tool.startsWith("mcp__") && NOTIFY.test(tool)) return "Discord に知らせる道具は、NEMU-Lab では使わない（チームの通知先に届く）";
  for (const [first, ...args] of commands(command)) {
    const name = first.replace(/\\/g, "/").split("/").pop().replace(/\.(exe|cmd)$/i, "").toLowerCase();
    if (args.some((a) => /^https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\//.test(a))) return "Discord の Webhook には送らない";
    if (name === "git") {
      const rest = [...args];
      while (rest[0]?.startsWith("-")) rest.splice(0, /^(-C|-c|--git-dir|--work-tree)$/.test(rest[0]) ? 2 : 1);
      if (rest[0] === "remote" && rest[1] === "set-url" && rest.includes("upstream") && rest.includes("--push") && !rest.includes("DISABLED_NO_PUSH")) return "upstream（チーム版）の push 先を有効にしない";
      if (rest[0] !== "push") continue;
      const plain = rest.slice(1).filter((a) => !a.startsWith("-"));
      const [remote, ...refs] = plain;
      if (remote && (remote === "upstream" || TEAM.test(remote))) return "チーム版・大会版には push しない";
      const all = rest.some((a) => a === "--all" || a === "--mirror");
      if (all) return "まとめての push（--all・--mirror）はしない。ブランチを名指しする";
      const targets = refs.length ? refs.map((r) => r.replace(/^\+/, "").split(":").pop().replace(/^refs\/heads\//, "")) : [branch];
      if (targets.some((t) => t === "main" || (t === "HEAD" && branch === "main"))) return "main に直接 push しない。ブランチを切って PR にする";
    } else if (name === "gh") {
      args.splice(0, args.length, ...args.flatMap((a) => /^-X./.test(a) ? ["-X", a.slice(2)] : a.startsWith("--method=") ? ["--method", a.slice(9)] : [a])); // くっつけた書き方も同じに見る
      const at = args.findIndex((a) => a === "-R" || a === "--repo");
      const repo = at >= 0 ? args[at + 1] : args.find((a) => a.startsWith("--repo="))?.slice(7);
      const [group, action] = args;
      const reads = /^(list|view|status|checks|diff|checkout|clone|download|watch)$/;
      const target = repo ?? args.slice(2).find((a) => TEAM.test(a));
      if (group === "api") {
        const path = args.find((a, i) => i > 0 && /^\/?repos\//.test(a)) ?? "";
        const method = (args[args.findIndex((a) => a === "-X" || a === "--method") + 1] ?? "").toUpperCase();
        const explicit = args.some((a) => a === "-X" || a === "--method");
        const writes = explicit ? method !== "GET" : args.some((a) => /^(-f|-F|--field|--raw-field|--input)$/.test(a));
        if (writes && TEAM.test(path.replace(/^\/?repos\//, ""))) return "チーム版・大会版の GitHub に書き込まない";
        if (writes && /\/(rulesets(\/|$)|branches\/.+\/protection)/.test(path)) return "GitHub のルール（main を守る設定）は、本人が変える";
        // {owner}/{repo} は gh の既定のリポジトリに置き換わる（下と同じ理由）。commands() は { } で切るので、repos/ だけが残る
        if (writes && /^\/?repos\/(\{|$)/.test(path) && !repo) return `gh の既定のリポジトリは upstream（チーム版）になることがある。{owner}/{repo} を使わず repos/${config.repo}/… と書く`;
      } else if (target && TEAM.test(target) && !reads.test(action ?? "")) return "チーム版・大会版の GitHub に書き込まない";
      // 書き先を書かない gh は、upstream という名前のリモートがあると、チーム版を既定に選ぶ（gh の決まり）。
      // 書き込みは、-R か URL で書き先を名指しする（読むだけ・手元の設定は通す）
      else if (!target && WRITE_GROUPS.test(group ?? "") && !reads.test(action ?? "") && !/^(set-default|clone|fork)$/.test(action ?? "")
        && !args.slice(2).some((a) => /^https:\/\/github\.com\/[^/]+\/[^/]+/i.test(a))) return `書き先のリポジトリを名指しする（-R ${config.repo}）。このフォルダの gh は upstream（チーム版）を既定に選ぶことがある`;
      if (group === "release" && !reads.test(action ?? "")) return "Releases には公開しない。インストーラーは Artifacts に置く";
      if (group === "repo" && action === "edit" && args.some((a) => a.startsWith("--visibility"))) return "リポジトリの公開の設定は、本人が変える";
      if (group === "repo" && /^(delete|transfer|archive|rename)$/.test(action ?? "")) return `${config.repo} そのものの削除・移動は、本人がする`;
    } else if ((name === "wrangler" && args[0] === "deploy") || (name === "npx" && args.includes("wrangler") && args.includes("deploy")) || (name === "npm" && args.includes("deploy"))) {
      return "本番へのデプロイはしない";
    }
  }
  return null;
}
