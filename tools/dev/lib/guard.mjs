// AI が打とうとしているコマンド・道具を見て、してはいけない書き込みを止める（フックから使う）。
// 見落としを減らすためのもので、完全な壁ではない。文章の中に出てくる名前（PR の本文など）では止めない。
import { config } from "./config.mjs";

const TEAM = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:)?(OyasumiDopaTec|p2hacks2026)\//i;
const WRITE_GROUPS = /^(issue|pr|label|release|workflow|run|secret|variable|cache|ruleset|repo)$/;
const NOTIFY = /__(request_review|post_to_thread|post_digest|sync_issue|split_issue|tidy_pr|link_pr|close_review)$/;

/** 外のサービスで、ほかの人に届く・見せる操作（共有・送信・予定への招待） */
const OUTWARD = /__(share_file|send_(e?mail|gmail_message|draft)|slack_\w*(send|post|schedule|create|update)\w*|(create|update|delete|respond_to)_event)$/;
const MCP_MERGE = /__(set_auto_merge|enable_\w*auto_merge|merge_pull_request)$/;
const MCP_READ = /__(get|list|read|search|fetch|view|download|query)_?/;

/** 認証情報の入るファイル。ひな形（.env.example など）は除く */
export const SECRET_FILE = /(^|\/)(\.env(\.(?!(example|sample|template)$)[\w.-]+)?|\.dev\.vars(\.(?!(example|sample|template)$)[\w.-]+)?|\.credentials\.json|id_(rsa|ed25519|ecdsa))$|(^|\/)\.codex\/auth\.json$|\.(pem|pfx|p12)$/i;
/** 中身を読まない・出さないので、認証情報のファイルの名前を書いてよいコマンド */
const NAME_ONLY = /^(ls|dir|test|\[|\[\[|stat|find|echo|printf|test-path|get-childitem|get-item)$/;
/** 値が文章の引数（中に出てくるファイルの名前は、読むファイルではない） */
const TEXT_FLAG = /^(-m|--message|-t|--title|-b|--body|--notes|--next|--reason)$/;
const secretArg = (a) => !/\s/.test(a) && SECRET_FILE.test(a.replace(/^[<>@]+/, "").replace(/\\/g, "/").replace(/[*?]+$/, ""));

/** 認証情報のファイルを読む・写す・コミットするコマンドか。プログラムの中から読むもの（node --env-file など）は止められない */
export function touchesSecret(name, args) {
  const to = args.findIndex((a) => /^>{1,2}$/.test(a));
  if (to >= 0 && secretArg(args[to + 1] ?? "")) return true; // 書き込む先
  if (NAME_ONLY.test(name) && !(name === "find" && args.some((a) => /^-(exec|execdir|delete|ok)$/.test(a)))) return false;
  let list = args.filter((a, i) => !TEXT_FLAG.test(args[i - 1] ?? ""));
  if (name === "git") {
    while (list[0]?.startsWith("-")) list.splice(0, /^(-C|-c|--git-dir|--work-tree)$/.test(list[0]) ? 2 : 1);
    const sub = list.shift();
    if (/^(check-ignore|ls-files|rm|status)$/.test(sub ?? "")) return false;
    if (sub === "grep") list = list.filter((a, i) => i !== list.findIndex((x) => !x.startsWith("-")));
    list = list.map((a) => a.split(":").pop()); // git show HEAD:.env
  } else if (name === "select-string") {
    const at = list.findIndex((a) => /^-pattern$/i.test(a));
    list = at >= 0 ? list.filter((a, i) => i !== at + 1) : list.filter((a, i) => i !== list.findIndex((x, k) => !x.startsWith("-") && !/^-path$/i.test(list[k - 1] ?? "")));
  } else if (/^(grep|egrep|rg)$/.test(name)) list = list.filter((a, i) => i !== list.findIndex((x) => !x.startsWith("-")));
  else if (/^(cp|copy|copy-item)$/.test(name)) { const plain = list.filter((a) => !a.startsWith("-")); list = plain.slice(0, -1); } // ひな形から作るのは通す
  return list.some(secretArg);
}

/** Claude Code（Edit・Write・NotebookEdit）と Codex（apply_patch）が書こうとしているファイル */
export function editedFiles(tool, input = {}) {
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return [input.file_path ?? input.notebook_path].filter(Boolean);
  if (tool !== "apply_patch") return [];
  return [...String(input.command ?? input.input ?? input.patch ?? "").matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+?)\s*$/gm)].map((m) => m[1]);
}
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
  return list.map((w) => { while (w.length && /^(\w+=.*|if|then|elif|else|while|until|do|!|time)$/s.test(w[0])) w.shift(); return w; }).filter((w) => w.length);
}

