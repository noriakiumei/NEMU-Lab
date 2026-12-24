// 確認用の NEMU. を起動して、WebView2 の画面を CDP で操作するための共通の部品（run.mjs・idle.mjs が使う）。
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Page {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.waiting = new Map();
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data);
      const w = this.waiting.get(m.id);
      if (w) {
        this.waiting.delete(m.id);
        w(m);
      }
    });
  }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((ok, ng) => {
      ws.addEventListener("open", ok);
      ws.addEventListener("error", ng);
    });
    return new Page(ws);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((ok) => {
      this.waiting.set(id, ok);
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
    return r.result?.result?.value;
  }
  /** Tauri のコマンドを呼ぶ（設定の画面と同じ入り口） */
  invoke(cmd, args = {}) {
    return this.eval(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
  }
}

/**
 * 確認用の NEMU. を、別の置き場所（NEMU_DEV_ROOT）とリモートデバッグつきで起動する。
 * Codex・Antigravity（fakeClaude なら Claude Code も）は、何もしない身代わりを PATH の先頭に置いて、呼ばれないようにする。
 * 返すもの：{ child, stop, pages }。stop は、起動したアプリ（とその子）だけを止める。
 */
export async function launch(exe, devRoot, port, { fakeClaude = false } = {}) {
  const fakes = resolve(devRoot, "..", "fake-cli");
  mkdirSync(fakes, { recursive: true });
  for (const name of ["codex", "agy", ...(fakeClaude ? ["claude"] : [])]) writeFileSync(join(fakes, `${name}.cmd`), "@echo off\r\nexit /b 1\r\n");
  mkdirSync(devRoot, { recursive: true });
  const env = {
    ...process.env,
    PATH: `${fakes};${process.env.PATH}`,
    NEMU_DEV_ROOT: resolve(devRoot),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
  };
  // 外側の Claude Code の環境変数は渡さない（アプリも外すが、念のため）
  for (const key of Object.keys(env)) if (key.startsWith("CLAUDE") || key.startsWith("CCR_")) delete env[key];
  const child = spawn(exe, [], { env, stdio: "ignore" });
  const stop = () => {
    try {
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {}
  };
  process.on("exit", stop);
  const pages = async () => {
    try {
      return (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === "page");
    } catch {
      return [];
    }
  };
  let list = [];
  for (let i = 0; i < 120; i++) {
    list = await pages();
    if (list.some((t) => /settings\.html/.test(t.url)) && list.some((t) => !/settings\.html|preview\.html/.test(t.url))) break;
    await sleep(1000);
  }
  if (!list.some((t) => /settings\.html/.test(t.url))) {
    stop();
    throw new Error("設定の画面が見つからない: " + JSON.stringify(list.map((t) => t.url)));
  }
  return { child, stop, pages };
}

/** root とその子孫のプロセス：{ pid, kind, cpu（秒の累計）, privateMb } */
export function processes(root) {
  const text = execFileSync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine,KernelModeTime,UserModeTime,PrivatePageCount | ForEach-Object { '{0}|{1}|{2}|{3}|{4}|{5}' -f $_.ProcessId,$_.ParentProcessId,$_.Name,(([double]$_.KernelModeTime+[double]$_.UserModeTime)/1e7),[int]($_.PrivatePageCount/1MB),$_.CommandLine }"],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const all = text
    .split(/\r?\n/)
    .map((l) => l.split("|"))
    .filter((c) => c.length >= 6)
    .map(([pid, parent, name, cpu, priv, ...cmd]) => ({ pid: +pid, parent: +parent, name, cpu: +cpu, privateMb: +priv, cmd: cmd.join("|") }));
  const pids = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of all) if (pids.has(p.parent) && !pids.has(p.pid)) (pids.add(p.pid), (grew = true));
  }
  return all
    .filter((p) => pids.has(p.pid))
    .map((p) => {
      const type = /--type=([\w-]+)/.exec(p.cmd)?.[1];
      const sub = /--utility-sub-type=([\w.]+)/.exec(p.cmd)?.[1];
      const kind = p.name.toLowerCase() !== "msedgewebview2.exe" ? p.name : type === "utility" ? `webview:${sub?.split(".").at(-1) ?? "utility"}` : `webview:${type ?? "browser"}`;
      return { pid: p.pid, kind, cpu: p.cpu, privateMb: p.privateMb };
    });
}
