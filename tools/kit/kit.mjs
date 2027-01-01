#!/usr/bin/env node
// 親（study-plan）の共通のファイルを、子のリポジトリに配る。子では、配られたものが親と同じままかを確かめる。使い方は README.md。
//   check          配られたファイルが、変えられていないか。Skills の写し・大きさ・道具の許可も見る（子の CI と dev.mjs test が使う）
//   sync <フォルダ>  子のフォルダに配る（親だけ）。子で直されたファイルがあれば、上書きせずに止まる
//   init <フォルダ>  まだない設定のひな形（start/）を置いてから、配る（親だけ）
//   status         子がどこまで新しいかと、「親へ」のラベルの Issue を出す（親だけ。gh で読むだけ）
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const top = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const LOCK = "tools/kit/kit.lock.json", CHANNELS = "tools/discord/channels.json", BLOCK = "AGENTS.md（共通）";
const START = /<!-- 共通：ここから[^\n]*-->\n/, END = "<!-- 共通：ここまで -->";
export class Stop extends Error {}

const read = (root, f) => readFileSync(join(root, f), "utf8").replace(/\r\n/g, "\n"); // Windows の改行の違いは、違いとしない
export const hash = (text) => createHash("sha256").update(text).digest("hex");
const json = (root, f) => JSON.parse(read(root, f));
const write = (root, f, text) => { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), text); };
const walk = (root, f) => (f.endsWith("/") ? readdirSync(join(root, f), { withFileTypes: true }).flatMap((e) => walk(root, `${f}${e.name}${e.isDirectory() ? "/" : ""}`)) : [f]);

/** AGENTS.md の、共通の印の中。印がなければ null */
export function block(text) {
  const m = START.exec(text), e = text.indexOf(END);
  return m && e >= m.index + m[0].length ? { from: m.index + m[0].length, to: e, text: text.slice(m.index + m[0].length, e) } : null;
}
const withBlock = (text, inner) => { const b = block(text); return b ? text.slice(0, b.from) + inner + text.slice(b.to) : text; };

/** 子に配るもの：{ ファイル: 中身 }。channels.json は子ごとに作る */
export function bundle(child, parent = top) {
  const manifest = json(parent, "tools/kit/manifest.json"), out = {};
  for (const g of child.groups) for (const f of manifest[g].flatMap((p) => walk(parent, p))) if (!f.endsWith(".test.mjs")) out[f] = read(parent, f);
  out[CHANNELS] = channels(json(parent, "tools/kit/children.json").guild, child.discord);
  return out;
}
export const channels = (guild, d) => `${JSON.stringify({ guild, ...d }, null, 2)}\n`;

/** 配られたファイルが、控え（kit.lock.json）と同じか。違うものの一覧 */
export function drift(root) {
  const lock = json(root, LOCK), out = [];
  for (const [f, h] of Object.entries(lock.files)) {
    if (f === BLOCK) { const b = block(read(root, "AGENTS.md")); if (!b || hash(b.text) !== h) out.push(BLOCK); }
    else if (!existsSync(join(root, f))) out.push(`${f}（ない）`);
    else if (hash(read(root, f)) !== h) out.push(f);
  }
  return out;
}

/** 親そのものの確かめ：配るファイルがあり、AGENTS.md・channels.json・Skills の写しが正本と合うか */
export function checkParent(root = top) {
  const out = [], conf = json(root, "tools/kit/children.json");
  for (const c of conf.children) try { bundle(c, root); } catch (e) { out.push(`${c.repo} に配るものが読めない：${e.message}`); }
  if (block(read(root, "AGENTS.md"))?.text !== read(root, "tools/kit/AGENTS.common.md")) out.push("AGENTS.md の「共通」の印の中が、tools/kit/AGENTS.common.md と違う（kit.mjs self で写す）");
  if (JSON.stringify(json(root, CHANNELS)) !== JSON.stringify({ guild: conf.guild, ...conf.discord })) out.push(`${CHANNELS} が children.json と違う`);
  return out;
}

const git = (root, ...args) => { const r = spawnSync("git", ["-C", root, ...args], { encoding: "utf8", windowsHide: true }); return r.status === 0 ? r.stdout.trim() : null; };
export const repoOf = (url) => /[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url ?? "")?.[1] ?? null;

/** 子に配る。上書きすると子の直しが消えるものがあれば、何も書かずに止まる */
export function sync(target, child, { parent = top, commit = null, force = false } = {}) {
  const files = bundle(child, parent), old = existsSync(join(target, LOCK)) ? json(target, LOCK).files : {};
  const lost = Object.entries(files).filter(([f, text]) => existsSync(join(target, f)) && ![hash(text), old[f]].includes(hash(read(target, f)))).map(([f]) => f);
  const gone = Object.keys(old).filter((f) => f !== BLOCK && !(f in files) && existsSync(join(target, f)));
  lost.push(...gone.filter((f) => hash(read(target, f)) !== old[f]));
  const inner = child.groups.includes("base") ? read(parent, "tools/kit/AGENTS.common.md") : null;
  if (inner !== null) {
    const now = existsSync(join(target, "AGENTS.md")) ? block(read(target, "AGENTS.md")) : null;
    if (!now) throw new Stop("AGENTS.md がないか、「共通」の印がない。何も書かずに止めた");
    if (now.text && ![hash(inner), old[BLOCK]].includes(hash(now.text))) lost.push(BLOCK);
  }
  if (lost.length && !force) throw new Stop(`子で変えられたファイルがある。中身を見て、親に取り込むか捨てるかを決めてから --force で配る：\n${lost.map((f) => `- ${f}`).join("\n")}`);
  for (const [f, text] of Object.entries(files)) write(target, f, text);
  for (const f of gone) rmSync(join(target, f));
  const lock = { note: "親の study-plan から配られたファイルの控え。手で直さない。直すときは親で直して配り直す", parent: json(parent, "tools/kit/children.json").parent, commit, groups: child.groups, files: Object.fromEntries(Object.entries(files).map(([f, t]) => [f, hash(t)]).sort()) };
  if (inner !== null) {
    write(target, "AGENTS.md", withBlock(read(target, "AGENTS.md"), inner));
    lock.files[BLOCK] = hash(inner);
  }
  write(target, LOCK, `${JSON.stringify(lock, null, 2)}\n`);
  return { count: Object.keys(files).length, removed: gone };
}

