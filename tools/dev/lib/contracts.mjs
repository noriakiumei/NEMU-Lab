// 共通の境目（ほかの作業と一緒に変えると壊れやすい約束）と、作業どうしの重なりを見つける。
// overlap と start が使う。止めはしない（重なったら先に入れるほうを決める。docs/development/WORKFLOW.md の「並行で進める」）。

/** 約束ごとに、それを決めているファイル。違うファイルでも、同じ約束を 2 つの作業が変えていれば調整が要る */
export const CONTRACTS = [
  { key: "sqlite-schema", name: "SQLite のスキーマ", paths: [/^app\/src-tauri\/experience\/src\/schema[^/]*\.sql$/, /^app\/src-tauri\/experience\/src\/db\.rs$/, /^server\/migrations\//] },
  { key: "tauri-ipc", name: "Tauri の IPC", paths: [/^app\/src-tauri\/src\/lib\.rs$/, /^app\/src\/backend(-tauri|-mock)?\.ts$/, /^app\/src-tauri\/capabilities\//] },
  { key: "messages", name: "メッセージの形", paths: [/^app\/src\/messages\.ts$/, /^app\/src-tauri\/src\/messages\.rs$/] },
  { key: "sync", name: "同期のプロトコル", paths: [/^app\/src-tauri\/src\/sync\//, /^server\/src\//, /^app\/src-tauri\/experience\/src\/mock_sync\.rs$/] },
  { key: "ai-session", name: "AI のセッションの約束", paths: [/^app\/src-tauri\/experience\/src\/(session|codex_protocol|provider)\.rs$/, /^app\/src-tauri\/src\/ai\//, /^app\/src-tauri\/src\/chat\//] },
  { key: "voice-io", name: "音声の入出力", paths: [/^app\/src\/(voice|lip-sync)\.ts$/, /^app\/src-tauri\/src\/(voice\.rs|hear)/, /^app\/src-tauri\/voice\//] },
  { key: "dev-data", name: "開発 CLI のデータの形", paths: [/^tools\/dev\/lib\/(model|github|records)\.mjs$/, /^tools\/dev\/areas\.json$/] },
  { key: "claims", name: "着手の予約の形", paths: [/^tools\/dev\/lib\/claims\.mjs$/] },
  { key: "ci", name: "CI の合否の条件", paths: [/^\.github\/workflows\//, /^tools\/dev\/ci-plan\.mjs$/, /^docs\/development\/QUALITY\.md$/] },
];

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
