// NEMU. 図鑑（tools/nemu-zukan/index.html）が読む data.json を作る。GitHub Pages に置くときに動かしていた（NEMU-Lab では公開しないので、置くワークフローは消した）。
// 使い方：node tools/nemu-zukan/build.mjs <出力先の data.json>
// 動きの一覧（app/src/motions.json）と、使う人向けの機能（app/src/ui.json の kind が user のもの）に、
// それぞれが main に入った日と PR の番号を足す。AGENTS.md の決まりで、動きは motions.json に、UI は ui.json に必ず足されるので、
// main に入ればこのページにも出る。
// main の履歴が要る（checkout の fetch-depth: 0）。履歴が足りないと日付は空になり、ページは「追加日なし」で出す。
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const out = process.argv[2];
if (!out) throw new Error("出力先の data.json を渡す");

const MOTIONS = "app/src/motions.json";
const UI = "app/src/ui.json";
const motions = JSON.parse(readFileSync(MOTIONS, "utf8"));
const ui = JSON.parse(readFileSync(UI, "utf8"));
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

/** その文字列が file に初めて入った main のコミット（マージなら PR の番号も） */
function firstAdded(needle, file = MOTIONS) {
  const log = git(
    "log", "--first-parent", "--diff-merges=first-parent", "--reverse", "--no-patch",
    `-S${needle}`, "--format=%cI\t%s", "--", file,
  );
  const line = log.split("\n").find(Boolean);
  if (!line) return { added: null, pr: null };
  const [added, subject] = line.split("\t");
  const pr = subject.match(/#(\d+)/)?.[1];
  return { added, pr: pr ? Number(pr) : null };
}

const data = {
  builtAt: new Date().toISOString(),
  commit: git("rev-parse", "--short", "HEAD"),
  // motions.json ができた日。これより前からある動きは、この日に入ったことになる（「新しい動き」には数えない）
  registryAdded: git("log", "--first-parent", "--reverse", "--format=%cI", "--", MOTIONS).split("\n")[0] || null,
  motions: motions.map((m) => ({ ...m, ...firstAdded(`"id": "${m.id}"`) })),
  uiAdded: git("log", "--first-parent", "--reverse", "--format=%cI", "--", UI).split("\n")[0] || null,
  // 使う人向けの画面・設定・タスクトレイの項目。同じ名前のもの（設定とタスクトレイの両方にある「AI に任せる」など）は1つにする
  features: [...new Map(
    ["pages", "settings", "tray"].flatMap((where) =>
      (ui[where] ?? []).filter((f) => f.kind === "user").map((f) => [f.label, { id: f.id, where, label: f.label, ...firstAdded(`"label": "${f.label}"`, UI) }]),
    ),
  ).values()],
};
writeFileSync(out, JSON.stringify(data, null, 1));
console.log(`${data.motions.length} 件の動きと ${data.features.length} 件の機能を ${out} に書いた`);