/**
 * input：道具に渡す中身。edits：書こうとしているファイル [{ path, main }]（main：main のままの元のフォルダの中か。hook.mjs が調べる）
 * branchOf：フォルダ → そこのブランチ（cd・git -C の行き先を見る）
 */
export function judge({ tool = "", command = "", branch: own = "", input = {}, edits = [], branchOf = () => "" }) {
  if (tool.startsWith("mcp__")) {
    if (NOTIFY.test(tool)) return "Discord に知らせる道具は、NEMU-Lab では使わない（チームの通知先に届く）";
    if (MCP_MERGE.test(tool)) return "マージ・自動マージは、道具からしない。dev.mjs ci が出したコマンドで入れる";
    if (OUTWARD.test(tool)) return "ほかの人に届く操作（共有・送信・予定の招待）は、開発の作業ではしない";
    if (!MCP_READ.test(tool) && (TEAM.test(`${input.owner ?? ""}/${input.repo ?? ""}`) || TEAM.test(String(input.repository ?? input.repo ?? "")))) return "チーム版・大会版の GitHub に書き込まない";
  }
  for (const e of edits) {
    if (SECRET_FILE.test(e.path.replace(/\\/g, "/"))) return "認証情報の入るファイルは、AI が書かない";
    if (e.main) return "元のフォルダ（main）のファイルは直さない。dev.mjs start で専用の作業場所を作り、そちらのファイルを直す";
  }
  if (tool === "apply_patch") return null; // 中身はコマンドではなく、直す文章
  let dir = ""; // cd の行き先
  const into = (d) => (!dir || /^([A-Za-z]:)?[\\/]/.test(d) ? d : `${dir}/${d}`);
  for (const [first, ...args] of commands(command)) {
    const name = first.replace(/\\/g, "/").split("/").pop().replace(/\.(exe|cmd)$/i, "").toLowerCase();
    if (/^(cd|pushd|set-location|push-location)$/.test(name)) { const d = args.find((a) => !a.startsWith("-")); if (d) dir = into(d); continue; }
    if (touchesSecret(name, args)) return "認証情報の入るファイルを、読まない・写さない・コミットしない";
    if (args.some((a) => /^https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\//.test(a))) return "Discord の Webhook には送らない";
    if (name === "git") {
      const rest = [...args];
      let at = dir;
      while (rest[0]?.startsWith("-")) { if (rest[0] === "-C") at = into(rest[1] ?? ""); rest.splice(0, /^(-C|-c|--git-dir|--work-tree)$/.test(rest[0]) ? 2 : 1); }
      const branch = (at && branchOf(at)) || own;
      if (rest[0] === "remote" && rest[1] === "set-url" && rest.includes("upstream") && rest.includes("--push") && !rest.includes("DISABLED_NO_PUSH")) return "upstream（チーム版）の push 先を有効にしない";
      const flag = (re) => rest.slice(1).some((a) => re.test(a));
      if (rest[0] === "worktree" && rest[1] === "remove" && flag(/^(--force|-f+)$/)) return "作業場所を力ずくで消さない（ほかの人の変更が残っているかもしれない）。dev.mjs finish を使う";
      if (rest[0] === "stash" && /^(drop|clear|pop)$/.test(rest[1] ?? "")) return "stash はすべての作業場所で共通なので、消さない・取り出して消さない（戻すのは git stash apply <SHA>）";
      if (branch === "main" && ((rest[0] === "reset" && flag(/^--hard$/)) || (rest[0] === "clean" && flag(/^(--force|-[a-zA-Z]*f[a-zA-Z]*)$/)) || (rest[0] === "checkout" && flag(/^(--|\.)$/)) || (rest[0] === "restore" && !flag(/^(--staged|-S)$/)))) return "元のフォルダ（main）の変更を捨てない。自分のものか、本人に確かめる";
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
      if (at >= 0) args.splice(at, 2); // gh pr -R x merge の形でも、操作の名前を見つける
      const [group, action] = args;
      const reads = /^(list|view|status|checks|diff|checkout|clone|download|watch)$/;
      const target = repo ?? args.slice(2).find((a) => TEAM.test(a));
      if (group === "api") {
        const path = args.find((a, i) => i > 0 && /^\/?repos\//.test(a)) ?? "";
        const method = (args[args.findIndex((a) => a === "-X" || a === "--method") + 1] ?? "").toUpperCase();
        const explicit = args.some((a) => a === "-X" || a === "--method");
        const writes = explicit ? method !== "GET" : args.some((a) => /^(-f|-F|--field|--raw-field|--input)$/.test(a));
        if (writes && TEAM.test(path.replace(/^\/?repos\//, ""))) return "チーム版・大会版の GitHub に書き込まない";
        if (writes && /\/pulls\/[^/]+\/merge$/.test(path)) return "マージは API からしない。dev.mjs ci が出したコマンドで入れる";
        if (args.some((a) => /\b(mergePullRequest|enablePullRequestAutoMerge)\b/.test(a))) return "マージ・自動マージは API からしない";
        if (writes && /\/(rulesets(\/|$)|branches\/.+\/protection)/.test(path)) return "GitHub のルール（main を守る設定）は、本人が変える";
        // {owner}/{repo} は gh の既定のリポジトリに置き換わる（下と同じ理由）。commands() は { } で切るので、repos/ だけが残る
        if (writes && /^\/?repos\/(\{|$)/.test(path) && !repo) return `gh の既定のリポジトリは upstream（チーム版）になることがある。{owner}/{repo} を使わず repos/${config.repo}/… と書く`;
      } else if (target && TEAM.test(target) && !reads.test(action ?? "")) return "チーム版・大会版の GitHub に書き込まない";
      // 書き先を書かない gh は、upstream という名前のリモートがあると、チーム版を既定に選ぶ（gh の決まり）。
      // 書き込みは、-R か URL で書き先を名指しする（読むだけ・手元の設定は通す）
      else if (!target && WRITE_GROUPS.test(group ?? "") && !reads.test(action ?? "") && !/^(set-default|clone|fork)$/.test(action ?? "")
        && !args.slice(2).some((a) => /^https:\/\/github\.com\/[^/]+\/[^/]+/i.test(a))) return `書き先のリポジトリを名指しする（-R ${config.repo}）。このフォルダの gh は upstream（チーム版）を既定に選ぶことがある`;
      if (group === "pr" && action === "merge") {
        if (args.some((a) => /^--(auto|admin)(=(?!false)|$)/.test(a))) return "自動マージ・決まりを飛ばすマージはしない";
        if (args.some((a) => /^(--(squash|rebase)(=(?!false)|$)|-[dmsr]*[sr][dmsr]*$)/.test(a))) return "squash・rebase でマージしない（履歴を残す）";
        if (!args.some((a) => /^--match-head-commit(=|$)/.test(a)) && !args.includes("--disable-auto")) return "確かめた SHA を固定してマージする（dev.mjs ci <番号> が出す --match-head-commit）";
      }
      if (group === "release" && !reads.test(action ?? "")) return "Releases には公開しない。インストーラーは Artifacts に置く";
      if (group === "repo" && action === "edit" && args.some((a) => a.startsWith("--visibility"))) return "リポジトリの公開の設定は、本人が変える";
      if (group === "repo" && /^(delete|transfer|archive|rename)$/.test(action ?? "")) return `${config.repo} そのものの削除・移動は、本人がする`;
    } else if ((name === "wrangler" && args[0] === "deploy") || (name === "npx" && args.includes("wrangler") && args.includes("deploy")) || (name === "npm" && args.includes("deploy"))) {
      return "本番へのデプロイはしない";
    }
  }
  return null;
}
