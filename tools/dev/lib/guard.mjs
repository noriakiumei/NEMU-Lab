// AI が打とうとしているコマンド・道具を見て、してはいけない書き込みを止める（フックから使う）。
// 見落としを減らすためのもので、完全な壁ではない。文章の中に出てくる名前（PR の本文など）では止めない。
import { ALLOWED_TOOLS, TEAM_OWNERS } from "../local.mjs";
import { config } from "./config.mjs";

/** 読むだけにする GitHub の持ち主（local.mjs）。なければ、何にも当たらない */
const OWNERS = TEAM_OWNERS.length ? `(${TEAM_OWNERS.join("|")})` : "(?!)";
const TEAM = new RegExp(`^(?:https:\\/\\/(?:[^@/]+@)?github\\.com\\/|git@github\\.com:)?${OWNERS}\\/`, "i"), TEAM_ANY = new RegExp(`${OWNERS}\\/`, "i");
/** リポジトリの書き方（URL・ホスト付き・.git）をそろえて、このリポジトリかを見る */
const isLab = (r) => r.replace(/^(https:\/\/([^@/]+@)?github\.com\/|(ssh:\/\/)?git@github\.com[:/]|github\.com\/)/i, "").replace(/(\.git)?\/?$/, "").split("/").slice(0, 2).join("/").toLowerCase() === config.repo.toLowerCase();
const elsewhere = (r) => TEAM_ANY.test(r) ? "チーム版・大会版の GitHub に書き込まない" : `${config.repo} のほかのリポジトリに書き込まない`;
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
const TEXT_FLAG = /^(-a?m|--message|-t|--title|-b|--body|--notes|--next|--reason)$/;
/** 空白の入るものは文章とみなす。ただし C:/…・./…・~/… で始まるものはパス */
const secretArg = (a) => (!/\s/.test(a) || /^([A-Za-z]:|~|\.{0,2})[\\/][^\n]*$/.test(a)) && SECRET_FILE.test(a.replace(/^(-[a-zA-Z])?(\w+=)?[<>@]+/, "").replace(/\\/g, "/").replace(/[*?]+$/, ""));

/** git log・git diff が、中身を出さない指定だけか（知らない指定があれば、出すとみなす） */
const quiet = (sub, args) => args.filter((a) => a.startsWith("-")).every((a) => /^(--|-n|-\d+|--(oneline|stat|name-only|name-status|quiet|cached|staged|all|follow|graph|decorate)|--(format|pretty|since|until|max-count)=.*)$/.test(a))
  && (sub === "log" || args.some((a) => /^--(name-only|name-status|stat|quiet)$/.test(a)));

/** 認証情報のファイルを読む・写す・コミットするコマンドか。プログラムの中から読むもの（node --env-file など）は止められない */
export function touchesSecret(name, args) {
  if (NAME_ONLY.test(name) && !(name === "find" && args.some((a) => /^-(exec|execdir|delete|ok)$/.test(a)))) return false;
  let list = /^(cp|copy|copy-item)$/.test(name) ? [...args] : args.filter((a, i) => !TEXT_FLAG.test(args[i - 1] ?? ""));
  if (name === "git") {
    while (list[0]?.startsWith("-")) list.splice(0, /^(-C|-c|--git-dir|--work-tree)$/.test(list[0]) ? 2 : 1);
    const sub = list.shift();
    if (/^(check-ignore|ls-files|rm|status)$/.test(sub ?? "") || (/^(log|diff)$/.test(sub ?? "") && quiet(sub, list))) return false;
    if (sub === "grep") list = list.filter((a, i) => i !== list.findIndex((x) => !x.startsWith("-")));
    list = list.map((a) => a.split(":").pop()); // git show HEAD:.env
  } else if (name === "select-string") {
    const at = list.findIndex((a) => /^-pattern$/i.test(a));
    list = at >= 0 ? list.filter((a, i) => i !== at + 1) : list.filter((a, i) => i !== list.findIndex((x, k) => !x.startsWith("-") && !/^-path$/i.test(list[k - 1] ?? "")));
  } else if (/^(grep|egrep|rg)$/.test(name)) list = list.filter((a, i) => i !== list.findIndex((x) => !x.startsWith("-")));
  else if (/^(cp|copy|copy-item)$/.test(name)) {
    const dest = /^(-t|--target-directory|-destination)$/i, named = list.some((a) => dest.test(a)), skip = /^(-t|--target-directory|-destination|-erroraction|-filter)$/i;
    list = list.filter((a, i) => !a.startsWith("-") && !skip.test(list[i - 1] ?? ""));
    if (!named) list = list.slice(0, -1); // ひな形から作るのは通す
  }
  return list.some(secretArg);
}

