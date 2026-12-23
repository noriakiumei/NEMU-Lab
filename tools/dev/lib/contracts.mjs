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