/** まだないファイルだけを、ひな形から置く */
export function init(target, child, parent = top) {
  const name = child.repo.split("/")[1], made = [];
  const places = { "AGENTS.md": "AGENTS.md", "claude.md": "CLAUDE.md", "areas.json": "tools/dev/areas.json", "local.mjs": "tools/dev/local.mjs", "settings.json": ".claude/settings.json", "glossary.md": "docs/glossary.md", "records.md": "docs/records/README.md" };
  for (const [from, to] of Object.entries(places)) if (!existsSync(join(target, to))) { write(target, to, read(parent, `tools/kit/start/${from}`).replaceAll("{{repo}}", child.repo).replaceAll("{{name}}", name)); made.push(to); }
  return made;
}

const gh = (path) => { const r = spawnSync("gh", ["api", path], { encoding: "utf8", windowsHide: true, maxBuffer: 1 << 27 }); if (r.status !== 0) throw new Stop((r.stderr || r.error?.message || "読めない").trim().slice(0, 160)); return JSON.parse(r.stdout); };

function status() {
  for (const c of json(top, "tools/kit/children.json").children) {
    try {
      const lock = JSON.parse(Buffer.from(gh(`repos/${c.repo}/contents/${LOCK}`).content, "base64").toString("utf8")).files, now = bundle(c);
      const old = [...Object.keys(now).filter((f) => lock[f] !== hash(now[f])), ...Object.keys(lock).filter((f) => f !== BLOCK && !(f in now))];
      if (lock[BLOCK] && lock[BLOCK] !== hash(read(top, "tools/kit/AGENTS.common.md"))) old.push(BLOCK);
      console.log(`${c.repo}：${old.length ? `古い（${old.length} 件：${old.slice(0, 5).join("、")}${old.length > 5 ? " ほか" : ""}）` : "親と同じ"}`);
    } catch (e) { console.log(`${c.repo}：読めない、またはまだ配っていない（${e.message}）`); }
    try { for (const i of gh(`repos/${c.repo}/issues?state=open&per_page=100&labels=${encodeURIComponent("親へ")}`)) if (!i.pull_request) console.log(`  親へ：#${i.number} ${i.title}（${i.html_url}）`); }
    catch (e) { console.log(`  Issue を読めない（${e.message}）`); }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === resolve(process.argv[1]).toLowerCase()) {
  const [action, dir] = process.argv.slice(2), force = process.argv.includes("--force"), isParent = existsSync(join(top, "tools/kit/manifest.json"));
  try {
    if (action === "check") {
      const bad = isParent ? checkParent() : drift(top);
      for (const b of bad) console.log(`${process.env.GITHUB_ACTIONS ? "::error::" : "✗ "}${isParent ? b : `${b} が、親の study-plan から配られたものと違う。ここでは直さず、親で直して配り直す`}`);
      // Skills は、そのリポジトリだけのものも見る。読み込みは、上のずれを出したあと（skills.mjs が壊れていても、ずれは伝わる）
      const { problems } = await import("../dev/lib/skills.mjs"), skills = problems(top, (await import("../dev/local.mjs")).CLAUDE_ONLY_SKILLS);
      for (const s of skills) console.log(`${process.env.GITHUB_ACTIONS ? "::error::" : "✗ "}${s}`);
      if (bad.length || skills.length) process.exitCode = 1; else console.log("共通のファイルと Skills：問題なし");
    } else if (!isParent) throw new Stop("これは子のリポジトリ。使えるのは check だけ。配るのは親の study-plan から");
    else if (action === "self") { write(top, "AGENTS.md", withBlock(read(top, "AGENTS.md"), read(top, "tools/kit/AGENTS.common.md"))); console.log("AGENTS.md に写した"); }
    else if (action === "status") status();
    else if (action === "sync" || action === "init") {
      if (!dir || !existsSync(dir) || !statSync(dir).isDirectory()) throw new Stop("子のフォルダを書く");
      const name = repoOf(git(dir, "remote", "get-url", "origin")), child = json(top, "tools/kit/children.json").children.find((c) => c.repo.toLowerCase() === name?.toLowerCase());
      if (!child) throw new Stop(`${name ?? dir} は children.json にない`);
      const bad = checkParent();
      if (bad.length) throw new Stop(`親が合っていない：\n${bad.join("\n")}`);
      if (git(top, "status", "--porcelain")) throw new Stop("親に、コミットしていない変更がある。コミットしてから配る（どの版を配ったかを残すため）");
      const made = action === "init" ? init(dir, child) : [], r = sync(dir, child, { commit: git(top, "rev-parse", "HEAD"), force });
      console.log(`${child.repo}：${r.count} ファイルを配った${made.length ? `。ひな形から作った：${made.join("、")}` : ""}${r.removed.length ? `。消した：${r.removed.join("、")}` : ""}\n子のフォルダで差分を確かめ、ブランチを切って PR にする`);
    } else throw new Stop("使い方：kit.mjs check | sync <フォルダ> | init <フォルダ> | status");
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    console.error(e.message);
    process.exitCode = 1;
  }
}
