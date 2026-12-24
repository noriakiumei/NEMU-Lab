// 決まりの文書どうしが食い違っていないか・権限を広げていないかを、文字で見る（静的な検査）。
// フックが実際に動くかは見ない。それは新しいセッションで確かめて、記録に分けて書く。
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { allLabels, config } from "../lib/config.mjs";
import { judge } from "../lib/guard.mjs";
import { git } from "../lib/sh.mjs";

const top = fileURLToPath(new URL("../../../", import.meta.url));
const read = (f) => readFileSync(join(top, f), "utf8").replace(/\r\n/g, "\n");
/** 見出し（## name）から次の同じ深さの見出しまで */
const section = (text, name) => {
  const m = new RegExp(`^## ${name}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "m").exec(text);
  assert.ok(m, `「${name}」の見出しがない`);
  return m[1];
};
const RULES = ["AGENTS.md", ...readdirSync(join(top, ".agents/skills")).map((n) => `.agents/skills/${n}/SKILL.md`), "docs/personal-development.md", ...readdirSync(join(top, "docs/development")).filter((f) => f.endsWith(".md")).map((f) => `docs/development/${f}`)];
const TEMPLATES = readdirSync(join(top, ".github/ISSUE_TEMPLATE")).map((f) => `.github/ISSUE_TEMPLATE/${f}`);

test("マージの条件は、AGENTS.md と QUALITY.md で同じ文", () => {
  const line = (f) => {
    const all = read(f).split("\n").filter((l) => l.startsWith("マージの条件："));
    assert.equal(all.length, 1, `${f} に「マージの条件：」の行が 1 つだけある`);
    return all[0];
  };
  assert.equal(line("AGENTS.md"), line("docs/development/QUALITY.md"));
  // 古い書き方（枠が止まったら記録に書けばマージしてよい、だけ）が残っていない
  for (const f of RULES) assert.doesNotMatch(read(f), /止まったときは、手元で `dev\.mjs test --all` を通し、結果を記録に書いてマージしてよい/, f);
});

test("dev.mjs のすべての操作が、WORKFLOW.md の権限の表にある", () => {
  const help = read("tools/dev/dev.mjs").match(/const HELP = `([\s\S]*?)`;/)[1];
  const names = [...new Set([...help.matchAll(/^ {2}(\w+)/gm)].map((m) => m[1]))];
  assert.ok(names.length >= 10, "dev.mjs の使い方が読めない");
  const table = section(read("docs/development/WORKFLOW.md"), "権限");
  for (const n of names) assert.match(table, new RegExp("`" + n + "[ `]"), `権限の表に ${n} がない`);
  for (const kind of ["自律", "条件付き", "本人の承認", "禁止"]) assert.match(table, new RegExp(`\\| ${kind}`), kind);
  // 読む・書くを分けた操作
  for (const op of ["push", "PR を作る", "マージ", "Issue を作る", "コメント", "`refs/claims/`"]) assert.ok(table.includes(op), op);
});

test("作業の重さ：WORKFLOW.md の表と level.mjs が同じ。Skills が指す操作と文書がある", async () => {
  const { LEVELS } = await import("../lib/level.mjs"), table = section(read("docs/development/WORKFLOW.md"), "作業の重さと分担");
  for (const l of Object.values(LEVELS)) assert.match(table, new RegExp(`^\\| ${l.name} \\|[^|]+\\| ${l.effort} \\|`, "m"), l.name);
  const help = read("tools/dev/dev.mjs").match(/const HELP = `([\s\S]*?)`;/)[1], agents = read("AGENTS.md");
  for (const n of readdirSync(join(top, ".agents/skills"))) {
    assert.ok(agents.includes(`\`${n}\``), `AGENTS.md に ${n} がない`);
    const text = read(`.agents/skills/${n}/SKILL.md`);
    for (const [, c] of text.matchAll(/dev\.mjs (\w+)/g)) assert.match(help, new RegExp(`^ {2}${c}\\b`, "m"), `${n}: ${c}`);
    for (const [, p] of text.matchAll(/`((?:docs|tools|\.github)\/[^`\s<]+)`/g)) assert.ok(existsSync(join(top, p)), `${n}: ${p}`);
  }
});

test("短い頼みは、すべて期待する動きが書いてある", () => {
  const table = section(read("docs/development/WORKFLOW.md"), "短い頼み");
  const asks = ["次の作業を進めて", "Issue を指定して実装して", "前回の続き", "不具合を直して", "機能を追加して", "現在の状況を教えて", "改善点を調べて", "作業を中断して", "別AIへ渡して", "実装せずレビューして"];
  for (const a of asks) {
    const row = table.split("\n").find((l) => l.startsWith(`| ${a} |`));
    assert.ok(row, `「${a}」の行がない`);
    assert.equal(row.split("|").filter((c) => c.trim()).length, 3, `「${a}」は、すること・しないことの両方を書く`);
  }
  // 状況を聞かれただけのときに、書き込まない
  const status = table.split("\n").find((l) => l.startsWith("| 現在の状況を教えて |"));
  for (const w of ["`start`", "Issue の作成", "push"]) assert.ok(status.split("|")[3].includes(w), `状況確認で ${w} をしないと書く`);
});

test("AGENTS.md が指す WORKFLOW.md の見出しがある", () => {
  const agents = read("AGENTS.md"), workflow = read("docs/development/WORKFLOW.md");
  for (const [, name] of agents.matchAll(/WORKFLOW\.md`?\]\([^)]*\) の「([^」]+)」/g)) assert.match(workflow, new RegExp(`^## ${name}$`, "m"), name);
  for (const [, name] of agents.matchAll(/」と「([^」]+)」/g)) assert.match(workflow, new RegExp(`^## ${name}$`, "m"), name);
});

