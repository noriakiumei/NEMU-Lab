// この PC に残っている Claude Code・Codex のセッションの記録から、トークンの使い方を数える（改善の前後を、実測で比べるため）。
// 出すのは数だけ。会話・依頼・道具の中身は読み流すだけで、出さない・残さない・送らない。
import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { config } from "./config.mjs";

const walk = (dir, depth = 5) => !existsSync(dir) || depth < 0 ? [] : readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(join(dir, e.name), depth - 1) : e.name.endsWith(".jsonl") ? [join(dir, e.name)] : []);
const bytes = (c) => Buffer.byteLength(typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => x.text ?? "").join("") : "");

/** 1 行ずつ足していく。Claude Code は応答ごとの usage、Codex は累計（token_count）を持つ */
export function counter(match) {
  const s = { ai: null, here: false, at: null, replies: new Map(), codex: null, start: 0, peak: 0, toolBytes: 0, sub: true };
  const see = (n) => { s.start ||= n; s.peak = Math.max(s.peak, n); };
  return {
    add(l) {
      s.at ??= l.timestamp ?? null;
      const cwd = l.cwd ?? l.payload?.cwd;
      if (cwd && match.test(String(cwd).replace(/\\/g, "/"))) s.here = true;
      const u = l.message?.usage;
      if (l.type === "assistant" && u) {
        s.ai = "claude";
        const read = u.cache_read_input_tokens ?? 0, fresh = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
        s.replies.set(l.message.id, { fresh, read, out: u.output_tokens ?? 0 });
        s.sub &&= !!l.isSidechain; // すべてが子（subagent）の応答なら、子の記録
        see(fresh + read);
      }
      if (l.type === "user" && Array.isArray(l.message?.content)) for (const c of l.message.content) if (c.type === "tool_result") s.toolBytes += bytes(c.content);
      if (l.payload?.type === "token_count" && l.payload.info) {
        s.ai = "codex";
        const t = l.payload.info.total_token_usage ?? {}, last = l.payload.info.last_token_usage ?? {};
        s.codex = { fresh: (t.input_tokens ?? 0) - (t.cached_input_tokens ?? 0), read: t.cached_input_tokens ?? 0, out: t.output_tokens ?? 0, n: (s.codex?.n ?? 0) + 1 };
        see(last.input_tokens ?? 0);
      }
      if (/^(function_call_output|custom_tool_call_output)$/.test(l.payload?.type ?? "")) s.toolBytes += bytes(l.payload.output);
    },
    total() {
      if (!s.ai || !s.here) return null;
      const sum = s.codex ?? [...s.replies.values()].reduce((a, r) => ({ fresh: a.fresh + r.fresh, read: a.read + r.read, out: a.out + r.out, n: a.n + 1 }), { fresh: 0, read: 0, out: 0, n: 0 });
      if (!sum.fresh && !sum.read) return null; // 始めただけで使っていない
      return { ai: s.ai, sub: s.ai === "claude" && s.sub, at: s.at, replies: sum.n, start: s.start, peak: s.peak, fresh: sum.fresh, read: sum.read, out: sum.out, toolKB: Math.round(s.toolBytes / 1024) };
    },
  };
}

export async function usage({ since = null, match = new RegExp(`/${config.repo.split("/")[1]}(/|\\.worktrees/|$)`, "i"), home = homedir() } = {}) {
  const out = [], from = since ? Date.parse(since) : 0;
  for (const file of [...walk(join(home, ".claude", "projects")), ...walk(join(home, ".codex", "sessions"))]) {
    if (statSync(file).mtimeMs < from) continue;
    const c = counter(match);
    for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) { try { c.add(JSON.parse(line)); } catch {} }
    const t = c.total();
    if (t && (!from || Date.parse(t.at) >= from)) out.push(t);
  }
  return out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}
export const median = (l) => { const s = [...l].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };
