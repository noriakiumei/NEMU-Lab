#!/usr/bin/env node
// 作業の進め方の道具。使い方は `node tools/dev/dev.mjs help`、決まりは docs/development/。
// Node.js・git・gh だけで動く。外のライブラリは使わない。
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { COMMANDS, GUIDE } from "./local.mjs";
import { allLabels, areasOf, config } from "./lib/config.mjs";
import { Stop, api, assertRepo, changedFiles, gh, git, mainCheckout, python, readOnly, root, stateDir, worktrees } from "./lib/sh.mjs";
import { changedWithRenames, merged, removeWorktree, unsaved, worktreeOf } from "./lib/workspace.mjs";
import { brief, docsFor } from "./lib/report.mjs";
import { STATUS, explain, judge } from "./lib/model.mjs";
import * as records from "./lib/records.mjs";
import { brief as resumeBrief, saveFacts, syncRecord } from "./lib/resume.mjs";
import { changedSince, createExclusive, draftDir, lastTests, scrub, treeId } from "./lib/drafts.mjs";

const HELP = `node tools/dev/dev.mjs <すること>

  status [--json] [--fresh]         今の状態（作業中・着手できる・待ち・問題・新しい記録）
  check                             依存の循環・存在しない依存先・古い着手などを調べる（問題があれば終了コード 1）
  check <番号> [--json]             1 件の判定（着手・自律の着手・マージの前の確認）。マージできなければ終了コード 1
  start <番号> [--slug 英語] --ai 名前 [--here]   着手を予約して、worktree とブランチを作る
  start --slug 英語 [--kind chore] [--here]       Issue のない作業を始める
  pause <番号> --next 次にすること [--reason 理由]   中断して引き継げる形にする
  resume <番号> --ai 名前 [--take --reason 理由] [--here]   中断した作業を続ける・動いていない着手を引き取る
  finish <番号> [--take --reason 理由 --ai 名前]   自分の予約を「終了」にし、main に入った worktree とブランチを片づける
  overlap                           ほかの worktree・PR・予約と、同じファイル・変更予定・共通の境目が重なっていないか見る
  level [番号]                      作業の重さ（軽い・ふつう・重い）と、合う推論の深さ・手順。番号なしは今の差分から
  review                            独立レビューに渡す差分をファイルに書き、頼む文を出す（重い作業のとき）
  done                              PR を出してよいか（記録・試験・レビュー・受け入れ条件）。足りなければ終了コード 1
  record [英語] [--title 題] [--ai 名前]   この作業の記録を作る。もうあれば見つけて、自動の欄（事実）を新しくする
  record --save [--next 次にすること]      作業の事実を下書き（Git の管理の外）に保存する（フックがないとき）
  record --check [--base 元] [--body ファイル] [--worktree]   開発記録の漏れを見る
  brief [--ai 名前]                 始めるときの短い要約（フックの start と同じもの。GitHub は読まない）
  test [--all] [--only light,frontend] [--list] [--verbose]   変わったファイルに合うテストを動かす（通ったもののログは出さず、ファイルに残す）
  ci <PR の番号> [--local] [--json]   PR の先頭の SHA で、要る CI がすべて通ったか（マージの前に見る。--local は手元の HEAD とも比べる。通らなければ終了コード 1）
  map [--port 番号] [--no-open]     Issue マップを、この PC だけで開く
  trace <ID>                        要件の ID を、文書・コード・テストから探す
  skills                            .agents/skills/ の正本を .claude/skills/ に写す
  usage [--since 日付] [--json]     この PC のセッションの記録から、トークンの使い方を数える（数だけ。中身は出さない）
  labels                            areas.json のとおりに GitHub のラベルをそろえる（消しはしない）
  backup [--out フォルダ]           Issue・PR・コメントを手元に保存する
${Object.values(COMMANDS).map((c) => `  ${c.help}\n`).join("")}
  --read-only（または環境変数 NEMU_READONLY=1）を付けると、status・check・map・brief・level・trace・usage が、.git の中の控え・下書きも書かない。ほかの操作は止まる`;

