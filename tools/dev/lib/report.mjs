// 読んだものを、短い文章にする（status とフックの始まり）。
import { config } from "./config.mjs";
import { STATUS, byTurn, explain } from "./model.mjs";

const ago = (iso, now = Date.now()) => {
  const h = Math.floor((now - Date.parse(iso)) / 36e5);
  return h < 1 ? "1 時間以内" : h < 48 ? `${h} 時間前` : `${Math.floor(h / 24)} 日前`;
};
/** 作業中・中断の 1 行。PR が出ているもの・止まっている理由も書き、終わった作業を別の AI がやり直さないようにする */
const doing = (i, prs) => {
  const pr = prs.find((p) => p.headRefName === i.claim.branch);
  return `- #${i.n} ${i.title}：${[STATUS[i.status], i.claim.ai, `\`${i.claim.branch}\``, ...(i.claim.legacy ? ["前の形の予約"] : i.claim.unreadable ? ["中身が読めない予約"] : []), ago(i.claim.lastCommit && i.claim.lastCommit > i.claim.at ? i.claim.lastCommit : i.claim.at), ...(pr ? [`PR #${pr.number} ${pr.isDraft ? "は下書き" : "が確認とマージを待っている"}`] : [])].join("、")}${i.claim.next ? `。次：${i.claim.next}` : ""}${i.claim.state === "paused" && i.claim.reason ? `（止めた理由：${i.claim.reason}）` : ""}`;
};
const line = (i) => `- #${i.n} ${i.title}${i.priority === "high" ? "［優先］" : ""}${i.impact ? `（${i.impact} 件が待っている）` : ""}${i.canAutoStart === false && i.status === "ready" ? `［自律では選ばない：${explain(i, { only: "auto" }).join("・")}］` : ""}`;
const waiting = (i) => `- #${i.n} ${i.title} ← ${[...i.waitingFor.map((d) => `#${d}`), ...i.waitingOutside].join("・") || explain(i, { only: "block" }).join("・")}${i.blockingPaths?.some((p) => p.length > 2) ? `（閉じた依存先の先：${i.blockingPaths.filter((p) => p.length > 2).map((p) => p.map((n) => `#${n}`).join(" → ")).join("、")}）` : ""}`;

export function brief(data, limit = 8) {
  const open = data.issues.filter((i) => i.open);
  const of = (...s) => open.filter((i) => s.includes(i.status)).sort(byTurn);
  const out = [];
  if (data.notices?.length) out.push(data.notices.map((x) => `注意：${x}`).join("\n"));
  const gaps = data.quality?.gaps ?? [];
  if (gaps.length) out.push(`## 取得が不完全（${data.quality.status}）\n${gaps.map((g) => `- ${g.what}（${g.kind}）${g.blocksAll ? "：着手できるとは言わない" : ""}`).join("\n")}`);
  const list = (title, items, text = line) => {
    if (items.length) out.push(`## ${title}（${items.length}）\n${items.slice(0, limit).map(text).join("\n")}${items.length > limit ? `\n- ほか ${items.length - limit} 件` : ""}`);
  };
  list("作業中・中断（重ねて始めない）", of("wip", "paused"), (i) => doing(i, data.prs));
  list("着手できる（上から順に）", of("ready"));
  list("待ち", of("wait"), waiting);
  list("本人が決めること", of("decision"));
  list("開いている PR", data.prs, (p) => `- #${p.number} ${p.title}（${p.headRefName}${p.isDraft ? "、下書き" : ""}）`);
  list("問題", data.problems.filter((p) => p.level !== "note"), (p) => `- ${p.text}`);
  const claimed = new Set(Object.values(data.claims).map((c) => c.branch));
  const loose = data.prs.filter((p) => !claimed.has(p.headRefName) && /^(feature|fix|chore|experiment)\/\d+/.test(p.headRefName));
  list("着手の予約がない Issue の PR", loose, (p) => `- #${p.number}（${p.headRefName}）`);
  if (!open.length) out.push("開いている Issue はない。");
  return out.join("\n\n");
}

export const docsFor = (areas) => [...new Set(config.areas.filter((a) => areas.includes(a.key)).flatMap((a) => a.docs))];
