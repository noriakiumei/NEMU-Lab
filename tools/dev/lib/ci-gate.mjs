// マージの前に、PR の先頭の SHA で要る CI がすべて通ったかを見る（INF-006、#38）。決まりは QUALITY.md の「マージの条件」。
// - 合否の根拠は、PR の先頭の SHA の結果だけ。古い SHA の合格は数えない
// - 何が要るかは、PR の CI ではなく、この道具（手元の ci-plan.mjs）が変わったファイルから選ぶ。PR がワークフローから検査を消しても、要るものは減らない
// - 結果を読めない・まだ動いている・取り消された・飛ばされたものは、合格にしない
import { GATE_FILES, classify } from "../ci-plan.mjs";

// ci-plan.mjs の検査と、GitHub Actions のジョブの名前（check run の name）。core は Windows のジョブの中で動く
export const CHECK_NAMES = { plan: "動かすものを選ぶ", light: "check", frontend: "フロントエンド", server: "同期サーバー", windows: "Windows のインストーラー", core: "Windows のインストーラー" };

const FAILED = new Set(["failure", "timed_out", "action_required", "startup_failure", "stale"]);

/** 1 つの check run の状態を、合否の言葉にする */
export function stateOf(run) {
  if (!run) return "missing";
  if (run.status !== "completed") return "pending";
  if (run.conclusion === "success") return "passed";
  if (run.conclusion === "skipped" || run.conclusion === "neutral") return "skipped";
  if (run.conclusion === "cancelled") return "cancelled";
  return FAILED.has(run.conclusion) ? "failed" : "unknown";
}

const SAY = { passed: "通った", pending: "まだ動いている・待ち", skipped: "飛ばされた", cancelled: "取り消された", failed: "落ちた", missing: "結果がない", unknown: "状態が分からない" };

/**
 * pr: { number, headSha, isDraft, files: [変わったファイル（rename は前と後）] | null, count: 読めた件数, changedFiles: GitHub の言う件数 }
 * runs: GitHub の check run（name・status・conclusion・head_sha・app・id・html_url）。読めなければ null
 * localHead: 手元で確かめた SHA（あれば。PR の先頭と違えば止める）
 */
export function verdict({ pr, runs, localHead = null }) {
  const problems = [], notes = [], rows = [];
  if (!pr?.headSha) return { ok: false, sha: null, rows, problems: ["PR の先頭の SHA を読めなかった（読めないものは合格にしない）"], notes, gate: [] };
  // 一覧が読めない・空・GitHub の言う件数と合わないなら、何が変わったか分からない。全部を要るものとし、合格にしない
  const short = pr.files?.length && pr.changedFiles != null && (pr.count ?? pr.files.length) !== pr.changedFiles;
  if (!pr.files?.length) problems.push("変わったファイルの一覧を読めなかった（検査や権限を変える PR かが分からない）");
  else if (short) problems.push(`変わったファイルの一覧が足りない（読めたのは ${pr.count ?? pr.files.length} 件、GitHub では ${pr.changedFiles} 件）`);
  const c = classify(pr.files?.length && !short ? pr.files : null), need = { plan: true, ...c.want };
  if (c.reason) notes.push(`要る検査を全部にした：${c.reason}`);
  if (localHead && localHead !== pr.headSha) problems.push(`手元で確かめた SHA（${localHead.slice(0, 12)}）が、PR の先頭（${pr.headSha.slice(0, 12)}）と違う`);
  if (pr.isDraft) problems.push("下書き（Draft）の PR。Windows のビルドが動かないので、Ready for review にしてから確かめる");
  if (runs === null) problems.push("CI の結果を読めなかった（読めないものは合格にしない）");
  // GitHub Actions のもので、PR の先頭の SHA のものだけ。同じ名前が何回もあれば、いちばん新しいもの（あとで動いたもの）
  const latest = new Map();
  for (const r of runs ?? []) {
    if (r.head_sha !== pr.headSha || (r.app?.slug && r.app.slug !== "github-actions")) continue;
    const prev = latest.get(r.name);
    if (!prev || Number(r.id) > Number(prev.id)) latest.set(r.name, r);
  }
  for (const name of [...new Set(Object.values(CHECK_NAMES))]) {
    const keys = Object.keys(CHECK_NAMES).filter((k) => CHECK_NAMES[k] === name), required = keys.some((k) => need[k]);
    const run = latest.get(name), state = runs === null ? "unknown" : stateOf(run);
    rows.push({ name, required, state, say: SAY[state], url: run?.html_url ?? null });
    if (required && state !== "passed") problems.push(`${name}：${SAY[state]}${run?.html_url ? `（${run.html_url}）` : ""}`);
  }
  const gate = (pr.files ?? []).filter((f) => GATE_FILES.some((r) => r.test(f)));
  if (gate.length) problems.push(`検査そのものを変える PR（検査か、AI の権限を決めるファイル：${gate.slice(0, 5).join("、")}）。CI が通っても、本人がこの PR のマージを明示するまで AI はマージしない`);
  return { ok: problems.length === 0, sha: pr.headSha, need, rows, problems, notes, gate };
}