const argv = process.argv.slice(2), command = argv.shift() ?? "help";
const FLAGS = new Set(["json", "fresh", "here", "take", "check", "save", "all", "list", "no-open", "worktree", "help", "local", "verbose", "read-only"]);
const opt = {}, rest = [];
for (let i = 0; i < argv.length; i++) {
  const m = /^--([\w-]+)(?:=(.*))?$/s.exec(argv[i]);
  if (!m) rest.push(argv[i]);
  else opt[m[1]] = m[2] ?? (FLAGS.has(m[1]) ? true : argv[++i]);
  if (m && opt[m[1]] === undefined) { console.error(`--${m[1]} の値がない`); process.exit(1); }
}
const say = (...t) => console.log(...t);
if (opt["read-only"]) process.env.NEMU_READONLY = "1";
if (process.env.NEMU_AI) process.env.NEMU_AI = process.env.NEMU_AI.trim().toLowerCase();
const READS = /^(status|check|map|brief|level|trace|usage|help)$/;
// 自由に書ける文は、予約と Issue のコメントとして GitHub に書く。認証情報・メールアドレス・PC のパスの形は、書く前に伏せる
for (const k of ["next", "reason", "title"]) if (typeof opt[k] === "string") {
  const clean = scrub(opt[k], 4000);
  if (clean !== opt[k]) say(`注意：--${k} に、認証情報・メールアドレス・PC のパスの形か、長すぎる文があったので、伏せて書く`);
  opt[k] = clean;
}
const number = () => { const n = Number(String(rest[0] ?? "").replace("#", "")); if (!Number.isInteger(n) || n < 1) throw new Stop("Issue の番号を書く（例：12）"); return n; };
const loadIssues = async (o) => (await import("./lib/github.mjs")).load(o);
const who = () => { const ai = opt.ai ?? process.env.NEMU_AI; if (!ai) throw new Stop("どの AI かを書く（例：--ai claude、--ai codex）"); return ai; };
/** AI の名前は、予約と Issue のコメントにそのまま書く。決まった形（道具の種類の名前）だけを受ける */
const aiShape = (ai) => { if (ai && !/^[a-z][a-z0-9-]{0,19}$/.test(ai)) throw new Stop("--ai（NEMU_AI）は、道具の種類の名前だけを書く（英小文字・数字・ハイフンで 20 字まで。例：claude、codex）"); };
const comment = (n, body) => api("POST", `issues/${n}/comments`, { body: scrub(body, 6000) });
const slugOk = (s) => { if (s && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s)) throw new Stop("--slug は、短い英語をハイフンでつなぐ（例：chat-scroll）"); return s; };
const shown = (p) => p.replace(/\\/g, "/");

