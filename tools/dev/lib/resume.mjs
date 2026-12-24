// 下書きから正式な記録の「自動」の欄を作る・記録を見つけて続きを書けるようにする・始めるときの短い要約を作る。
// Claude Code と Codex のフック（hook.mjs）と、フックがないときの CLI（dev.mjs record・brief）が同じものを使う。
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Stop, git, readOnly } from "./sh.mjs";
import { areasOf, config } from "./config.mjs";
import { docsFor } from "./report.mjs";
import { contractName, contractsOf } from "./contracts.mjs";
import { aiName, atomicWrite, changedSince, createExclusive, draftDir, facts, interrupted, lastTests, lock, patchDraft, readDraft, scrub, treeId, updateDraft } from "./drafts.mjs";
import { SECTIONS, applyAuto, findRecords, jstText, latest, needsRecord, sections, template } from "./records.mjs";

const NL = "\n";
const RESULT = { passed: "通った", failed: "落ちた", unknown: "動かすあいだに中身が変わった（通ったことにしない）", partial: "一部だけ動かした（残りは動かしていない）", skipped: "動かしていない" };
const ago = (iso, now) => { const h = Math.floor((now - Date.parse(iso)) / 36e5); return !iso ? "不明" : h < 1 ? "1 時間以内" : h < 48 ? `${h} 時間前` : `${Math.floor(h / 24)} 日前`; };
const few = (l, n = 3) => `${l.slice(0, n).join("、")}${l.length > n ? ` ほか ${l.length - n} 件` : ""}`;
const short = (s) => (s ? s.slice(0, 7) : "不明");

/** 変わったファイルを、上の 2 段のフォルダでまとめる */
export function places(files) {
  const by = new Map();
  for (const f of files) { const k = f.split("/").slice(0, f.split("/").length > 2 ? 2 : 1).join("/"); by.set(k, (by.get(k) ?? 0) + 1); }
  return [...by].map(([k, n]) => `${k}（${n}）`);
}

/** 足した行に出てくる要件の ID のうち、要件の文書（記録を除く docs/）にもあるもの */
function requirementIds(top, base) {
  if (!base) return [];
  const diff = git(["diff", "-U0", "--no-color", base], { cwd: top, quiet: true }) ?? "";
  const ids = [...new Set([...diff.matchAll(/^\+.*$/gm)].flatMap((m) => m[0].match(/\b(?:[A-Z]{1,4}-\d{2,4}|[RN]\d{2})\b/g) ?? []))].slice(0, 30);
  return ids.filter((id) => (git(["grep", "-l", "-w", "-I", "-e", id, "--", "docs", ":!docs/records"], { cwd: top, quiet: true }) ?? "").trim()).slice(0, 8);
}

/** 記録の「自動」の欄。試験は、今の中身と比べて「そのあとに変わった」を必ず書く */
export async function autoBlock(f, draft, { tree, now = new Date(), deep = true } = {}) {
  const lines = [`- ブランチ：\`${f.branch}\``, `- 基準：\`${short(f.base)}\`（origin/main との分かれ目${f.behind ? `。手元の origin/main は ${f.behind} コミット先` : ""}）`];
  const code = f.changed.filter(needsRecord);
  lines.push(`- 変わった場所：${places(f.changed).join("、") || "まだない"}${f.dirty.length ? `（コミットしていないもの ${f.dirty.length} 件）` : ""}`);
  const contracts = contractsOf(f.changed);
  if (contracts.length) lines.push(`- 変えた共通の境目：${contracts.map(contractName).join("、")}`);
  const specs = docsFor(areasOf(f.changed).map((a) => a.key));
  if (specs.length) lines.push(`- 領域の仕様：${specs.join("、")}`);
  if (deep) { const ids = requirementIds(f.top, f.base); if (ids.length) lines.push(`- 要件の ID：${ids.join("、")}（\`dev.mjs trace <ID>\` で文書・テストを探す）`); }
  const tests = lastTests(draft);
  const { jobs, plan } = await import("../ci-plan.mjs");
  const want = plan(f.changed);
  lines.push("- 試験（`dev.mjs test` が残したもの。動かしていないものは通ったことにしない）：");
  for (const t of tests) {
    const since = t.result === "passed" || t.result === "partial" ? changedSince(t, { cwd: f.top, tree }) : [];
    const after = since === null ? "。そのあとの変化は分からない（もう一度動かす）" : since.length ? `。そのあとに変わった：${few(since)}（今の差分の証拠ではない）` : "";
    lines.push(`  - ${t.name}：${RESULT[t.result] ?? t.result}（\`${short(t.sha)}\`${t.dirty ? "＋コミットしていない変更" : ""}、${jstText(t.at)}）${after}`);
  }
  const notRun = Object.keys(jobs).filter((k) => want[k] && !tests.some((t) => t.job === k || t.job === "all"));
  if (notRun.length) lines.push(`  - 選ばれたが動かしていない：${notRun.map((k) => jobs[k].name).join("、")}`);
  if (!tests.length && !notRun.length) lines.push("  - なし");
  if (!code.length) lines.push("- 記録の要るコードの変更：まだない");
  lines.push(`- 状態：${draft?.state === "paused" ? "中断" : draft?.state === "done" ? "終了" : "作業中"}（最終保存 ${jstText(draft?.savedAt ?? now.toISOString())}）${draft?.next ? `。次にすること：${draft.next}` : ""}`);
  const machine = tests.filter((t) => t.sha).map((t) => ({ job: t.job, name: t.name, sha: t.sha, result: t.result, dirty: t.dirty }));
  lines.push(`<!-- nemu-tests: ${JSON.stringify(machine)} -->`);
  return lines.join(NL);
}

