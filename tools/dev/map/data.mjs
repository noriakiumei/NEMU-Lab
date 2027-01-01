// Issue マップに渡すものを、判定（model.mjs）の出力から作る。判定はここでも画面でもやり直さない。
// - 画面に要る欄だけを渡す。Issue の本文・予約の所有者（ownerId）・予約の範囲などは渡さない
// - 本文の検索は、ここで絞り込んで番号だけを返す（search）
// - 理由ごとの「解除条件」の言葉は、ここで付ける（画面は出すだけ）
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { REASONS } from "../lib/model.mjs";

/** 理由ごとに、何が起きれば止まらなくなるか */
export const UNBLOCK = {
  closed: "開き直す",
  decision: "本人が決め、「要相談」を外す",
  claimed: "担当が finish する（止まっていれば pause のあと引き取る）",
  paused: "resume <番号> で続ける",
  epic: "子の Issue を終わらせる（子から選ぶ）",
  "dependency-open": "依存先を完了で閉じる",
  "dependency-behind-closed": "閉じた依存先の先にある前提を完了で閉じる（閉じ方が違えば閉じ直す）",
  "dependency-dropped": "依存を外すか、別の Issue に替える",
  "dependency-unconfirmed": "依存先が完了か確かめ、「完了」で閉じ直す",
  "dependency-missing": "存在する Issue に付け直すか、依存を外す",
  "dependency-unknown": "読み直す（取得が直れば判定できる）",
  "dependency-inconsistent": "読み直す",
  "dependency-pr": "依存先の PR をマージする",
  "dependency-self": "自分自身への依存を外す",
  "dependency-inherited": "親が待っている前提を終わらせる",
  "external-dependency": "外のリポジトリの Issue が終わったか人が確かめ、行を消す",
  cycle: "循環の中のどれかの依存を外す",
  "parent-unavailable": "親の Issue を読めるようにする（読み直す）",
  "parent-other-repo": "親の前提を人が確かめる",
  "parent-cycle": "親子の輪を切る",
  "parent-partial": "読み直す（親の Issue の、上限で切れた欄を取り切る）",
  "record-partial": "読み直す（上限で切れた欄を取り切る）",
  "fetch-incomplete": "読み直す（GitHub からの取得を直す）",
  "no-done-when": "本文に完了条件（- [ ] の行）を書く",
  "no-kind": "種類のラベルを付ける",
  "body-dependency": "本文の Depends on を GitHub の依存に移すか、照合済みにする",
  "for-human": "本人が着手を頼む",
  "no-area": "領域のラベルを付ける",
};

const ISSUE_KEYS = ["n", "title", "open", "lifecycle", "labels", "areas", "kind", "priority", "who", "parent", "parentRef", "children", "openChildren", "blocks", "deps", "inheritedDeps", "allDeps", "bodyDeps", "external", "milestone", "createdAt", "updatedAt", "closedAt", "partial",
  "status", "work", "readiness", "dataQuality", "waitingFor", "waitingOutside", "conflicts", "canStart", "canAutoStart", "canMerge", "reasonCodes", "impact", "inCycle", "staleDays"];
/** 予約のうち、画面に出してよい欄。ownerId・base・scope・sha は出さない */
const CLAIM_KEYS = ["ai", "branch", "state", "generation", "legacy", "unreadable", "since", "at", "next", "reason", "lastCommit"];
const pickKeys = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
const DOC = /(?:docs|app|server|tools)\/[\w./-]+\.md\b|(?:AGENTS|DESIGN|FOUNDATION)\.md\b/g;

/** 循環のかたまりを、たどれる順の輪にする（#a → #b → #a） */
function ring(members, next) {
  const inside = new Set(members), start = members[0], from = new Map([[start, null]]), queue = [start];
  for (const n of queue) for (const m of next(n)) {
    if (m === start) { const path = [start]; for (let c = n; c !== start; c = from.get(c)) path.splice(1, 0, c); return [...path, start]; }
    if (inside.has(m) && !from.has(m)) { from.set(m, n); queue.push(m); }
  }
  return [...members, start];
}

