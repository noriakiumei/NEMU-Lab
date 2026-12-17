// 読んだものを、短い文章にする（status とフックの始まり）。
import { config } from "./config.mjs";
import { STATUS, byTurn } from "./model.mjs";

const ago = (iso, now = Date.now()) => {
  const h = Math.floor((now - Date.parse(iso)) / 36e5);
  return h < 1 ? "1 時間以内" : h < 48 ? `${h} 時間前` : `${Math.floor(h / 24)} 日前`;
};
const line = (i) => `- #${i.n} ${i.title}${i.priority === "high" ? "［優先］" : ""}${i.impact ? `（${i.impact} 件が待っている）` : ""}`;

export function brief(data, limit = 8) {
  const open = data.issues.filter((i) => i.open);
  const of = (...s) => open.filter((i) => s.includes(i.status)).sort(byTurn);
  const out = [];
  const list = (title, items, text = line) => {
    if (items.length) out.push(`## ${title}（${items.length}）\n${items.slice(0, limit).map(text).join("\n")}${items.length > limit ? `\n- ほか ${items.length - limit} 件` : ""}`);
  };
  list("作業中・中断（重ねて始めない）", of("wip", "paused"), (i) => `- #${i.n} ${i.title}：${STATUS[i.status]}、${i.claim.ai}、\`${i.claim.branch}\`、${ago(i.claim.lastCommit && i.claim.lastCommit > i.claim.at ? i.claim.lastCommit : i.claim.at)}${i.claim.next ? `。次：${i.claim.next}` : ""}`);
  list("着手できる（上から順に）", of("ready"));
  list("待ち", of("wait"), (i) => `- #${i.n} ${i.title} ← ${[...i.waitingFor.map((d) => `#${d}`), ...i.waitingOutside].join("・")}`);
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
