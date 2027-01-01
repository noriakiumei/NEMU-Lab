// AI を呼んでいるあいだの、NEMU. のメモリと CPU を測る（Windows 用。NEMU-Lab #14）。
// 使い方： node tools/call-bench/run.mjs "<確認用の nemu.exe>" <確認用の置き場所> [結果の json]
// - 実際の AI（Claude Code の CLI）を 1 回呼ぶ。本人が明示したときだけ動かす。
// - 確認用の nemu.exe は、別の identifier で作ったデバッグビルド（docs/setup.md「隔離して試す」）。ふだんの NEMU. は止めない・触らない。
// - Codex と Antigravity は、何もしない身代わりを PATH の先頭に置いて、呼ばれないようにする。
import { spawn } from "node:child_process";
import { writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { Page, launch, sleep } from "./lib.mjs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [exe, devRoot, outFile = "call-bench-result.json"] = process.argv.slice(2);
if (!exe || !devRoot) throw new Error('使い方： node run.mjs "<確認用の nemu.exe>" <確認用の置き場所> [結果の json]');
const PORT = Number(process.env.BENCH_PORT ?? 9344);
const IDLE_SEC = Number(process.env.BENCH_IDLE_SEC ?? 30);
const TEXT = process.env.BENCH_TEXT ?? "こんにちは。今日はいい天気だね。";
const here = dirname(fileURLToPath(import.meta.url));

const { child, stop, pages } = await launch(exe, devRoot, PORT);

try {
  const target = (await pages()).find((t) => /settings\.html/.test(t.url));
  const page = await Page.open(target.webSocketDebuggerUrl);
  const invoke = (cmd, args) => page.invoke(cmd, args);
  await sleep(15000); // 読み込みを待つ

  // 読む道具を、全部のあいだ動かす
  const csv = resolve(outFile.replace(/\.json$/, "") + ".csv");
  rmSync(csv, { force: true });
  const total = IDLE_SEC * 2 + 200;
  const sampler = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(here, "sample.ps1"), "-RootPid", String(child.pid), "-Seconds", String(total), "-Out", csv], { stdio: "ignore" });
  // 読む道具は、動きはじめたときに csv の見出しを書く。そこを 0 秒にして、時刻をそろえる
  for (let i = 0; i < 300 && !existsSync(csv); i++) await sleep(200);
  const t0 = Date.now();
  const at = () => (Date.now() - t0) / 1000;
  const phases = [];

  phases.push({ name: "同意の前（何もしない）", from: at() });
  await sleep(IDLE_SEC * 1000);
  phases.at(-1).to = at();

  await invoke("consent_set", { ai: true, copilot: null });
  phases.push({ name: "同意のあと（何もしない）", from: at() });
  await sleep(IDLE_SEC * 1000);
  phases.at(-1).to = at();

  phases.push({ name: "AI を呼んでいる", from: at() });
  await invoke("chat_send", { room: null, brain: "claude", model: null, effort: null, text: TEXT, photo: null });
  let seen = false;
  for (let i = 0; i < 240; i++) {
    await sleep(500);
    const busy = (await invoke("chat_status")).busy;
    seen ||= busy;
    if (!busy && (seen || i > 20)) break;
  }
  phases.at(-1).to = at();
  phases.at(-1).started = seen;

  phases.push({ name: "返事のあと（何もしない）", from: at() });
  await sleep(IDLE_SEC * 1000);
  phases.at(-1).to = at();

  sampler.kill(); // 読む道具は 1 回ごとに csv へ書き足すので、止めてよい
  await new Promise((r) => sampler.on("exit", r));
  if (!existsSync(csv)) throw new Error("読む道具の結果がない");
  writeFileSync(outFile, JSON.stringify({ exe, when: new Date().toISOString(), text: TEXT, phases, rows: summarize(readFileSync(csv, "utf8"), phases) }, null, 2));
} finally {
  stop();
}

function summarize(text, phases) {
  const rows = text
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.split(","))
    .filter((c) => c.length === 6)
    .map(([t, name, count, priv, work, cpu]) => ({ t: +t, name, count: +count, priv: +priv, work: +work, cpu: +cpu }));
  const median = (v) => (v.length ? [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] : 0);
  const out = [];
  for (const p of phases) {
    const inside = rows.filter((r) => r.t >= p.from + 2 && r.t <= p.to);
    for (const name of [...new Set(inside.map((r) => r.name))].sort()) {
      const mine = inside.filter((r) => r.name === name);
      out.push({ phase: p.name, name, count: median(mine.map((r) => r.count)), privateMb: median(mine.map((r) => r.priv)), peakPrivateMb: Math.max(...mine.map((r) => r.priv)), cpu: +(mine.reduce((a, r) => a + r.cpu, 0) / mine.length).toFixed(1) });
    }
  }
  return out;
}