/** 開発記録から、Issue の番号と題だけを読む（先頭の数行） */
export function recordIndex(top) {
  const dir = join(top, "docs", "records"), out = [];
  if (!existsSync(dir)) return out;
  for (const year of readdirSync(dir).filter((y) => /^\d{4}$/.test(y))) for (const f of readdirSync(join(dir, year)).filter((f) => f.endsWith(".md"))) {
    const head = readFileSync(join(dir, year, f), "utf8").slice(0, 1200);
    const issues = [...new Set([...(/^- Issue[：:](.*)$/m.exec(head)?.[1] ?? "").matchAll(/#(\d+)/g)].map((m) => +m[1]))];
    out.push({ path: `docs/records/${year}/${f}`, title: /^# (.+)/m.exec(head)?.[1].trim() ?? f, issues });
  }
  return out.sort((a, b) => b.path.localeCompare(a.path));
}

/** 判定の出力を、画面に渡す形にする。data は load() か demo() の結果 */
export function shape(data, { areas, repo }) {
  const byN = new Map(data.issues.map((i) => [i.n, i]));
  const areaDocs = new Map(areas.map((a) => [a.key, a.docs]));
  const records = data.records ?? [];
  const prByBranch = new Map((data.prs ?? []).map((p) => [p.headRefName, p]));
  const prByNumber = new Map((data.prs ?? []).map((p) => [p.number, p]));
  const issues = data.issues.map((i) => {
    const docs = new Set([...String(i.body ?? "").matchAll(DOC)].map((m) => m[0]));
    for (const a of i.areas) for (const d of areaDocs.get(a) ?? []) docs.add(d);
    const claim = i.claim ? pickKeys(i.claim, CLAIM_KEYS) : null;
    // PR：Issue に結び付いた PR と、予約のブランチの PR。開いている PR の CI の結果を添える
    const prs = new Map((i.prs ?? []).map((p) => [p.number, { number: p.number, title: p.title, state: p.state, isDraft: !!p.isDraft, checks: prByNumber.get(p.number)?.checks ?? null }]));
    const head = claim && prByBranch.get(claim.branch);
    if (head && !prs.has(head.number)) prs.set(head.number, { number: head.number, title: head.title, state: "OPEN", isDraft: !!head.isDraft, checks: head.checks ?? null });
    return {
      ...pickKeys(i, ISSUE_KEYS),
      claim, prs: [...prs.values()],
      docs: [...docs], records: records.filter((r) => r.issues?.includes(i.n)).map((r) => ({ path: r.path, title: r.title })),
      reasons: i.reasonCodes.map((c) => ({ code: c, kind: REASONS[c]?.[0] ?? "note", text: REASONS[c]?.[1] ?? c, fix: UNBLOCK[c] ?? "" })),
      // 待っているものと、そこまでの道筋（判定の blockingIssues。blockingPaths は path と同じなので送らない）
      blockingIssues: i.blockingIssues.map((b) => ({ n: b.n, why: b.why, path: b.path, ...(b.inherited ? { inherited: true } : {}) })),
      cyclePath: i.inCycle ? ring(i.conflicts.find((c) => c.kind === "cycle")?.members ?? [i.n], (n) => [...(byN.get(n)?.allDeps ?? []), ...(byN.get(n)?.openChildren ?? [])]) : null,
      // 作業中・中断なのに、前提が欠けた（着手したあとで依存が増えた・開き直された）
      drifted: i.open && i.work !== "none" && !["ready", "epic", "decision"].includes(i.readiness),
    };
  });
  return {
    schema: data.schema, at: data.at ?? null, basis: data.basis ?? null, repo: data.repo ?? repo,
    quality: data.quality ?? { status: "complete", gaps: [] },
    issues, problems: data.problems,
    prs: (data.prs ?? []).map((p) => pickKeys(p, ["number", "title", "isDraft", "headRefName", "checks"])),
    claimHold: !!data.claimHold,
    config: { areas: areas.map((a) => pickKeys(a, ["key", "name", "color", "docs"])), repo },
  };
}

/** 本文まで含めた検索。言葉をすべて含む Issue の番号だけを返す */
export function searcher(data) {
  const text = new Map(data.issues.map((i) => [i.n, `#${i.n} ${i.title} ${i.body ?? ""} ${i.labels.join(" ")}`.toLowerCase()]));
  return (q) => {
    const words = String(q ?? "").slice(0, 200).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 10);
    if (!words.length) return [];
    const out = [];
    for (const [n, t] of text) if (words.every((w) => t.includes(w))) out.push(n);
    return out;
  };
}