/** Claude Code（Edit・Write・NotebookEdit）と Codex（apply_patch）が書こうとしているファイル */
export function editedFiles(tool, input = {}) {
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return [input.file_path ?? input.notebook_path].filter(Boolean);
  if (tool !== "apply_patch") return [];
  return [...String(input.command ?? input.input ?? input.patch ?? "").matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+?)\s*$/gm)].map((m) => m[1]);
}
const OPEN = Symbol("("), CLOSE = Symbol(")");
/** ヒアドキュメントの中身（文章）を捨てる */
const noHeredoc = (text) => text
    .replace(/<<-?\s*(['"]?)([\w-]+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2(?=\s|$)/g, "$3\n")
    .replace(/@(['"])\r?\n[\s\S]*?\r?\n\1@/g, " TEXT ");
/**
 * かっこの中の cd を、外に効かないものとして見てよいか。見てよいと分かるときだけで、少しでも怪しければ分けない（止める側）
 * - Claude Code の Bash だけ。Codex は Windows で中身が PowerShell でも Bash と名乗るかもしれず、PowerShell ではかっこの中の移動が外にも効く
 * - かっこの終わりを読み違えうる書き方（残ったヒアドキュメント・case・$'…'・${…} の式・バッククォート・行の続き）がない
 * - cd の行き先を $(…) で作っていない（中の行き先が、外の行き先になる）
 */
export function scoped(tool, ai, command) {
  if (tool !== "Bash" || ai !== "claude") return false;
  const text = noHeredoc(command).replace(/\$\{\w+\}/g, "");
  return !/<<|\bcase\b|\besac\b|\$'|\$\{|`|\\\r?\n|\b(set|push|pop)-location\b|\$null\b|\$env:/i.test(text) && !/\b(cd|pushd)\b[^;&|\n]*\$\(/.test(text);
}
/**
 * コマンドを、引用符・コメント・"$(…)" を考えて分ける。ヒアドキュメントの中身は文章なので捨てる。
 * esc：逃がす文字。Bash は \、PowerShell は `。どちらのシェルか分からないので、judge は両方で見る
 * marks：かっこ・$(…) の始まりと終わりに OPEN・CLOSE を入れる（中の cd は、外には効かない）
 */
export function commands(text, esc = "\\", marks = false) {
  const src = noHeredoc(text)
    .replace(/\$\{(\w+)\}/g, (_, n) => "$" + n); // 波かっこ付きの変数も同じに見る
  const list = [];
  /** 逃がす文字のところを読む。行の続きなら "" 、逃がさないなら null */
  const escaped = (at) => {
    if (src[at] !== esc) return null;
    const eol = /^\r?\n/.exec(src.slice(at + 1, at + 3));
    if (eol) return { text: "", next: at + eol[0].length };
    if (esc === "\\" && !/["'\s$;&|()<>#`\\]/.test(src[at + 1] ?? "")) return null; // C:\a のような区切り
    return { text: src[at + 1] === "\\" ? "\\\\" : src[at + 1] ?? "", next: at + 1 };
  };
  /** かっこの中を読む */
  const nest = (at, stop) => { if (marks) list.push(OPEN); const end = scan(at, stop); if (marks) list.push(CLOSE); return end; };
  /** at から stop まで（なければ終わりまで）を読み、止まった場所を返す */
  const scan = (at, stop) => {
    let words = [], word = "", some = false, k = at;
    const endWord = () => { if (some) words.push(word); word = ""; some = false; };
    const endCommand = () => { endWord(); if (words.length) list.push(words); words = []; };
    for (; k < src.length; k++) {
      const c = src[k], e = escaped(k);
      if (e) { word += e.text; some ||= !!e.text; k = e.next; }
      else if (c === stop) break;
      else if (c === "'") { const end = src.indexOf("'", k + 1); word += src.slice(k + 1, end < 0 ? undefined : end); some = true; k = end < 0 ? src.length : end; }
      else if (c === '"') {
        some = true;
        for (k++; k < src.length && src[k] !== '"'; k++) {
          const x = escaped(k), from = k;
          if (x) { word += x.text; k = x.next; }
          else if (src.startsWith("$(", k)) { k = nest(k + 2, ")"); word += src.slice(from, k + 1); } // 文字列の中の $(…) も、実際に動く
          else if (src[k] === "`") { k = nest(k + 1, "`"); word += src.slice(from, k + 1); }
          else word += src[k];
        }
      }
      else if (c === "#" && !some) { while (k + 1 < src.length && src[k + 1] !== "\n") k++; } // コメント
      else if (c === "(") { endCommand(); k = nest(k + 1, ")"); }
      else if (c === "`") { endCommand(); k = nest(k + 1, "`"); }
      else if (c === ">" || c === "<") { // リダイレクトは、くっつけて書いても 1 語にする（2>&1 は捨てる）
        if (/^\d$/.test(word)) { word = ""; some = false; }
        endWord();
        while (src[k + 1] === c) k++;
        if (/^&[\d-]/.test(src.slice(k + 1, k + 3))) k += 2; else words.push(c);
      }
      else if (/[;&|\n){}]/.test(c)) endCommand();
      else if (/\s/.test(c)) endWord();
      else { word += c; some = true; }
    }
    endCommand();
    return k;
  };
  scan(0);
  return list.map((w) => {
    for (; typeof w !== "symbol";) {
      if (/^(\w+=.*|if|then|elif|else|while|until|do|!|time|env|nohup|sudo|command|exec)$/s.test(w[0] ?? "")) w.shift();
      else if (w[0] === "timeout") { w.shift(); while (/^-|^\d+(\.\d+)?[smhd]?$/.test(w[0] ?? "")) w.splice(0, /^(-k|-s)$/.test(w[0]) ? 2 : 1); }
      else return w;
    }
    return w;
  }).filter((w) => typeof w === "symbol" || w.length);
}

/**
 * ai：claude か codex（分からなければ空。守りをゆるめる見方をしない）。input：道具に渡す中身。edits：書こうとしているファイル [{ path, main }]（main：main のままの元のフォルダの中か。hook.mjs が調べる）
 * direct：main に直接入れてよいファイル（local.mjs の DIRECT）だけの、決まった形の push か（hooks.mjs の directPush が調べる）
 * branchOf：フォルダ → そこのブランチ（cd・git -C の行き先を見る）。isRef：(フォルダ, 名前) → ブランチ・タグ・コミットの名前か（分からなければ null）
 */
export function judge({ tool = "", ai = "", command = "", branch = "", input = {}, edits = [], direct = false, branchOf = () => "", isRef = () => null }) {
  if (tool.startsWith("mcp__")) {
    if (NOTIFY.test(tool)) return "NEMU.ボットの道具は使わない（チームの Discord に届く）";
    if (MCP_MERGE.test(tool)) return "マージ・自動マージは、道具からしない。dev.mjs ci が出したコマンドで入れる";
    const guests = Object.entries(input).some(([k, v]) => /attendee|guest/i.test(k) && (Array.isArray(v) ? v.length : v)); // 予定に人を呼ぶと、招待が届く
    if (OUTWARD.test(tool) && (guests || !ALLOWED_TOOLS?.test(tool))) return "ほかの人に届く操作（共有・送信・予定の招待）は、開発の作業ではしない";
    if (!MCP_READ.test(tool) && (TEAM.test(`${input.owner ?? ""}/${input.repo ?? ""}`) || TEAM.test(String(input.repository ?? input.repo ?? "")))) return "チーム版・大会版の GitHub に書き込まない";
  }
  for (const e of edits) {
    if (SECRET_FILE.test(e.path.replace(/\\/g, "/"))) return "認証情報の入るファイルは、AI が書かない";
    if (e.main) return "元のフォルダ（main）のファイルは直さない。dev.mjs start で専用の作業場所を作り、そちらのファイルを直す";
  }
  if (tool === "apply_patch") return null; // 中身はコマンドではなく、直す文章
  const at = { command, nested: scoped(tool, ai, command), own: branch, direct, branchOf, isRef };
  return judgeShell({ ...at, esc: "\\" }) ?? judgeShell({ ...at, esc: "`" });
}

/** npm の引数が、本番へのデプロイを動かすか。テストの「--」のあとの deploy は、テストの名前（絞り込み）なので数えない */
function npmDeploys(args) {
  const cut = args.indexOf("--"), head = cut < 0 ? args : args.slice(0, cut);
  const run = head.findIndex((a) => /^(run(-script)?|rum|urn)$/.test(a)), script = head[run + 1] ?? ""; // run がなければ、はじめの語（npm test）
  const testing = cut >= 0 && !head.some((a) => /^(exec|x)$/.test(a)) && /^(test|t|tst)(:[\w:-]+)?$/.test(script) && !/deploy/.test(script);
  return (testing ? head : args).some((a, i, l) => a === "deploy" || (/^deploy/.test(a) && /^(run(-script)?|rum|urn)$/.test(l[i - 1] ?? "")));
}

/** シェルのコマンドを見る。止める理由か null */
function judgeShell({ command, nested, own, direct, branchOf, isRef, esc }) {
  let dir = ""; // cd の行き先
  let stack = [];
  const scopes = [];
  const into = (d) => (!dir || /^([A-Za-z]:|~|\$[\w:{}]+)?([\\/]|$)/.test(d) ? d : `${dir}/${d}`);
  // 同じコマンドの中で R=… と書いた変数は、中身に置き換えて見る
  const vars = new Map([...command.matchAll(/(?:^|[;&|\s])([A-Za-z_]\w*)=("[^"\n]*"|'[^'\n]*'|[^\s;&|"'()]+)/g)].map((m) => [m[1], m[2].replace(/^(["'])(.*)\1$/, "$2")]));
  const fill = (w) => w.replace(/\$(\w+|\{\w+\})/g, (all, n) => vars.get(n.replace(/[{}]/g, "")) ?? all);
  for (const raw of commands(command, esc, nested)) {
    if (raw === OPEN) { scopes.push([dir, [...stack]]); continue; }
    if (raw === CLOSE) { [dir, stack] = scopes.pop(); continue; }
    const words = raw.map((w) => fill(fill(w)));
    const files = words.filter((w, i) => /^[<>]$/.test(words[i - 1] ?? "")); // リダイレクトの先・元
    if (files.some(secretArg)) return "認証情報の入るファイルを、読まない・写さない・コミットしない";
    const [first = "", ...args] = words.filter((w, i) => !/^[<>]$/.test(w) && !/^[<>]$/.test(words[i - 1] ?? ""));
    const name = first.replace(/\\/g, "/").split("/").pop().replace(/\.(exe|cmd)$/i, "").toLowerCase();
    if (/^(popd|pop-location)$/.test(name)) { dir = stack.pop() ?? ""; continue; }
    if (/^(cd|pushd|set-location|push-location)$/.test(name)) { const d = args.find((a) => !a.startsWith("-")); if (/^pu/.test(name)) stack.push(dir); if (d) dir = into(d); continue; }
    const inner = /^(eval|iex|invoke-expression)$/.test(name) ? 0 : /^(bash|sh|zsh|pwsh|powershell|cmd)$/.test(name) ? args.findIndex((a) => /^(-\w*c|-command|\/{1,2}c)$/i.test(a)) : -1;
    if (inner >= 0) { // bash -c "…" の中
      const text = /^(eval|iex|invoke-expression)$/.test(name) ? args.join(" ") : name === "cmd" || /^p/.test(name) ? args.slice(inner + 1).join(" ") : args[inner + 1] ?? "";
      const why = judge({ command: text, direct, branch: (dir && branchOf(dir)) || own, branchOf: (d) => branchOf(into(d)), isRef: (d, n) => isRef(into(d), n) });
      if (why) return why;
      if (args.some(secretArg)) return "認証情報の入るファイルを、読まない・写さない・コミットしない"; // bash -c 'cat "$1"' _ .env
      continue;
    }
    if (touchesSecret(name, args)) return "認証情報の入るファイルを、読まない・写さない・コミットしない";
    if (args.some((a) => /^https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\//.test(a))) return "Discord の Webhook には送らない";
    if (name === "git") {
      const rest = [...args];
      let at = dir;
      while (rest[0]?.startsWith("-")) { const tree = /^--(work-tree|git-dir)(?:=(.*))?$/.exec(rest[0]); if (rest[0] === "-C") at = into(rest[1] ?? ""); else if (tree) at = into((tree[2] ?? rest[1] ?? "").replace(/[\\/]\.git[\\/]?$/, "")); rest.splice(0, /^(-C|-c|--git-dir|--work-tree)$/.test(rest[0]) ? 2 : 1); }
      const branch = (at && branchOf(at)) || own, unknown = /[$`]/.test(at) && !branchOf(at); // 変数で書いた、分からない行き先
      if (rest[0] === "remote" && rest[1] === "set-url" && rest.includes("upstream") && rest.includes("--push") && !rest.includes("DISABLED_NO_PUSH")) return "upstream（チーム版）の push 先を有効にしない";
      const flag = (re) => rest.slice(1).some((a) => re.test(a));
      if (rest[0] === "worktree" && rest[1] === "remove" && flag(/^(--force|-f+)$/)) return "作業場所を力ずくで消さない（ほかの人の変更が残っているかもしれない）。dev.mjs finish を使う";
      if (rest[0] === "stash" && /^(drop|clear|pop)$/.test(rest[1] ?? "")) return "stash はすべての作業場所で共通なので、消さない・取り出して消さない（戻すのは git stash apply <SHA>）";
      const names = rest.slice(1).filter((a) => !a.startsWith("-")); // checkout の相手が、ブランチかファイルか
      const path = (n) => { const ref = isRef(at, n); return ref === null ? /(\.\w+|\/)$/.test(n) : !ref; };
      const tosses = (rest[0] === "checkout" && (flag(/^(-f|--force)$/) || (!flag(/^(-[bBt]|--track|--orphan)$/) && (names.length > 1 || names.some(path))))) || (rest[0] === "switch" && flag(/^(-f|--force|--discard-changes)$/)) || (rest[0] === "restore" && flag(/^(--worktree|-[SW]*W[SW]*)$/));
      if ((branch === "main" || unknown) && (tosses || (rest[0] === "reset" && flag(/^--hard$/)) || (rest[0] === "clean" && flag(/^(--force|-[a-zA-Z]*f[a-zA-Z]*)$/)) || (rest[0] === "checkout" && flag(/^(--|\.)$/)) || (rest[0] === "restore" && !flag(/^(--staged|-S)$/)))) return "元のフォルダ（main）の変更を捨てない。自分のものか、本人に確かめる";
      if (rest[0] !== "push") continue;
      const plain = rest.slice(1).filter((a, i, l) => !a.startsWith("-") && !/^(-o|--push-option)$/.test(l[i - 1] ?? ""));
      const [remote, ...refs] = plain, byRepo = rest.find((a) => a.startsWith("--repo="))?.slice(7);
      if (byRepo && byRepo !== "origin" && !isLab(byRepo)) return `push 先は origin（${config.repo}）だけ`;
      if (remote && (remote === "upstream" || TEAM.test(remote))) return "チーム版・大会版には push しない";
      if (remote && remote !== "origin" && !/^(\.|\/|[A-Za-z]:[\\/]|\$)/.test(remote) && !isLab(remote)) return `push 先は origin（${config.repo}）だけ`;
      const all = rest.some((a) => a === "--all" || a === "--mirror");
      if (all) return "まとめての push（--all・--mirror）はしない。ブランチを名指しする";
      const targets = refs.length ? refs.map((r) => r.replace(/^\+/, "").split(":").pop().replace(/^refs\/heads\//, "")) : [branch];
      if (targets.some((t) => t === "main" || (t === "HEAD" && branch === "main")) && !(direct && branch === "main")) return "main に直接 push しない。ブランチを切って PR にする";
    } else if (name === "gh") {
      args.splice(0, args.length, ...args.flatMap((a) => /^-[XR]./.test(a) ? [a.slice(0, 2), a.slice(2)] : a.startsWith("--repo=") ? ["--repo", a.slice(7)] : a.startsWith("--method=") ? ["--method", a.slice(9)] : [a])); // くっつけた書き方も同じに見る
      const at = args.findIndex((a) => a === "-R" || a === "--repo");
      const repo = at >= 0 ? args[at + 1] : undefined;
      if (at >= 0) args.splice(at, 2); // gh pr -R x merge の形でも、操作の名前を見つける
      const [group, action] = args;
      const reads = /^(list|view|status|checks|diff|checkout|clone|download|watch)$/;
      const target = repo ?? args.slice(2).find((a) => TEAM.test(a) || /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\S*$/i.test(a));
      if (group === "api") {
        const path = (args.find((a, i) => i > 0 && /^(https:\/\/api\.github\.com)?\/?repos\//i.test(a)) ?? "").replace(/^https:\/\/api\.github\.com/i, "").replace(/[?#].*$/, "").replace(/\/+$/, "");
        const method = (args[args.findIndex((a) => a === "-X" || a === "--method") + 1] ?? "").toUpperCase();
        const explicit = args.some((a) => a === "-X" || a === "--method");
        const writes = explicit ? method !== "GET" : args.some((a) => /^(-[fF]|--(raw-)?field(=|$)|--input(=|$))/.test(a));
        const to = path.replace(/^\/?repos\//, "");
        if (writes && to && !/^\{/.test(to) && !isLab(to)) return elsewhere(to);
        if (writes && /\/(pulls\/[^/]+\/merge|merges|git\/refs\/heads\/main|contents\/.+)$/.test(path)) return "マージ・main の書き換えは API からしない。dev.mjs ci が出したコマンドで入れる";
        if (args.some((a) => /\b(mergePullRequest|enablePullRequestAutoMerge)\b/.test(a))) return "マージ・自動マージは API からしない";
        if (writes && /\/(rulesets(\/|$)|branches\/.+\/protection)/.test(path)) return "GitHub のルール（main を守る設定）は、本人が変える";
        // {owner}/{repo} は gh の既定のリポジトリに置き換わる（下と同じ理由）。commands() は { } で切るので、repos/ だけが残る
        if (writes && /^\/?repos(\/\{|$)/.test(path) && !repo) return `gh の既定のリポジトリは upstream（チーム版）になることがある。{owner}/{repo} を使わず repos/${config.repo}/… と書く`;
      } else if (target && !isLab(target) && (TEAM.test(target) || TEAM_ANY.test(target) || WRITE_GROUPS.test(group ?? "") || group === "project") && !reads.test(action ?? "") && !(group === "search" && !TEAM.test(target)) && !(group === "repo" && /^(set-default|fork)$/.test(action ?? "") && !TEAM.test(target))) return elsewhere(target);
      // 書き先を書かない gh は、upstream という名前のリモートがあると、チーム版を既定に選ぶ（gh の決まり）。
      // 書き込みは、-R か URL で書き先を名指しする（読むだけ・手元の設定は通す）
      else if (!target && WRITE_GROUPS.test(group ?? "") && !reads.test(action ?? "") && !/^(set-default|clone|fork)$/.test(action ?? "")
        && !args.slice(2).some((a) => /^https:\/\/github\.com\/[^/]+\/[^/]+/i.test(a))) return `書き先のリポジトリを名指しする（-R ${config.repo}）。このフォルダの gh は upstream（チーム版）を既定に選ぶことがある`;
      if (group === "pr" && action === "merge") {
        if (args.some((a) => /^--(auto|admin)(=(?!false)|$)/.test(a))) return "自動マージ・決まりを飛ばすマージはしない";
        if (args.some((a) => /^(--(squash|rebase)(=(?!false)|$)|-[dmsr]*[sr][dmsr]*$)/.test(a))) return "squash・rebase でマージしない（履歴を残す）";
        if (!args.some((a) => /^--match-head-commit(=|$)/.test(a)) && !(args.includes("--disable-auto") && !args.some((a) => /^(--merge|-m)$/.test(a)))) return "確かめた SHA を固定してマージする（dev.mjs ci <番号> が出す --match-head-commit）";
      }
      if (group === "release" && !reads.test(action ?? "")) return "Releases には公開しない。インストーラーは Artifacts に置く";
      if (group === "repo" && action === "edit" && args.some((a) => a.startsWith("--visibility"))) return "リポジトリの公開の設定は、本人が変える";
      if (group === "repo" && /^(delete|transfer|archive|rename)$/.test(action ?? "")) return `${config.repo} そのものの削除・移動は、本人がする`;
    } else if ((name === "wrangler" && args[0] === "deploy") || (name === "npx" && args.includes("wrangler") && args.includes("deploy")) || (name === "npm" && npmDeploys(args))) {
      return "本番へのデプロイはしない";
    }
  }
  return null;
}