test("Issue のひな形：形が正しく、着手に要る完了条件がある", () => {
  const TYPES = /^(markdown|textarea|input|dropdown|checkboxes)$/;
  for (const f of TEMPLATES) {
    const text = read(f);
    assert.doesNotMatch(text, /\t/, `${f}: タブで字下げしない`);
    if (f.endsWith("config.yml")) { assert.match(text, /^blank_issues_enabled: (true|false)$/m, f); continue; }
    for (const key of ["name", "description", "body"]) assert.match(text, new RegExp(`^${key}:`, "m"), `${f}: ${key}`);
    const blocks = text.split(/^ {2}- type: /m).slice(1);
    assert.ok(blocks.length, `${f}: body が空`);
    const ids = [];
    for (const b of blocks) {
      const type = b.split("\n")[0].trim();
      assert.match(type, TYPES, `${f}: ${type}`);
      if (type !== "markdown") assert.match(b, /^ {4}attributes:\n {6}label: \S/m, `${f}: ${type} に label がない`);
      const id = /^ {4}id: (\S+)$/m.exec(b)?.[1];
      if (id) ids.push(id);
    }
    assert.equal(new Set(ids).size, ids.length, `${f}: id が重なっている`);
    // 本人が決める種類（要相談・用語）のほかは、完了条件を必須にする（ISSUES.md の「着手できる条件」）
    if (/labels: \["(要相談|用語)"\]/.test(text)) continue;
    const done = blocks.find((b) => /label: 完了条件$/m.test(b));
    assert.ok(done, `${f}: 完了条件の欄がない`);
    assert.match(done, /- \[ \]/, `${f}: 完了条件に「- [ ]」の行のひな形がない`);
    assert.match(done, /^ {4}validations:\n {6}required: true$/m, `${f}: 完了条件が必須でない`);
  }
  assert.match(section(read("docs/development/ISSUES.md"), "着手できる条件・完了の条件"), /完了条件が 1 つ以上/);
});

