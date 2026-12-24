// Claude Code（.claude/settings.json）と Codex（.codex/hooks.json）の共通のフック。clone すれば、どの PC でも動く。
// - start：始まりに、この作業の状態と再開地点を短く渡す（目安 4 KB。lib/resume.mjs の brief）
// - tool ：書き込んではいけない先への操作を止める。git push・gh pr create の前に、開発記録の漏れを見る
// - stop ：区切りごとに、作業の事実を下書き（Git の管理の外）に保存する。コードを変えたのに記録がなければ、
//          事実を入れた記録を作り、書くことを 1 回だけ知らせる
// フックが動かないときは、同じことを CLI でする：dev.mjs brief・record --save・record
// 予期しないエラー：start・stop は作業を止めず、次の始まりに知らせる。tool は、書き込みに見える操作だけを止める（読むだけの操作は通す）。
// このファイルは Node.js の部品だけで動く。中身（lib/hooks.mjs）が壊れて読み込めないときも、止めるものを止めるため。
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * 書き込み・外への操作に見えるか。フックが失敗したときに止めるものを選ぶ（迷えば止める側）。
 * ファイルの編集は通す（壊れたフックそのものを直せるように。編集は戻せる）。
 */
export function looksLikeWrite(raw) {
  let input = null;
  try { input = JSON.parse(raw); } catch {}
  const name = String(input?.tool_name ?? ""), args = input?.tool_input ?? {};
  if (/^mcp__/.test(name)) return /(request_review|post_to_thread|post_digest|sync_issue|split_issue|tidy_pr|link_pr|close_review|share_file|send_(e?mail|gmail_message|draft)|slack_\w*(send|post|schedule|create|update)\w*|auto_merge|merge_pull_request|_event)$/.test(name) || !!(args.owner || args.repo || args.repository);
  if (input && !/^(Bash|PowerShell)$/.test(name)) return false;
  const text = input ? String(args.command ?? "") : raw;
  return /\bgit\b[^;&|]*\b(push|reset|clean|restore|checkout|switch|worktree|stash|remote)\b|\bgh\b(?!\s+(issue|pr|run|repo)\s+(view|list|status|checks|diff)\b)|\bwrangler\b|\bdeploy\b|api\/webhooks|\.env\b|\.dev\.vars|auth\.json|credentials|\bid_(rsa|ed25519|ecdsa)\b|\.(pem|pfx|p12)\b|\bcurl\b.*(-X|--request|-d|--data|-F|--form|-T)|api\.github\.com/i.test(text);
}

/** 失敗の控え（.git の中）。次の始まりに 1 回だけ知らせる。PC のパス・メールアドレスは残さない */
function failuresFile() {
  const r = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: here, encoding: "utf8", windowsHide: true });
  return r.status === 0 ? join(resolve(r.stdout.trim()), "nemu-dev", "hook-failures.json") : null;
}
const brief = (e) => String(e?.message ?? e).split("\n")[0].replace(/(file:\/\/\/)?([A-Za-z]:)?[\\/][^\s'"]*[\\/]/g, "…/").replace(/\S+@\S+/g, "…").slice(0, 200);
const readList = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return []; } };
const readOnly = /^(1|true)$/i.test(process.env.NEMU_READONLY ?? ""); // 読むだけのセッションでは、.git の中にも書かない
function noteFailure(hook, e) {
  if (readOnly) return;
  try {
    const file = failuresFile();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify([...readList(file), { at: new Date().toISOString(), hook, message: brief(e) }].slice(-5)));
  } catch {} // 手元に書けないときは、残せない
}
function tellFailures() {
  const file = failuresFile(), list = file ? readList(file) : [];
  if (!list.length) return;
  console.log(`注意：前にフックが失敗した（${list.map((f) => `${f.hook}：${f.message}`).join(" / ")}）。止める条件・記録の保存が効いていなかったかもしれない\n`);
  if (!readOnly) try { rmSync(file, { force: true }); } catch {}
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === resolve(process.argv[1]).toLowerCase()) {
  const kind = process.argv[2];
  let raw = "";
  try {
    if (!process.stdin.isTTY) raw = readFileSync(0, "utf8");
    if (kind === "start") tellFailures();
    if (process.env.NEMU_HOOK_FAIL === kind) throw new Error("試験のための失敗"); // 失敗したときの動きを試す（厳しくなる側だけ）
    const input = JSON.parse(raw || "{}");
    await (await import("./lib/hooks.mjs")).run(kind, input);
  } catch (e) {
    noteFailure(kind, e);
    if (kind === "tool" && looksLikeWrite(raw)) {
      console.error(`止めた：フックが失敗し、してよい操作か確かめられなかった（${brief(e)}）。読むだけの操作とファイルの編集は続けられる。直らなければ本人に知らせる`);
      process.exitCode = 2;
    }
  }
}
