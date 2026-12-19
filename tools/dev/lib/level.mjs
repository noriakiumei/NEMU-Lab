// 作業の重さ（軽い・ふつう・重い）を、変わったファイルから決める。推論の深さ・手順・独立レビューの要否は、この 1 か所から決まる。
// 決まりは docs/development/WORKFLOW.md の「作業の重さと分担」。モデルの名前は書かない（深さの言葉は Claude Code と Codex で同じ low・medium・high）。
import { GATE_FILES } from "../ci-plan.mjs";
import { contractName, contractsOf } from "./contracts.mjs";
import { needsRecord } from "./records.mjs";

export const LEVELS = {
  light: { name: "軽い", effort: "low", steps: ["直す", "dev.mjs test", "PR（記録は「開発記録：不要（理由）」でよい）"], review: false },
  standard: { name: "ふつう", effort: "medium", steps: ["直す", "dev.mjs test", "dev.mjs record", "dev.mjs done", "PR"], review: false },
  deep: { name: "重い", effort: "high", steps: ["設計を先に書く", "落ちるテスト → 直す", "dev.mjs test", "独立レビュー（dev.mjs review）", "dev.mjs record", "dev.mjs done", "PR"], review: true },
};
/** 壊すと取り返しにくいところ。小さな変更でも「重い」にする */
const CRITICAL = [
  [/^app\/src-tauri\/experience\/src\/(schema[^/]*\.sql|db\.rs)$|^server\/migrations\//, "保存するデータの形"],
  [/^app\/src-tauri\/(capabilities\/|src\/consent)|^app\/src\/consent/, "権限・同意"],
  [/^(app\/src-tauri\/src\/sync|server\/src)\//, "同期・外への送信"],
];
/** 小さい変更の目安：コード 2 ファイル・足し引き 30 行まで */
const SMALL = { files: 2, lines: 30 };

/**
 * files：変わった（変える予定の）ファイル。null なら分からない。lines：足し引きの行数（分からなければ null）。
 * 迷うときは重い側に倒す。分からないときは「ふつう」より軽くしない。
 */
export function levelOf(files, { lines = null } = {}) {
  const out = (key, ...why) => ({ key, ...LEVELS[key], why });
  if (!files) return out("standard", "変わるファイルがまだ分からない。分かったら見直す");
  const code = files.filter(needsRecord);
  const critical = CRITICAL.filter(([re]) => files.some((f) => re.test(f))).map(([, why]) => why);
  if (critical.length) return out("deep", ...critical);
  const gate = files.filter((f) => GATE_FILES.some((re) => re.test(f)));
  if (gate.some((f) => !f.endsWith(".md"))) return out("deep", `検査か AI の権限を決めるファイル：${gate.slice(0, 3).join("、")}`);
  if (!code.length) return out("light", "文書だけ");
  const small = code.length <= SMALL.files && lines !== null && lines <= SMALL.lines;
  const contracts = contractsOf(files).map(contractName);
  if (contracts.length && !small) return out("deep", `共通の境目：${contracts.join("、")}`);
  if (gate.length) return out("standard", "AI が従う決まりの文書");
  if (contracts.length) return out("standard", `共通の境目の小さな変更：${contracts.join("、")}`);
  return small ? out("light", `コード ${code.length} ファイル・${lines} 行`) : out("standard", `コード ${code.length} ファイル${lines === null ? "" : `・${lines} 行`}`);
}

/** git diff --numstat の出力から、足し引きの行数。記録（docs/records/）は数えない */
export const countLines = (numstat) => numstat.split("\n").filter((l) => l && !/\tdocs\/records\//.test(l)).reduce((n, l) => { const [a, b] = l.split("\t"); return n + (Number(a) || 0) + (Number(b) || 0); }, 0);