test("決まりの文書が書くラベルは、すべて areas.json にある", () => {
  const names = new Set(allLabels().map((l) => l.name));
  for (const f of [...RULES, ...TEMPLATES, ".github/pull_request_template.md"]) {
    for (const [, l] of read(f).matchAll(/`((?:優先|領域):[^`\s…]+)`/g)) assert.ok(names.has(l), `${f}: ${l}`);
  }
  const kinds = section(read("docs/development/ISSUES.md"), "どの機能を使うか").split("\n").find((l) => l.startsWith("| 種類 |"));
  for (const [, l] of kinds.matchAll(/`([^`]+)`/g)) assert.ok(names.has(l), `ISSUES.md の種類：${l}`);
});

test("決まりの文書の中のコマンドは、してはいけない書き込みをしない", () => {
  const blocks = (text) => [
    ...[...text.matchAll(/```[a-z]*\n([\s\S]*?)```/g)].flatMap((m) => m[1].split("\n")),
    ...[...text.matchAll(/`((?:git|gh|node|npx|npm) [^`\n]+)`/g)].map((m) => m[1]),
  ];
  for (const f of [...RULES, ".github/pull_request_template.md"]) {
    for (const line of blocks(read(f))) {
      const command = line.replace(/\s+#.*$/, "").replace(/<(このリポジトリ|持ち主\/名前)>/g, config.repo).replace(/<[^>]+>/g, "x");
      assert.equal(judge({ command, branch: "chore/x" }), null, `${f}: ${line}`);
    }
  }
  // 書き込み先として旧リポジトリを指す書き方がない（読むだけ・書かない、の文脈だけで出てくる）
  // CURRENT_STATE.md は 2026-12-17 の監査の控えで、当時の作りを書いている（直さない）
  for (const f of RULES.filter((r) => !r.endsWith("CURRENT_STATE.md"))) for (const line of read(f).split("\n").filter((l) => /OyasumiDopaTec|p2hacks2026/.test(l))) {
    assert.match(line, /読むだけ|書き込まない|取得だけ|DISABLED_NO_PUSH|還元|複製|remote add|チーム版|大会|URL で `Depends on/, `${f}: ${line}`);
  }
});

test("AI の権限を広げる設定がない", () => {
  const claude = JSON.parse(read(".claude/settings.json"));
  assert.deepEqual(Object.keys(claude).filter((k) => !["$schema", "hooks", "permissions"].includes(k)), [], ".claude/settings.json はフックと禁止だけ");
  assert.deepEqual(Object.keys(claude.permissions), ["deny"], "許可（allow）・既定の権限の設定は、本人の承認が要る。入れてよいのは禁止だけ");
  for (const f of ["Read(.env)", "Read(.dev.vars)", "Read(~/.codex/auth.json)"]) assert.ok(claude.permissions.deny.includes(f), f);
  const codex = JSON.parse(read(".codex/hooks.json"));
  assert.deepEqual(Object.keys(codex), ["hooks"], ".codex/hooks.json はフックだけ");
  // 書き込みを止めるフックが、どの道具にも掛かっている
  assert.ok(claude.hooks.PreToolUse.some((g) => /Bash/.test(g.matcher) && /PowerShell/.test(g.matcher) && /mcp__/.test(g.matcher) && /Edit\|Write/.test(g.matcher)), "Claude Code の PreToolUse は Bash・PowerShell・書き換え・mcp__ を見る");
  assert.ok(codex.hooks.PreToolUse.some((g) => g.matcher === ".*"), "Codex の PreToolUse はすべてを見る");
  const tracked = git(["ls-files", ".claude", ".codex", ".agents"], { cwd: top }).split("\n").filter(Boolean);
  const known = /^(\.claude\/settings\.json|\.codex\/hooks\.json|\.(agents|claude)\/skills\/lab-[a-z]+\/SKILL\.md|\.claude\/agents\/lab-[a-z]+\.md|\.codex\/agents\/lab-[a-z]+\.toml)$/;
  assert.deepEqual(tracked.filter((f) => !known.test(f)), [], "人ごとの設定（settings.local.json など）を入れない");
  // Skill と係の定義から、道具の許可を広げない・外のサービスを足さない
  for (const f of tracked.filter((f) => /\.(md|toml)$/.test(f))) assert.doesNotMatch(read(f), /^(allowed-tools|permissionMode|mcpServers|hooks|sandbox_mode|approval_policy|mcp_servers)\b/m, f);
  assert.equal(git(["ls-files", ".mcp.json", "**/.mcp.json", ".codex/config.toml"], { cwd: top }), "", "外のサービスの道具は、リポジトリに置かない（WORKFLOW.md の「守りの仕組み」）");
  // 決まりの側に、自分の権限を広げないことが書いてある
  assert.match(section(read("AGENTS.md"), "してはいけないこと"), /自分の権限を広げない/);
  assert.match(section(read("docs/development/WORKFLOW.md"), "権限"), /承認は、本人が書いた言葉だけ/);
});