/** ブランチを用意する。--here なら今のフォルダで切り替え、なければ隣の <リポジトリの名前>.worktrees/ に作る */
function place(branch) {
  git(["fetch", "--quiet", "origin"]);
  const here = worktrees().find((w) => w.branch === branch);
  if (here) return here.path;
  const local = git(["rev-parse", "--verify", `refs/heads/${branch}`], { quiet: true });
  const remote = git(["rev-parse", "--verify", `refs/remotes/origin/${branch}`], { quiet: true });
  if (opt.here) {
    if (git(["status", "--porcelain"])) throw new Stop("コミットしていない変更がある。自分のものか確かめ、コミットしてから始める");
    git(local ? ["switch", branch] : remote ? ["switch", "-c", branch, "--track", `origin/${branch}`] : ["switch", "-c", branch, "--no-track", "origin/main"]);
    return root();
  }
  const main = mainCheckout(), path = join(dirname(main), `${basename(main)}.worktrees`, branch.replace(/\//g, "-"));
  git(local ? ["worktree", "add", path, branch] : remote ? ["worktree", "add", "-b", branch, "--track", path, `origin/${branch}`] : ["worktree", "add", "-b", branch, "--no-track", path, "origin/main"]);
  return path;
}
const guide = (path, areas = []) => {
  say(`作業場所：${shown(path)}`);
  const docs = docsFor(areas);
  if (docs.length) say(`先に読むもの：${docs.join("、")}`);
  if (GUIDE) say(GUIDE);
};

const run = {
  help: () => say(HELP),

  async status() {
    const data = await loadIssues({ fresh: !!opt.fresh });
    if (opt.json) return say(JSON.stringify(data, null, 1));
    const top = root();
    say(`## 開発記録（新しい順）\n${records.latest(top).map((r) => `- ${r.title}（${r.path}）\n  次：${r.next.replace(/\s*\n\s*/g, " ").slice(0, 300)}`).join("\n") || "まだない"}\n`);
    say(brief(data, 20));
    const areas = areasOf(changedFiles() ?? []);
    if (areas.length) say(`\nこのブランチの領域：${areas.map((a) => a.name).join("、")}。読む文書：${docsFor(areas.map((a) => a.key)).join("、")}`);
  },

  async check() {
    const data = await loadIssues({ fresh: !!opt.fresh });
    if (rest.length) {
      const n = number(), j = judge(data, n), i = data.issues.find((x) => x.n === n);
      if (!j) throw new Stop(`#${n} という Issue はない（取得：${data.quality.status}）`);
      if (opt.json) say(JSON.stringify(j, null, 1));
      else {
        const yes = (b) => (b ? "できる" : "できない");
        say(`#${n} ${i.title}\n状態：${STATUS[i.status]}（readiness ${j.readiness}・work ${j.work}・情報 ${j.dataQuality}）\n着手：${yes(j.canStart)}　自律の着手：${yes(j.canAutoStart)}　マージ：${yes(j.canMerge)}`);
        for (const t of explain(i)) say(`- ${t}`);
      }
      if (!j.canMerge) process.exitCode = 1;
      return;
    }
    const mark = { error: "✗", warn: "！", note: "・" };
    for (const x of data.notices ?? []) say(`注意：${x}`);
    for (const p of data.problems) say(`${mark[p.level]} ${p.text}`);
    const bad = data.problems.filter((p) => p.level === "error").length;
    say(`Issue ${data.issues.length} 件を調べた。直すもの ${bad} 件、気をつけるもの ${data.problems.length - bad} 件`);
    if (bad) process.exitCode = 1;
  },

  async start() {
    assertRepo();
    const slug = slugOk(opt.slug);
    if (!rest.length) {
      if (!slug) throw new Stop("Issue の番号か --slug を書く");
      const kind = opt.kind ?? "chore";
      if (!/^(feature|fix|chore|experiment)$/.test(kind)) throw new Stop("--kind は feature・fix・chore・experiment のどれか");
      const path = place(`${kind}/${slug}`);
      say(`${kind}/${slug} を用意した（Issue なし）`);
      return guide(path);
    }
    const n = number(), ai = who();
    const data = await loadIssues(), i = data.issues.find((x) => x.n === n);
    if (!i) throw new Stop(`#${n} という Issue はない`);
    if (data.claimHold) throw new Stop("新しい着手の予約は止められている（refs/claims/hold がある）。本人が外すまで start しない");
    // 状態の名前ではなく、共通の判定（canStart）で決める。理由は model.mjs の REASONS
    if (!i.canStart) throw new Stop(`#${n} は始められない：${[...explain(i, { only: "block" }), ...(i.claim ? [`${i.claim.ai}、${i.claim.branch}`] : []), ...(i.openChildren.length ? [`子：${i.openChildren.map((c) => `#${c}`).join("・")}`] : [])].join("。")}`);
    if (!i.canAutoStart) say(`注意：自律では選ばない Issue（${explain(i, { only: "auto" }).join("。")}）。頼まれたときだけ進める`);
    const kind = config.labels.find((l) => l.name === i.kind)?.branch ?? "chore";
    const branch = `${kind}/${n}${slug ? `-${slug}` : ""}`;
    const claims = await import("./lib/claims.mjs"), { plannedPaths, conflicts, contractName } = await import("./lib/contracts.mjs");
    git(["fetch", "--quiet", "origin", "main"]);
    const scope = plannedPaths(i.body), base = git(["rev-parse", "origin/main"]);
    // 変更予定の場所が、ほかの作業中の予約と重なっていれば知らせる（止めはしない）
    for (const c of conflicts({ scope }, Object.values(data.claims).filter((c) => c.issue !== n).map((c) => ({ name: `#${c.issue}（${c.ai}、${c.branch}）`, scope: c.scope ?? [] })))) {
      say(`注意：${c.name} と重なりそう：${[...c.planned, ...c.contracts.map((k) => `共通の境目「${contractName(k)}」`)].join("、")}。先に入れるほうを決める`);
    }
    let path;
    // 取ってから、読み直し・worktree を作る。途中で失敗したら、自分が書いたままの予約だけを「終了」にする
    await claims.begin({ issue: n, ai, branch, base, scope, next: "" }, async (mine) => {
      // 読んでから予約するまでに、依存先が開き直されたかもしれない。予約のあとに読み直し、自分の予約のほかに止める理由があれば外す
      const again = (await loadIssues()).issues.find((x) => x.n === n);
      const left = again ? again.holds.filter((c) => c !== "claimed") : ["closed"];
      if (left.length || again.readiness !== "ready" || again.claim?.ownerId !== mine.ownerId) throw new Stop(`#${n} は、読んだあとに状態が変わった（${again ? explain(again, { only: "block" }).join("。") : "見つからない"}）`);
      path = place(branch);
      claims.keepOrStop((c) => claims.saveToken(worktreeOf(branch).gitDir, c), mine);
    });
    comment(n, `着手：${ai}、ブランチ \`${branch}\``);
    say(`#${n} ${i.title} を始めた（${branch}）`);
    guide(path, i.areas);
  },

  async pause() {
    assertRepo();
    const n = number(), claims = await import("./lib/claims.mjs"), claim = claims.read(n);
    if (!claim) throw new Stop(`#${n} は着手されていない`);
    const w = worktreeOf(claim.branch), own = claims.owns(claim, claims.loadToken(w?.gitDir, n));
    if (!own.ok) throw new Stop(`#${n} を中断できない：${own.why}`);
    if (!opt.next) throw new Stop("次にすることを --next に書く。別の AI がここから続ける");
    const left = unsaved(claim.branch);
    if (left) throw new Stop(`${left}。途中でもコミットして push してから中断する`);
    const { lost } = claims.pause(claim, { next: opt.next, reason: opt.reason ?? "" }, (c) => claims.saveToken(w.gitDir, c));
    if (lost) say(`注意：中断は予約に書けたが、控えを保存できなかった（${lost}）。続けるときは、いつもどおり resume ${n} でよい`);
    try { saveFacts({ cwd: w.path, state: "paused", next: opt.next, ai: claim.ai }); } catch { say("注意：記録の下書きは保存できなかった（予約の中断はできている）"); }
    comment(n, `中断：${claim.ai}、ブランチ \`${claim.branch}\`\n\n- 次にすること：${opt.next}${opt.reason ? `\n- 理由：${opt.reason}` : ""}`);
    say(`#${n} を中断にした。続けるときは resume ${n}`);
  },

  async resume() {
    assertRepo();
    const n = number(), ai = who(), claims = await import("./lib/claims.mjs"), claim = claims.read(n);
    if (!claim) throw new Stop(`#${n} に続きはない。start ${n} で始める`);
    if (claim.state === "done") throw new Stop(`#${n} の予約は終わっている。start ${n} で始める`);
    if (claim.unreadable) throw new Stop(`#${n} の予約は中身が読めない。本人に確かめる（消さない）`);
    const mine = claims.continues(claim, claims.loadToken(worktreeOf(claim.branch)?.gitDir, n), { take: !!opt.take });
    if (!mine && claim.state === "active" && !opt.take) throw new Stop(`#${n} は ${claim.ai} が作業中（最後の更新 ${claim.at}）。止まっていると確かめたときだけ --take --reason 理由 で引き取る（時間がたっただけでは引き取らない）`);
    if (!mine && claim.state === "active" && !opt.reason) throw new Stop("引き取る理由を --reason に書く");
    // 前提を確かめる → 作業場所を用意する → 読んだときの SHA から書く → もう一度確かめる。どこで止まっても、予約は読んだときの状態のまま
    let path, i;
    const after = await claims.renew(claim, {
      mine, ai, reason: opt.reason ?? "",
      look: async () => (i = (await loadIssues()).issues.find((x) => x.n === n)),
      prepare: () => { path = place(claim.branch); },
      keep: (c) => claims.saveToken(worktreeOf(claim.branch).gitDir, c),
      drop: (c) => claims.dropOwnToken(worktreeOf(claim.branch)?.gitDir, c),
    });
    if (!mine) comment(n, `再開：${claim.ai} → ${ai}、ブランチ \`${claim.branch}\`（世代 ${after.generation}）${opt.reason ? `\n\n- 理由：${opt.reason}` : ""}`);
    say(`#${n} ${i.title} を続ける（${claim.branch}、世代 ${after.generation}${mine ? "、自分の予約" : ""}）`);
    if (claim.next) say(`次にすること：${claim.next}`);
    say(`最後のコミット：\n${git(["log", "--oneline", "-5", "origin/main..HEAD"], { cwd: path }) || "まだない"}`);
    // この作業の記録・下書き・最後の試験。ほかの作業の記録は案内しない
    say(resumeBrief({ cwd: path, ai, limit: 2500 }));
    guide(path, i.areas);
  },

  async finish() {
    assertRepo();
    const n = number(), claims = await import("./lib/claims.mjs"), claim = claims.read(n);
    if (!claim) return say(`#${n} に着手の予約はない`);
    if (claim.unreadable) throw new Stop(`#${n} の予約は中身が読めない。本人に確かめる（消さない）`);
    const w = worktreeOf(claim.branch);
    // 1. 遠隔の予約を終える条件：自分の予約（または理由を付けた引き取り）で、残っている変更がない
    if (claim.state !== "done") {
      const own = claims.owns(claim, claims.loadToken(w?.gitDir, n));
      if (!own.ok && !opt.take) throw new Stop(`#${n} を終えられない：${own.why}。止まっていると確かめたうえで終えるなら finish ${n} --take --reason 理由 --ai 名前`);
      if (!own.ok && !opt.reason) throw new Stop("引き取って終える理由を --reason に書く");
      const left = unsaved(claim.branch);
      if (left) throw new Stop(`${left}。残すか捨てるかを確かめてから終える`);
      const after = own.ok ? claims.end(claim) : claims.takeover(claim, { ai: who(), reason: opt.reason, state: "done" });
      if (w) try { saveFacts({ cwd: w.path, state: "done" }); } catch {}
      claims.dropToken(w?.gitDir, n);
      say(`#${n} の着手の予約を「終了」にした（世代 ${after.generation}。ref は消さない）`);
    } else say(`#${n} の予約は、もう終わっている`);
    // 2. 手元を片づける条件：最新の origin/main に入り、残っている変更も、作り直せない無視ファイルもなく、今いる場所でも元のフォルダでもない
    git(["fetch", "--quiet", "--prune", "origin"]);
    if (!w) return;
    const { removed, why } = removeWorktree({ branch: claim.branch, path: w.path, main: mainCheckout(), here: root() });
    if (!removed) return say(`片づけなかった：${w.path}（${why || "worktree が、もうないか、別のブランチに変わっている"}）`);
    say(`${w.path} を片づけた（中身は main に入っている）`);
    git(["branch", "-D", claim.branch], { cwd: mainCheckout() }); // 最新の origin/main に入ったと確かめたもの（手元の main は古いことがあるので -d は使わない）
    // GitHub の側は、マージのときに自動で消えている（残っていて、中身が main に入っていれば消す）
    const far = git(["rev-parse", "--verify", `refs/remotes/origin/${claim.branch}`], { quiet: true });
    if (far && git(["merge-base", "--is-ancestor", far, "origin/main"], { quiet: true }) !== null) git(["push", `--force-with-lease=${claim.branch}:${far}`, "origin", "--delete", claim.branch], { quiet: true });
    say(`ブランチ ${claim.branch} を片づけた`);
  },

  async overlap() {
    git(["fetch", "--quiet", "origin"]);
    const { overlapLines, overlapTargets } = await import("./lib/contracts.mjs");
    const me = shown(root()), branch = git(["branch", "--show-current"]), mine = changedWithRenames();
    const { prs, claims } = await loadIssues(), all = Object.values(claims);
    const others = overlapTargets({
      branch, prs, claims: all, worktrees: worktrees().filter((w) => shown(w.path) !== me && w.branch !== "main"),
      local: (path) => changedWithRenames({ cwd: path }),
      remote: (b) => (git(["rev-parse", "--verify", `refs/remotes/origin/${b}`], { quiet: true }) ? changedWithRenames({ head: `origin/${b}` }) : null),
    });
    for (const l of overlapLines({ files: mine, scope: all.find((c) => c.branch === branch)?.scope ?? [] }, others)) say(l);
  },

  async record() {
    if (opt.check) {
      const input = records.collect({ base: opt.base, body: opt.body, worktree: !!opt.worktree });
      const errors = records.check(input), why = records.waiver([input.body]);
      for (const w of records.warnings(input)) say(process.env.GITHUB_ACTIONS ? `::warning::${w}` : `！ ${w}`);
      for (const e of errors) say(process.env.GITHUB_ACTIONS ? `::error::${e}` : `✗ ${e}`);
      if (errors.length) process.exitCode = 1;
      else say(`開発記録のチェック：問題なし${why ? `（コミットに免除がある：${why}）` : ""}`);
      return;
    }
    const ai = opt.ai ?? process.env.NEMU_AI ?? "";
    if (opt.save) {
      const { f, draft, problem } = saveFacts({ ai, next: opt.next });
      if (problem) say(`注意：${problem}`);
      return say(f.key ? `下書きを保存した（${f.key}、変わったファイル ${draft.changed.length} 件、${records.jstText(draft.savedAt)}）` : "main（作業のブランチではない）なので、下書きは作らない");
    }
    const r = await syncRecord({ slug: rest[0] ?? "", title: opt.title, ai, issue: opt.issue });
    if (r.path) return say(r.created ? `${r.path}\n（作業キー ${r.key}。事実は自動の欄に入れた。6 つの見出しを書く）` : `${r.path}\nこの作業（${r.key}）の記録はもうある。自動の欄を新しくした。続きを書く`);
    // main など作業キーのないところ：前のとおり、名前を付けて作るだけ
    if (!rest[0]) throw new Stop(r.why);
    const top = root();
    const { path, text } = records.template({ slug: rest[0], title: opt.title, ai, issue: opt.issue, areas: areasOf(changedFiles() ?? []).map((a) => a.name) });
    mkdirSync(dirname(join(top, path)), { recursive: true });
    if (!createExclusive(join(top, path), text)) throw new Stop(`${path} はもうある。別の名前にする`);
    say(path);
  },

  brief() { say(resumeBrief({ ai: opt.ai ?? process.env.NEMU_AI ?? "" })); },

  async level() {
    const { levelOf, countLines } = await import("./lib/level.mjs");
    let files, lines = null, about = "今の差分";
    if (rest.length) {
      const { plannedPaths } = await import("./lib/contracts.mjs");
      const n = number(), i = (await loadIssues()).issues.find((x) => x.n === n);
      if (!i) throw new Stop(`#${n} という Issue はない`);
      const planned = plannedPaths(i.body);
      [files, about] = [planned.length ? planned : null, `#${n} の「変更予定の場所」`];
    } else {
      files = changedFiles();
      const from = git(["merge-base", "origin/main", "HEAD"], { quiet: true });
      if (!files?.length) files = null;
      else if (from && !git(["ls-files", "--others", "--exclude-standard"])) lines = countLines(git(["diff", "--numstat", from], { cwd: root() }));
    }
    const l = levelOf(files, { lines });
    if (opt.json) return say(JSON.stringify(l));
    say(`重さ：${l.name}（${about}から。理由：${l.why.join("。")}）\n推論の深さ：${l.effort}\n手順：${l.steps.join(" → ")}`);
  },

  async review() {
    const { levelOf } = await import("./lib/level.mjs"), top = root(), from = git(["merge-base", "origin/main", "HEAD"], { quiet: true });
    if (!from) throw new Stop("比べる元（origin/main）を読めない");
    if (git(["status", "--porcelain"])) throw new Stop("コミットしていない変更がある。コミットしてから見せる（見せたものと入れるものを同じにする）");
    const diff = git(["diff", "--no-color", "--no-ext-diff", from, "HEAD", "--", ".", ":!docs/records", ":!*.lock", ":!*package-lock.json"], { cwd: top });
    if (!diff) return say("このブランチに、見せる差分はない");
    const left = git(["diff", "--name-only", from, "HEAD", "--", "docs/records", "*.lock", "*package-lock.json"], { cwd: top }).split("\n").filter(Boolean);
    const { f } = saveFacts({ review: { tree: treeId() } });
    if (!f.key) throw new Stop("main では使わない");
    const file = join(draftDir(top), "review.diff");
    writeFileSync(file, `${diff}\n`);
    const l = levelOf(f.changed);
    say(`差分：${shown(file)}（${Math.round(Buffer.byteLength(diff) / 1024)} KB、${f.head.slice(0, 7)}）${left.length ? `\n差分に入れなかったもの（開発記録・依存の固定ファイル。依存を変えたなら、頼む文に書き足す）：${left.join("、")}` : ""}
${l.review ? "" : `注：この作業は「${l.name}」なので、独立レビューは要らない\n`}lab-reviewer（Claude Code は .claude/agents/、Codex は .codex/agents/）に、次を渡す。なければ、新しいセッションに「実装せずレビューして」と頼む：
---
${f.issue ? `Issue #${f.issue} の` : ""}変更のレビュー。差分は ${shown(file)}、作業場所は ${shown(top)}。
目的と受け入れ条件：（ここに 1〜5 行で書く。書いた人の判断や「確かめた」は書かない）
---
終わったら、記録の「確かめたこと」に「独立レビュー：（誰が）、指摘 <数> 件、どう直したか」を書く`);
  },

  async done() {
    const { judgeDone, criteria } = await import("./lib/done.mjs"), { levelOf, countLines } = await import("./lib/level.mjs"), { jobs, plan } = await import("./ci-plan.mjs");
    const { f, draft } = saveFacts({}), top = f.top, tree = treeId();
    const found = records.collect({ worktree: true });
    const { mine } = f.key ? records.findRecords({ top, key: f.key, issue: f.issue, files: f.changed }) : { mine: [] };
    const files = changedFiles(), lines = f.base ? countLines(git(["diff", "--numstat", f.base], { cwd: top })) : null;
    let issue = null, issueError = "";
    if (f.issue) try {
      const i = (await loadIssues()).issues.find((x) => x.n === f.issue);
      if (i) { const c = criteria(i.body); issue = { n: i.n, criteria: c.list, unread: c.unread }; } else issueError = "見つからない";
    } catch (e) { issueError = e.message.slice(0, 120); }
    const v = judgeDone({
      f, jobs, want: plan(files), level: levelOf(files, { lines }), issue, issueError,
      tests: lastTests(draft).map((t) => ({ ...t, changed: changedSince(t, { cwd: top, tree, every: t.job === "light" }) })),
      recordErrors: records.check(found), recordText: mine.length ? found.records[mine.at(-1)] ?? "" : "",
      review: draft?.review ? { changed: changedSince(draft.review, { cwd: top, tree }) } : null,
    });
    if (opt.json) say(JSON.stringify(v, null, 1));
    else {
      const mark = { ok: "✓", no: "✗", ci: "…" };
      for (const r of v.rows) say(`${mark[r.state]} ${r.name}${r.detail ? `：${r.detail}` : ""}`);
      if (v.human.length) say(`\n機械では分からないこと（1 つずつ確かめる）：\n${v.human.map((x) => `- ${x}`).join("\n")}`);
      if (v.ok && plan(files).windows) say(`\nWindows の検査が要る変更なので、PR は下書きで作る：gh pr create --draft -R ${config.repo}（QUALITY.md の「Windows の検査は、マージの直前に 1 回」）`);
      say(v.ok ? "\n✓ PR を出してよい。マージの前は dev.mjs ci <PR の番号>" : "\n✗ まだ終わっていない。✗ を直す");
    }
    if (!v.ok) process.exitCode = 1;
  },

  async skills() {
    const { sync } = await import("./lib/skills.mjs"), changed = sync(root());
    for (const c of changed) say(c.why === "正本がない" ? `注意：.claude/skills/${c.name} は正本（.agents/skills/）がない。消さずに残した` : `写した：${c.name}（${c.why}）`);
    if (!changed.length) say("正本と写しは同じ");
  },

  async usage() {
    const { usage, median } = await import("./lib/usage.mjs");
    if (opt.since && Number.isNaN(Date.parse(opt.since))) throw new Stop("--since は日付で書く（例：2026-12-19）");
    const list = await usage({ since: opt.since });
    if (opt.json) return say(JSON.stringify(list, null, 1));
    const k = (n) => `${Math.round(n / 1000)}K`;
    say("始めた時刻・AI・応答の数・始まりの文脈・最大の文脈・新しい入力・読み直し（キャッシュ）・出力・道具の出力");
    for (const s of list) say(`${records.jstText(s.at)}  ${s.ai}${s.sub ? "（子）" : ""}  ${s.replies}  ${k(s.start)}  ${k(s.peak)}  ${k(s.fresh)}  ${k(s.read)}  ${k(s.out)}  ${s.toolKB}KB`);
    for (const ai of ["claude", "codex"]) {
      const l = list.filter((s) => s.ai === ai && !s.sub); // 子（subagent）の分は、上の一覧だけに出す
      if (l.length) say(`${ai} ${l.length} 件の中央値：始まり ${k(median(l.map((s) => s.start)))}、新しい入力 ${k(median(l.map((s) => s.fresh)))}、読み直し ${k(median(l.map((s) => s.read)))}、出力 ${k(median(l.map((s) => s.out)))}`);
    }
  },

  async test() {
    const { jobs, classify, CI_ONLY } = await import("./ci-plan.mjs"), T = await import("./lib/test-run.mjs");
    const c = opt.all ? null : classify(changedFiles());
    if (c?.reason && opt.only === undefined) say(`全部を選んだ：${c.reason}${c.unknown.length ? `（${c.unknown.slice(0, 5).join("、")}）` : ""}`);
    const { names, error } = T.choose({ all: !!opt.all, only: opt.only, want: c?.want, jobs });
    if (error) throw new Stop(error);
    say(`動かすもの：${names.map((k) => jobs[k].name).join("、")}`);
    if (opt.list) return;
    const failed = [], skipped = [], py = python(), done = {}, key = saveFacts({}).f.key;
    const logs = join(draftDir(root()), "logs"), verbose = !!opt.verbose;
    mkdirSync(logs, { recursive: true });
    // 試験の対象（今の中身）を、動かす前に決めておく。終わったときに変わっていたら、結果は「不明」にする
    const now = () => ({ tree: treeId(), head: git(["rev-parse", "HEAD"], { quiet: true }) }), before = now();
    const go = (k, dir, command, line) => {
      const start = Date.now(), r = T.execute(line, { cwd: join(root(), dir), verbose }), log = join(logs, `${k}-${done[k].length + 1}.log`);
      if (!verbose) writeFileSync(log, r.output);
      done[k].push({ command, status: r.status });
      say(`${r.status === "passed" ? "✓" : "✗"} ${dir}：${command}（${Math.round((Date.now() - start) / 1000)} 秒${r.why ? `、${r.why}` : ""}）`);
      if (r.status === "failed") { failed.push(`${dir}：${command}（${r.why}）`); if (!verbose) say(`${T.digest(r.output)}\n（全部のログ：${shown(log)}）`); }
      return r.status === "passed";
    };
    for (const k of names) { done[k] = []; for (const [dir, command] of jobs[k].local) {
      const cwd = join(root(), dir), line = command.replace(/^python3/, () => py);
      if (command.startsWith("python3") && !py) { skipped.push(`${command}（Python がない）`); done[k].push({ command, status: "skipped" }); continue; }
      // 新しい worktree には node_modules がない。準備に失敗したら、その検査は落ちた扱い（先には進まない）
      if (command.startsWith("npm ") && !existsSync(join(cwd, "node_modules")) && !go(k, dir, "npm ci", "npm ci --no-audit --no-fund")) break;
      go(k, dir, command, line);
    } }
    const after = now();
    // 動かすあいだに開発記録だけが変わったのは、試験の中身の変化と数えない
    if (after.tree && before.tree && changedSince(before, { cwd: root(), tree: after.tree, every: true })?.length === 0) after.tree = before.tree;
    const result = Object.fromEntries(names.map((k) => [k, T.settle(T.resultOf(done[k]), before, after)])), moved = names.some((k) => result[k] === "unknown");
    const whole = T.settle(T.resultOf(Object.values(done).flat()), before, after);
    if (key) try {
      for (const k of names) saveFacts({ test: { job: k, name: jobs[k].name, tree: before.tree, result: result[k], commands: done[k] } });
      if (opt.all) saveFacts({ test: { job: "all", name: "test --all", tree: before.tree, result: whole, commands: [] } });
    } catch { say("注意：試験の結果を下書きに残せなかった"); }
    if (skipped.length) say(`\n- 動かしていないもの（CI で確かめる）：\n${skipped.join("\n")}`);
    if (opt.all) {
      const dirty = !!git(["status", "--porcelain"], { quiet: true });
      say(`\n試した SHA：${before.head}${dirty ? "（コミットしていない変更がある）" : ""}\n環境：${process.platform} ${process.arch}、Node ${process.version}\n手元では確かめていないもの（記録の「未検証」に書く）：\n${CI_ONLY.map((x) => `- ${x}`).join("\n")}`);
    }
    say(failed.length ? `\n✗ 落ちたもの：\n${failed.join("\n")}` : moved ? "\n✗ 動かすあいだに中身が変わった。通ったことにしない（もう一度動かす）" : skipped.length ? "\n… 一部だけ動かした。動かしたものは通った（「すべて通った」ではない）" : "\n✓ 動かしたものは、すべて通った");
    if (failed.length || moved) process.exitCode = 1;
  },

  async ci() {
    const n = number(), { advanced, linkedIssues, linkedNumbers, stepJobs, verdict } = await import("./lib/ci-gate.mjs");
    // 読めないものは null のまま渡し、合格にしない
    const read = (args) => { try { return gh(args); } catch { return null; } };
    const view = read(["pr", "view", String(n), "-R", config.repo, "--json", "headRefOid,headRefName,baseRefName,isDraft,state,changedFiles,closingIssuesReferences"]);
    const p = view && JSON.parse(view);
    const files = p && read(["api", "--paginate", `repos/${config.repo}/pulls/${n}/files`, "--jq", ".[] | [.filename, .previous_filename // empty] | @json"]);
    const rows = files?.split("\n").filter(Boolean).map((l) => JSON.parse(l)) ?? null;
    const runs = p && read(["api", "--paginate", `repos/${config.repo}/commits/${p.headRefOid}/check-runs`, "--jq", ".check_runs[] | {id, name, status, conclusion, head_sha, html_url, app: {slug: .app.slug}, suite: .check_suite.id} | @json"]);
    const lines = (t) => (t === null || t === undefined ? null : t.split("\n").filter(Boolean).map((l) => JSON.parse(l)));
    const checks = lines(runs), workflows = p && lines(read(["api", "--paginate", `repos/${config.repo}/actions/runs?head_sha=${p.headRefOid}&per_page=100`, "--jq", ".workflow_runs[] | {suite: .check_suite_id, path, event, createdAt: .created_at, prs: [.pull_requests[].number]} | @json"]));
    // GitHub Actions の check run の番号は、ジョブの番号と同じ
    const steps = {}, deep = stepJobs();
    for (const r of checks ?? []) if (deep.has(r.name) && r.app.slug === "github-actions") steps[r.id] = lines(read(["api", `repos/${config.repo}/actions/jobs/${r.id}`, "--jq", ".steps[] | {name, conclusion} | @json"]));
    /** CI のあとに、入れる先（ふつうは main）へ入ったもの。いつ入ったかは、コミットの日時ではなく GitHub の push・マージの記録で見る */
    const moved = (at) => {
      const activity = lines(read(["api", `repos/${config.repo}/activity?ref=refs/heads/${encodeURIComponent(p.baseRefName)}&per_page=100`, "--jq", ".[] | {at: .timestamp, before, after} | @json"]));
      if (!activity || git(["fetch", "--quiet", "origin", p.baseRefName], { quiet: true }) === null) return null;
      return advanced({ at, activity, to: `origin/${p.baseRefName}` });
    };
    let issues = [];
    if (p) try {
      const numbers = linkedNumbers({ branch: p.headRefName, repo: config.repo, closing: p.closingIssuesReferences.map((c) => ({ number: c.number, repo: `${c.repository.owner.login}/${c.repository.name}` })) });
      if (numbers.length) issues = linkedIssues(numbers, await loadIssues());
    } catch { issues = null; }
    const head = git(["rev-parse", "HEAD"], { quiet: true }), branchHead = opt.local ? head : null;
    const v = verdict({ pr: p && { number: n, headSha: p.headRefOid, isDraft: p.isDraft, files: rows && [...new Set(rows.flat())], count: rows?.length, changedFiles: p.changedFiles }, runs: checks, workflows, steps, moved, issues, localHead: branchHead });
    if (p && p.state !== "OPEN") v.problems.push(`PR が開いていない（${p.state}）`), (v.ok = false);
    if (opt.json) say(JSON.stringify(v, null, 2));
    else {
      say(`PR #${n} の先頭：${v.sha ?? "読めない"}`);
      for (const r of v.rows) say(`- ${r.name}：${r.say}${r.required ? "" : "（今回は要らない）"}`);
      for (const x of v.notes ?? []) say(`注：${x}`);
      say(v.ok ? `\n✓ マージできる。SHA を固定して入れる：gh pr merge ${n} -R ${config.repo} --merge --match-head-commit ${v.sha}` : `\n✗ まだマージしない：\n${v.problems.map((x) => `- ${x}`).join("\n")}`);
      if (v.ready) say(`\n… 下書きで見られるものは、すべて通った。もう直すところがなく、マージする直前なら、下書きを外して最後の検査を動かす：gh pr ready ${n} -R ${config.repo}`);
    }
    if (!v.ok) process.exitCode = 1;
  },

  async map() { const { serve } = await import("./map/server.mjs"); say(`${(await serve({ port: Number(opt.port ?? 4174), open: !opt["no-open"] })).url}（この PC だけ。Ctrl+C で終わる）`); },

  trace() {
    const id = rest[0] ?? "";
    if (!/^[A-Z][A-Z0-9]*-?\d+$/.test(id)) throw new Stop("要件の ID を書く（例：R05）");
    const lines = (git(["grep", "-n", "-w", "-I", "-e", id], { quiet: true, cwd: root() }) ?? "").split("\n").filter(Boolean);
    const group = (f) => /(^|\/)tests?\/|[._-]tests?\./.test(f) ? "テスト" : f.startsWith("docs/records/") ? "記録" : /\.md$/.test(f) ? "文書" : "コード";
    const found = { 文書: [], コード: [], テスト: [], 記録: [] };
    for (const l of lines) found[group(l.split(":")[0])].push(l.slice(0, 160));
    for (const [k, v] of Object.entries(found)) say(`## ${k}（${v.length}）\n${v.slice(0, 15).join("\n") || "なし"}\n`);
  },

  labels() {
    assertRepo();
    const have = new Map(JSON.parse(gh(["api", "--paginate", "--slurp", `repos/${config.repo}/labels?per_page=100`])).flat().map((l) => [l.name, l]));
    for (const l of allLabels()) {
      const old = have.get(l.name);
      if (!old) { api("POST", "labels", l); say(`足した：${l.name}`); }
      else if (old.color.toLowerCase() !== l.color.toLowerCase() || (old.description ?? "") !== l.description) { api("PATCH", `labels/${encodeURIComponent(l.name)}`, { color: l.color, description: l.description }); say(`直した：${l.name}`); }
    }
    say("ラベルはそろっている");
  },

  backup() {
    const main = mainCheckout(), dir = opt.out ?? join(dirname(main), `${basename(main)}.backup`), all = (p) => JSON.parse(gh(["api", "--paginate", "--slurp", `repos/${config.repo}/${p}`])).flat();
    const data = { at: new Date().toISOString(), repo: config.repo, issues: all("issues?state=all&per_page=100"), comments: all("issues/comments?per_page=100"), pulls: all("pulls?state=all&per_page=100"), labels: all("labels?per_page=100") };
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `github-${data.at.slice(0, 10)}.json`);
    writeFileSync(file, JSON.stringify(data));
    say(`Issue と PR ${data.issues.length} 件、コメント ${data.comments.length} 件を ${shown(file)} に保存した（非公開の内容。共有しない）`);
  },
};

try {
  for (const [name, c] of Object.entries(COMMANDS)) run[name] = () => c.run({ opt, rest, say, root, stateDir }); // このリポジトリだけの操作
  if (!Object.hasOwn(run, command)) throw new Stop(`「${command}」はない\n\n${HELP}`);
  if (!opt.help && readOnly() && !READS.test(command)) throw new Stop(`読むだけの指定（--read-only か NEMU_READONLY）では、${command} を動かさない`);
  if (!opt.help) aiShape(opt.ai ?? process.env.NEMU_AI);
  await (opt.help ? run.help : run[command])();
} catch (e) {
  if (!(e instanceof Stop) && !/^(areas\.json|名前は)/.test(e.message)) throw e;
  console.error(e.message);
  process.exitCode = 1;
}