/** 事実を下書きに保存する（フックの区切り・CLI の record --save）。main では何もしない */
export function saveFacts({ cwd = process.cwd(), now = new Date(), issue, wait, ...change } = {}) {
  const f = facts({ cwd, issue });
  if (!f.key) return { f, draft: null };
  return { f, ...patchDraft(draftDir(f.top), f.key, (prev) => updateDraft(prev, f, { now, ...change }), { wait }) };
}

/**
 * この作業の記録を見つけて「自動」の欄を新しくする。なければ（create なら）作る。
 * ほかの人のファイルは上書きしない：同じ名前があれば -2・-3 を付ける
 * 同じ作業の中では 1 つずつ動く（同時に「ない」と見て、2 つ作らないように）。ほかの作業は待たない
 */
export async function syncRecord({ cwd = process.cwd(), wait, ...o } = {}) {
  if (readOnly()) throw new Stop("読むだけの指定なので、記録を書かない");
  const { top, key } = facts({ cwd, issue: o.issue });
  if (!key) return syncAlone({ cwd, ...o });
  const release = lock(draftDir(top), `${key}.record`, { wait: wait ?? 120e3 });
  try { return await syncAlone({ cwd, wait, ...o }); } finally { release(); }
}
async function syncAlone({ cwd, wait, slug = "", title, ai, session, issue, create = true, now = new Date(), deep = true }) {
  const { f, draft } = saveFacts({ cwd, now, ai, session, issue, wait });
  if (!f.key) return { path: null, why: "main（作業のブランチではない）では、作業キーが決まらない。start で作業のブランチを作る" };
  const { mine, earlier } = findRecords({ top: f.top, key: f.key, issue: f.issue, files: f.changed });
  const tree = treeId(f.top);
  const block = await autoBlock(f, draft, { tree, now, deep });
  let path = mine.at(-1) ?? null, created = false;
  if (path) {
    const old = readFileSync(join(f.top, path), "utf8"), text = applyAuto(old, block);
    if (text !== old) atomicWrite(join(f.top, path), text);
  } else if (create) {
    const base = slug || f.branch.split("/").slice(1).join("-").toLowerCase().replace(/[^a-z0-9-]/g, "").replace(/^\d+-?/, "") || (f.issue ? "" : "work");
    for (let i = 1; i <= 20 && !created; i++) {
      const t = template({ slug: i === 1 ? base : `${base || "work"}-${i}`, title: title && scrub(title, 200), issue: f.issue, key: f.key, ai: ai ? aiName(ai) : "", now, areas: areasOf(f.changed).map((a) => a.name) });
      const full = join(f.top, t.path);
      mkdirSync(join(full, ".."), { recursive: true });
      const text = applyAuto(t.text, block);
      if (createExclusive(full, text)) { path = t.path; created = true; }
    }
    if (!created) throw new Error("記録の名前がすべて使われていた。--title と別の名前で作る");
  }
  if (path) patchDraft(draftDir(f.top), f.key, (d) => ({ ...(d ?? draft), record: path }), { wait });
  return { path, created, earlier, key: f.key };
}

/** バイト数で切る（行の途中では切らない） */
export function fit(text, limit = 4096) {
  if (Buffer.byteLength(text) <= limit) return text;
  const out = [];
  let size = 0;
  for (const line of text.split(NL)) {
    const n = Buffer.byteLength(line) + 1;
    if (size + n > limit - 60) break;
    out.push(line);
    size += n;
  }
  return `${out.join(NL)}${NL}（長いので切った。続きは node tools/dev/dev.mjs status）`;
}

/**
 * 始めるときの短い要約（目安 4 KB）。この作業のことを先に、ほかの作業の記録は「参考」として題だけ出す。
 * issues：GitHub から作った文章（読めなければ、その旨）。session：フックのセッションの ID（なければ CLI）
 */
