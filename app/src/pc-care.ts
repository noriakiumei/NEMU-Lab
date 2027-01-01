// 設定の「PC の手入れ」：使っていないバックグラウンドプロセス・ストレージの使用配分・ビルドの片づけ。
// 調べる・閉じる・消すのは、バックエンド（src-tauri/src/care/）がする。スイッチも care-settings.json に残す。
// ブラウザで開いたとき（npm run dev）は、見本を出すだけ（何も閉じない・消さない）。
import { invoke, isTauri } from "@tauri-apps/api/core";
import { formatSize, lastCleanText, usageRows, type Drive, type Row, type Usage } from "./pc-care-view";

type Part = "processes" | "storage" | "builds";
type Settings = Record<Part, boolean> & { keepDays: number; lastClean: { at: number; count: number; bytes: number } | null };
type Idle = { key: string; name: string; path: string; memory: number; count: number; leftover: boolean };
type Closed = { key: string; name: string; error: string | null };
type Build = { path: string; size: number; days: number; busy: boolean };

const GB = 1024 ** 3;
const mockSettings: Settings = { processes: false, storage: false, builds: false, keepDays: 3, lastClean: null };
const mockDrive: Drive = { path: "C:\\", total: 235 * GB, free: 8 * GB };
/** ブラウザで開いたときの見本 */
const MOCK: Record<string, (args: Record<string, unknown>) => unknown> = {
  care_settings: () => ({ ...mockSettings }),
  care_switch: ({ part, on }) => Object.assign(mockSettings, { [part as Part]: on }),
  care_keep_days: ({ days }) => Object.assign(mockSettings, { keepDays: days }),
  care_processes: () => [
    { key: "1-1", name: "chat-helper.exe", path: "C:\\Program Files\\Chat\\chat-helper.exe", memory: 0.4 * GB, count: 4, leftover: false },
    { key: "2-2", name: "node.exe", path: "C:\\Program Files\\nodejs\\node.exe", memory: 0.1 * GB, count: 1, leftover: true },
  ],
  care_close: ({ keys }) => (keys as string[]).map((key) => ({ key, name: "見本", error: null })),
  care_drives: () => [mockDrive],
  care_storage: () => ({
    drive: mockDrive,
    folders: [
      { name: "Users", path: "C:\\Users", size: 140 * GB, children: [{ name: "AppData", path: "C:\\Users\\me\\AppData", size: 60 * GB, children: [] }] },
      { name: "Windows", path: "C:\\Windows", size: 32 * GB, children: [] },
    ],
  }),
  care_storage_progress: () => 0,
  care_storage_stop: () => undefined,
  care_builds: () => [
    { path: "C:\\Users\\me\\dev\\old-app\\src-tauri\\target", size: 17 * GB, days: 9, busy: false },
    { path: "C:\\Users\\me\\dev\\nemu\\app\\src-tauri\\target", size: 6.5 * GB, days: 0, busy: true },
  ],
  care_builds_remove: () => [],
};

async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  return isTauri() ? invoke<T>(name, args) : (MOCK[name](args) as T);
}

const $ = <T extends HTMLElement>(id: string) => document.querySelector<T>(`#care-${id}`)!;

/** 選べる行。まとめて選ばず、1 つずつ選んでもらう */
function choice(value: string, title: string, note: string, disabled = false): HTMLLIElement {
  const item = document.createElement("li");
  const label = document.createElement("label");
  label.className = "check";
  const box = document.createElement("input");
  box.type = "checkbox";
  box.value = value;
  box.disabled = disabled;
  const text = document.createElement("span");
  text.className = "row-text";
  const name = document.createElement("span");
  name.className = "row-title";
  name.textContent = title;
  const small = document.createElement("span");
  small.className = "row-note";
  small.textContent = note;
  text.append(name, small);
  label.append(box, text);
  item.append(label);
  return item;
}

/** 「調べる」→ 選ぶ →「閉じる・消す」の欄 1 つ */
function setupPicker(part: Part, act: string, texts: { finding: string; acting: string }, find: () => Promise<HTMLLIElement[]>, found: (count: number) => string, run: (values: string[]) => Promise<string>) {
  const list = $<HTMLUListElement>(`${part}-list`);
  const note = $(`${part}-note`);
  const findButton = $<HTMLButtonElement>(`${part}-find`);
  const actButton = $<HTMLButtonElement>(`${part}-${act}`);
  const picked = () => [...list.querySelectorAll<HTMLInputElement>("input:checked")].map((box) => box.value);
  const sync = () => (actButton.disabled = findButton.disabled || picked().length === 0);
  const busy = async (text: string, job: () => Promise<string>) => {
    findButton.disabled = true;
    sync();
    note.textContent = text;
    try {
      note.textContent = await job();
    } catch (error) {
      note.textContent = String(error);
    } finally {
      findButton.disabled = false;
      sync();
    }
  };
  const refresh = async () => {
    const items = await find();
    list.replaceChildren(...items);
    return found(items.length);
  };
  list.addEventListener("change", sync);
  findButton.addEventListener("click", () => void busy(texts.finding, refresh));
  actButton.addEventListener("click", () => {
    const values = picked();
    void busy(texts.acting, async () => {
      const result = await run(values);
      await refresh();
      return result;
    });
  });
}

