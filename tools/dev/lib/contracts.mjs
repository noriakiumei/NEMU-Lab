// 共通の境目（ほかの作業と一緒に変えると壊れやすい約束）と、作業どうしの重なりを見つける。
// overlap と start が使う。止めはしない（重なったら先に入れるほうを決める。docs/development/WORKFLOW.md の「並行で進める」）。
// 約束の一覧は、リポジトリごとに違うので local.mjs に置く。
import { CONTRACTS } from "../local.mjs";

export { CONTRACTS };

/** ファイル（またはフォルダ・前方一致のパス）が触る約束 */
export function contractsOf(files) {
  const hit = new Set();
  for (const f of files) for (const c of CONTRACTS) if (c.paths.some((p) => p.test(f) || (f.endsWith("/") && p.source.replace(/\\/g, "").startsWith(`^${f}`)))) hit.add(c.key);
  return [...hit];
}
export const contractName = (key) => CONTRACTS.find((c) => c.key === key)?.name ?? key;

/** Issue の本文の「変更予定の場所」から、パスを抜き出す（`…` で囲んだもののうち、/ か . を含むもの） */
export function plannedPaths(body = "") {
  const m = /^#+\s*変更予定の場所\s*$([\s\S]*?)(?=^#+\s|(?![\s\S]))/m.exec(String(body).replace(/\r\n/g, "\n"));
  if (!m) return [];
  return [...new Set([...m[1].matchAll(/`([^`\s]+)`/g)].map((x) => x[1].replace(/^\.\//, "")).filter((p) => /[/.]/.test(p) && !/^https?:/.test(p)))];
}

/** パスどうしが重なるか（同じファイル、またはフォルダの中） */
const near = (a, b) => a === b || (a.endsWith("/") && b.startsWith(a)) || (b.endsWith("/") && a.startsWith(b));

/**
 * 自分と、ほかの作業の重なり。
 * mine / others[i]：{ name, files: 実際に変えたファイル（rename の前後を含む）, scope: 変更予定のパス }
 * 返すのは、重なりのあるものだけ：{ name, files: 同じファイル, planned: 予定と重なるパス, contracts: 同じ約束 }
 */
export function conflicts(mine, others) {
  const myFiles = mine.files ?? [], myScope = mine.scope ?? [], myAll = [...myFiles, ...myScope];
  const myContracts = new Set(contractsOf(myAll));
  const out = [];
  for (const o of others) {
    const files = (o.files ?? []).filter((f) => myFiles.includes(f));
    const theirs = [...(o.files ?? []), ...(o.scope ?? [])];
    const planned = [...new Set(theirs.filter((t) => myAll.some((m) => near(m, t))).filter((t) => !files.includes(t)))];
    const contracts = contractsOf(theirs).filter((k) => myContracts.has(k));
    if (files.length || planned.length || contracts.length) out.push({ name: o.name, files, planned, contracts });
  }
  return out;
}

/**
 * overlap で比べる相手。差分を見られないもの（origin にも手元にもないブランチ・fork の PR・まだ push していない別の PC の作業）は files: null にし、比べたことにしない。
 * worktrees：[{ path, branch }]（自分と main を除いたもの）、local(path)・remote(branch)：変わったファイルか null（remote は、origin にないときも null）
 */
export function overlapTargets({ branch, prs, claims, worktrees, local, remote }) {
  const others = new Map(worktrees.map((w) => [w.branch ?? w.path, { name: w.branch ?? w.path, files: local(w.path) }]));
  for (const b of new Set([...prs.map((p) => p.headRefName), ...claims.map((c) => c.branch)])) if (b && b !== branch && !others.has(b)) others.set(b, { name: b, files: remote(b) });
  // まだ差分のない作業も、予約の変更予定の場所で比べる
  for (const c of claims) if (c.branch && c.branch !== branch) others.set(c.branch, { ...others.get(c.branch), name: `${c.branch}（#${c.issue}、${c.ai}）`, scope: c.scope ?? [] });
  return [...others.values()];
}

/**
 * overlap が出す文。files が null のもの（差分を取れなかった）は「比べられなかった」と名前を出し、「重なりはない」とは言わない。
 * mine：{ files, scope }、others：[{ name, files, scope }]
 */
export function overlapLines(mine, others) {
  if (mine.files && !mine.files.length && !mine.scope?.length) return ["このブランチに、main からの変更はない"];
  const few = (l) => `${l.slice(0, 10).join("、")}${l.length > 10 ? ` ほか ${l.length - 10} 件` : ""}`;
  const hits = conflicts(mine, others), unread = others.filter((o) => o.files === null).map((o) => o.name);
  const out = hits.map((h) => `${h.name} と重なる：${[h.files.length ? `同じファイル ${few(h.files)}` : "", h.planned.length ? `変更予定 ${few(h.planned)}` : "", h.contracts.length ? `共通の境目 ${h.contracts.map(contractName).join("・")}` : ""].filter(Boolean).join("。")}`);
  if (!mine.files) out.push("このブランチの変更を取れなかった（比べる元の origin/main を読めない）。比べたのは、変更予定の場所だけ");
  if (unread.length) out.push(`比べられなかった：${few(unread)}（差分を取れない。まだ push されていない、fork の PR、main と分かれた場所が見つからない、など）`);
  if (hits.length) out.push("先に入れるほうを決める。共通の境目は、その変更だけの PR を先に入れる（docs/development/WORKFLOW.md の「並行で進める」）");
  else out.push(mine.files && !unread.length ? `重なりはない（${others.length} 本と比べた）` : "見つかった重なりはないが、比べられなかったものがあるので、重なりがないとは言えない");
  return out;
}
