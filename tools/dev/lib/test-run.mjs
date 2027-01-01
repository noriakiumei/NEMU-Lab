// 選んだ検査を動かして、結果を決める（dev.mjs test）。「通った」と言えるのは、最後まで動いて終了コード 0 だったものだけ。
// 出力はファイルに残し、画面には落ちたものの終わりだけを出す（AI の文脈に、通った検査の長いログを入れない）。
import { spawnSync } from "node:child_process";

/** spawnSync の結果 → passed・failed。起動できない・シグナルで止まった・時間切れも failed */
export const outcome = (r) => (!r.error && r.signal == null && r.status === 0 ? "passed" : "failed");
export const whyFailed = (r) => r.error ? `起動できなかった（${r.error.code ?? r.error.message}）` : r.signal ? `${r.signal} で止まった` : `終了コード ${r.status}`;

/** 検査 1 つぶんの結果。1 つも動いていなければ skipped */
export const resultOf = (list) => list.some((c) => c.status === "failed") ? "failed" : !list.length || list.every((c) => c.status === "skipped") ? "skipped" : list.some((c) => c.status === "skipped") ? "partial" : "passed";

/** --only・--all の読み方。知らない名前・0 件・両方の指定は、理由を返して止める */
export function choose({ all, only, want, jobs }) {
  const keys = Object.keys(jobs);
  if (only === undefined) return { names: all ? keys : keys.filter((k) => want[k]) };
  if (all) return { error: "--all と --only は一緒に使わない（一部だけを「test --all」として残さない）" };
  const list = String(only).split(",").map((s) => s.trim()).filter(Boolean), bad = list.filter((k) => !keys.includes(k));
  if (bad.length || !list.length) return { error: `--only の名前がない：${bad.join("、") || "空"}（あるもの：${keys.join("・")}）` };
  return { names: keys.filter((k) => list.includes(k)) };
}

/** 試験の前と後で中身（tree）か HEAD が変わったら、どの中身の結果か分からない */
export const settle = (result, before, after) => (result === "failed" || result === "skipped" ? result : before.tree && before.tree === after.tree && before.head === after.head ? result : "unknown");

export function execute(line, { cwd, verbose, spawn = spawnSync }) {
  const r = spawn(line, { cwd, shell: true, encoding: "utf8", maxBuffer: 1 << 28, ...(verbose ? { stdio: "inherit" } : {}) });
  return { status: outcome(r), why: outcome(r) === "failed" ? whyFailed(r) : "", output: verbose ? "" : `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** 落ちたログから見せるところ：落ちた印のある行のまわりと、終わりの数行 */
export function digest(output, { tail = 25, max = 60 } = {}) {
  const lines = output.replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/).filter((l) => l.trim());
  const keep = new Set();
  lines.forEach((l, i) => { if (/^\s*(✖|not ok|✗|×|FAIL|error(\[|:)|Error:|AssertionError|panicked)|::error/.test(l)) for (let k = i; k < i + 4; k++) keep.add(k); });
  const marked = [...keep].filter((i) => i < lines.length - tail).sort((a, b) => a - b).slice(0, max - tail);
  return [...marked.map((i) => lines[i]), ...(marked.length ? ["…"] : []), ...lines.slice(-tail)].map((l) => l.slice(0, 300)).join("\n");
}