function usageRow(row: Row): HTMLElement {
  const line = document.createElement("div");
  line.className = "care-usage";
  const name = document.createElement("span");
  name.className = "care-usage-name";
  name.textContent = row.name;
  if (row.path) name.title = row.path;
  const size = document.createElement("span");
  size.className = "care-usage-size";
  size.textContent = `${formatSize(row.size)}（${Math.round(row.share * 100)}%）`;
  const bar = document.createElement("span");
  bar.className = "care-usage-bar";
  bar.style.setProperty("--share", `${row.share * 100}%`);
  line.append(name, size, bar);
  if (row.children.length === 0) return line;
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.append(line);
  details.append(summary);
  // 中は、開いたときに作る
  details.addEventListener("toggle", () => details.append(...row.children.map(usageRow)), { once: true });
  return details;
}

function setupStorage() {
  const drives = $<HTMLSelectElement>("drive");
  const scan = $<HTMLButtonElement>("storage-scan");
  const stop = $<HTMLButtonElement>("storage-stop");
  const note = $("storage-note");
  void call<Drive[]>("care_drives").then((found) => {
    drives.replaceChildren(...found.map((d) => new Option(`${d.path}（空き ${formatSize(d.free)} / ${formatSize(d.total)}）`, d.path)));
  });
  scan.addEventListener("click", async () => {
    scan.disabled = true;
    stop.hidden = false;
    note.textContent = "数えています…";
    const timer = window.setInterval(async () => {
      const files = await call<number>("care_storage_progress");
      if (scan.disabled) note.textContent = `数えています…（${files.toLocaleString("ja-JP")} ファイル）`;
    }, 1000);
    try {
      const usage = await call<Usage | null>("care_storage", { drive: drives.value });
      if (usage) $("storage-table").replaceChildren(...usageRows(usage).map(usageRow));
      note.textContent = usage ? "名前を押すと、中のフォルダが見られます。数字は目安です。" : "数えるのをやめました。";
    } catch (error) {
      note.textContent = String(error);
    } finally {
      window.clearInterval(timer);
      scan.disabled = false;
      stop.hidden = true;
    }
  });
  stop.addEventListener("click", () => void call("care_storage_stop"));
}

export async function setupPcCare() {
  const parts: Part[] = ["processes", "storage", "builds"];
  const keepDays = $<HTMLSelectElement>("keep-days");
  const show = (settings: Settings) => {
    for (const part of parts) {
      $<HTMLInputElement>(`${part}-on`).checked = settings[part];
      $(`${part}-body`).hidden = !settings[part];
    }
    keepDays.value = String(settings.keepDays);
    $("builds-last").textContent = lastCleanText(settings.lastClean);
  };
  const reload = async () => show(await call<Settings>("care_settings"));
  for (const part of parts) {
    $<HTMLInputElement>(`${part}-on`).addEventListener("change", async (event) => {
      try {
        show(await call<Settings>("care_switch", { part, on: (event.target as HTMLInputElement).checked }));
      } catch (error) {
        console.error(error);
        await reload();
      }
    });
  }
  keepDays.addEventListener("change", async () => {
    try {
      show(await call<Settings>("care_keep_days", { days: Number(keepDays.value) }));
    } catch (error) {
      console.error(error);
      await reload();
    }
  });

  setupPicker(
    "processes",
    "close",
    { finding: "調べています…", acting: "閉じています…" },
    async () =>
      (await call<Idle[]>("care_processes")).map((i) =>
        choice(i.key, i.name, `メモリ ${formatSize(i.memory)}・${i.count} 個${i.leftover ? "・起動したアプリはもう終わっています" : ""}・${i.path}`),
      ),
    (count) =>
      count > 0
        ? "ウィンドウがなく、音も CPU も使っていないアプリです。通知や同期のために裏で待っているものもあるので、いらないものだけを選んでください。"
        : "使っていないものは見つかりませんでした。",
    async (keys) => {
      const results = await call<Closed[]>("care_close", { keys });
      const failed = results.filter((r) => r.error);
      const done = `${results.length - failed.length} 個のアプリを閉じました。`;
      return failed.length > 0 ? `${done} 閉じられなかったもの：${failed.map((r) => `${r.name || "選んだアプリ"}（${r.error}）`).join("、")}` : done;
    },
  );
  setupPicker(
    "builds",
    "remove",
    { finding: "探しています…（フォルダが多いと 1 分ほどかかります）", acting: "消しています…" },
    async () =>
      (await call<Build[]>("care_builds")).map((b) =>
        choice(b.path, b.path, `${formatSize(b.size)}・${b.days > 0 ? `${b.days} 日前に使用` : "今日使用"}${b.busy ? "・使っている最中なので消せません" : ""}`, b.busy),
      ),
    (count) => (count > 0 ? "選んだものは、すぐに消えます。元に戻すには、もう一度ビルドします。" : "ビルドは見つかりませんでした。"),
    async (paths) => {
      const failed = await call<string[]>("care_builds_remove", { paths });
      const done = `${paths.length - failed.length} 個のビルドを消しました。`;
      return failed.length > 0 ? `${done} 消せなかったもの：${failed.join("、")}` : done;
    },
  );
  setupStorage();
  await reload();
}