export function brief({ cwd = process.cwd(), session, ai, issues = "", now = new Date(), limit = 4096, save = true } = {}) {
  const f = facts({ cwd });
  const out = [`${config.repo.split("/")[1]} の今の状態（AGENTS.md の「始めるとき」）。書き込んでよいリモートは origin だけ。`];
  let other = latest(f.top, 3);
  if (f.key) {
    const dir = draftDir(f.top), { draft: prev, problem } = readDraft(dir, f.key);
    const cut = interrupted(prev, session);
    const { mine, earlier } = findRecords({ top: f.top, key: f.key, issue: f.issue, files: f.changed });
    const lines = [`## この作業（${f.key}、\`${f.branch}\`）`];
    if (f.issue) lines.push(`- Issue：#${f.issue}`);
    const rec = mine.at(-1);
    if (rec) {
      const text = readFileSync(join(f.top, rec), "utf8"), s = sections(text);
      const empty = SECTIONS.filter((n) => !s[n]);
      lines.push(`- 記録：${rec}${empty.length ? `（まだ空：${empty.join("・")}）` : ""}`);
      if (s["次の再開地点"]) lines.push(`- 次の再開地点：${s["次の再開地点"].replace(/\s*\n\s*/g, " ").slice(0, 500)}`);
    } else lines.push(`- 記録：まだない（区切りで「dev.mjs record」が作る）${earlier.length ? `。前の PR の記録：${few(earlier, 2)}` : ""}`);
    if (prev?.next) lines.push(`- 中断のときの「次にすること」：${prev.next}`);
    if (problem) lines.push(`- 注意：${problem}`);
    if (prev) {
      lines.push(`- 状態：${prev.state === "paused" ? "中断（pause）" : prev.state === "done" ? "終了（finish）" : "作業中"}。最後の保存 ${jstText(prev.savedAt)}（${ago(prev.savedAt, now)}）`);
      if (cut) lines.push(`- 前のセッション（${cut.ai}）は、区切り（pause・finish）なしで終わった。確かなのは最後の保存までの事実だけ`);
      const moved = f.head !== prev.head ? "コミットが進んだ" : "";
      const newer = f.changed.filter((x) => !prev.changed.includes(x) || prev.dirty.includes(x) !== f.dirty.includes(x));
      if (moved || newer.length) lines.push(`- 最後の保存のあとに変わった（確かめていない）：${[moved, newer.length ? few(newer) : ""].filter(Boolean).join("。")}`);
      for (const t of lastTests(prev).slice(-3)) lines.push(`- 試験「${t.name}」：${RESULT[t.result] ?? t.result}（\`${short(t.sha)}\`${t.dirty ? "＋コミットしていない変更" : ""}、${ago(t.at, now)}）${t.sha !== f.head || f.dirty.length ? "。そのあとに変わっているかもしれない（record で確かめる）" : ""}`);
    }
    lines.push(`- 基準：\`${short(f.base)}\`${f.behind ? `。手元の origin/main は ${f.behind} コミット先（取り込むか確かめる）` : ""}`);
    lines.push(`- 今の差分：${f.changed.length} ファイル${f.dirty.length ? `（コミットしていない ${f.dirty.length}）` : ""}${f.changed.length ? `：${places(f.changed).slice(0, 5).join("、")}` : ""}`);
    // 手元に書けなくても、要約は出す（フックの時間の上限より、ずっと短く待つ）
    if (save && !readOnly()) try { patchDraft(dir, f.key, (d) => updateDraft(d, f, { now, ai, session }), { wait: 3e3 }); } catch (e) { lines.push(`- 注意：下書きを保存できなかった（${e.code ?? "理由は不明"}）`); }
    out.push(lines.join(NL));
    other = other.filter((r) => r.path !== rec);
    if (other.length) out.push(`## ほかの作業の新しい記録（参考。この作業の再開地点ではない）${NL}${other.map((r) => `- ${r.title}（${r.path}）`).join(NL)}`);
  } else if (other.length) {
    out.push(`## 新しい開発記録${NL}${other.map((r, i) => `- ${r.title}（${r.path}）${i === 0 && r.next ? `${NL}  次の再開地点：${r.next.replace(/\s*\n\s*/g, " ").slice(0, 400)}` : ""}`).join(NL)}`);
  }
  out.push(`## Git${NL}${(git(["status", "-sb"], { cwd: f.top, quiet: true }) ?? "").split(NL).slice(0, 8).join(NL)}${NL}${git(["log", "--oneline", "-3"], { cwd: f.top, quiet: true }) ?? ""}`);
  if (issues) out.push(issues);
  return fit(out.join(NL + NL), limit);
}

