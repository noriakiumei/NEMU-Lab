// 行動記録ファイル（src/behavior-record/）を読む・足す・確かめる。使い方は src/behavior-record/README.md。
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DIR = new URL("../../src/behavior-record/", import.meta.url);
const read = (name) => readFileSync(new URL(name, DIR), "utf8");
const lines = (name) => read(name).split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
export const readLog = () => lines("log.jsonl");
export const readSwitches = () => lines("switches.jsonl");
export const writeSwitches = (all) => writeFileSync(new URL("switches.jsonl", DIR), all.map((x) => `${JSON.stringify(x)}\n`).join(""));

const TYPES = {
  object: (v) => typeof v === "object" && v !== null && !Array.isArray(v),
  array: Array.isArray,
  string: (v) => typeof v === "string",
  number: (v) => typeof v === "number",
  integer: Number.isInteger,
  null: (v) => v === null,
};

/** v がスキーマ s に合わないところ（schema.json が使っている書き方だけ） */
function wrongs(v, s, at) {
  if (s.enum && !s.enum.includes(v)) return [`${at}：${s.enum.join("・")} のどれかにする`];
  if (s.type && ![s.type].flat().some((t) => TYPES[t](v))) return [`${at}：${[s.type].flat().join(" か ")} にする`];
  const out = [];
  if (typeof v === "string" && (v.length < (s.minLength ?? 0) || (s.pattern && !new RegExp(s.pattern).test(v)))) out.push(`${at}：形が違う（${s.pattern ?? "空"}）`);
  if (typeof v === "number" && (v < (s.minimum ?? -Infinity) || v > (s.maximum ?? Infinity))) out.push(`${at}：${s.minimum ?? ""}〜${s.maximum ?? ""} にする`);
  if (Array.isArray(v)) v.forEach((x, i) => s.items && out.push(...wrongs(x, s.items, `${at}[${i}]`)));
  else if (TYPES.object(v)) {
    for (const key of s.required ?? []) if (!(key in v)) out.push(`${at}：${key} がない`);
    for (const key of Object.keys(v)) {
      if (s.properties?.[key]) out.push(...wrongs(v[key], s.properties[key], `${at}.${key}`));
      else if (s.additionalProperties === false) out.push(`${at}：${key} は、決めていない項目`);
    }
  }
  return out;
}

/** 行動記録ファイルの、形の違うところの一覧 */
export function check(log = readLog()) {
  const { $defs } = JSON.parse(read("schema.json"));
  const out = wrongs(JSON.parse(read("play.json")), $defs.play, "play.json");
  readSwitches().forEach((x, i) => out.push(...wrongs(x, $defs.switch, `switches.jsonl ${i + 1} 行め`)));
  const seen = new Set();
  log.forEach((x, i) => {
    const at = `log.jsonl ${i + 1} 行め`;
    out.push(...wrongs(x, $defs.log, at));
    if (seen.has(x.id)) out.push(`${at}：id ${x.id} が重なっている`);
    if (x.type && !x.id?.startsWith(`${x.type}-`)) out.push(`${at}：id は ${x.type}- で始める`);
    if (x.replaces && !seen.has(x.replaces)) out.push(`${at}：replaces の ${x.replaces} が、前の行にない`);
    seen.add(x.id);
  });
  return out;
}

const brief = (x, old) => `${x.date} ${x.id}${old ? "（今は使わない）" : ""}${x.prs.length ? ` PR ${x.prs.join("・")}` : ""}\n  ${x.what}\n  理由：${x.why}${x.measured ? `\n  測った結果：${x.measured.map((m) => `${m.name} ${m.before ?? "なし"} → ${m.after}${m.unit}`).join("、")}` : ""}\n  場所：${x.where.join("、")}`;

function main([command, ...args]) {
  const log = readLog();
  const replaced = new Set(log.map((x) => x.replaces));
  if (command === "show") {
    const now = log.filter((x) => x.type === "design" && !replaced.has(x.id));
    const fixes = log.filter((x) => x.type === "fix").reverse();
    console.log(`# いま使っている設計\n${now.map((x) => brief(x)).join("\n")}\n\n# 直した記録\n${fixes.map((x) => brief(x)).join("\n")}`);
  } else if (command === "find" && args[0]) {
    console.log(log.filter((x) => JSON.stringify(x).includes(args[0])).map((x) => brief(x, replaced.has(x.id))).join("\n") || "見つからない");
  } else if (command === "switch" && args[0]) {
    const found = readSwitches().filter((x) => x.from === args[0] && (!args[1] || x.to === args[1])).sort((a, b) => (a.human ?? a.ai) - (b.human ?? b.ai));
    console.log(found.map((x) => `${x.from} → ${x.to}　AI ${x.ai}　人 ${x.human ?? "まだ"}`).join("\n") || "飛んで見える所は、見つかっていない");
  } else if (command === "add" && args[0]) {
    const entry = { date: new Date().toLocaleDateString("sv"), prs: [], replaces: null, ...JSON.parse(readFileSync(args[0], "utf8")) };
    const bad = check([...log, entry]);
    if (bad.length) throw new Error(bad.join("\n"));
    appendFileSync(new URL("log.jsonl", DIR), `${JSON.stringify(entry)}\n`);
    console.log(brief(entry));
  } else if (command === "check") {
    const bad = check(log);
    console.log(bad.join("\n") || "問題なし");
    if (bad.length) process.exitCode = 1;
  } else {
    console.log("使い方：node scripts/links/record.mjs show | find <言葉> | switch <動き> [<動き>] | add <JSON ファイル> | check");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
