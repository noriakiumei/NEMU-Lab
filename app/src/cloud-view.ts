// 設定の画面の「クラウド」のタブ（#582）：同期サーバーの URL と招待コードで、この PC をクラウドにつなぐ。
// つないだあとは、同期の様子・今すぐ同期・箱庭を進める PC・ほかの端末をつなぐコード・切る、を出す。
// 同期はバックエンドの src-tauri/src/sync/（サーバーは server/）。同期のたびに "sync" のイベントで様子が届く。
// ブラウザで開いたとき（npm run dev）は、ダミーの様子を localStorage に置く（つなぐと、つないだことになる）。

import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { onDelete } from "./ask-twice";
import { copyButton } from "./chat-copy";
import { improved, watchImprovements } from "./improvements";

/** sync/mod.rs の Status と同じ */
type Device = { id: string; name: string; last_seen?: string | null };
type Status = {
  connected: boolean;
  url: string;
  userName: string;
  deviceName: string;
  isMain: boolean;
  mainName: string | null;
  devices: Device[];
  syncing: boolean;
  lastOk: string | null;
  lastError: string | null;
};

const desktop = isTauri();
const MOCK_KEY = "nemu.cloud.mock";
const DEVICE_KEY = "nemu.cloud.device";

const disconnected: Status = {
  connected: false,
  url: "",
  userName: "",
  deviceName: "",
  isMain: false,
  mainName: null,
  devices: [],
  syncing: false,
  lastOk: null,
  lastError: null,
};

function mockStatus(): Status {
  try {
    return { ...disconnected, ...JSON.parse(localStorage.getItem(MOCK_KEY) ?? "null") };
  } catch {
    return disconnected;
  }
}

function saveMock(status: Status) {
  localStorage.setItem(MOCK_KEY, JSON.stringify(status));
  return status;
}

function now() {
  const d = new Date();
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** バックエンドを呼ぶ（ブラウザではダミー） */
const api = {
  status: (): Promise<Status> => (desktop ? invoke<Status>("sync_status") : Promise.resolve(mockStatus())),
  connect: async (url: string, code: string, device: string): Promise<Status> => {
    if (desktop) return invoke<Status>("sync_connect", { url, code, device });
    if (code.includes("エラー")) throw "コードが違うか、使用済みか、期限が切れている（403）";
    const name = device || "PC";
    return saveMock({
      ...disconnected,
      connected: true,
      url: url.replace(/\/+$/, ""),
      userName: "こうのすけ",
      deviceName: name,
      isMain: false,
      mainName: "デスクトップ",
      devices: [{ id: "a", name: "デスクトップ" }, { id: "b", name }],
      lastOk: now(),
    });
  },
  now: (): Promise<Status> => (desktop ? invoke<Status>("sync_now") : Promise.resolve(saveMock({ ...mockStatus(), lastOk: now(), lastError: null }))),
  pair: (): Promise<string> => (desktop ? invoke<string>("sync_pair") : Promise.resolve("K7QM-3XPA-WN9R")),
  setMain: (): Promise<Status> => {
    if (desktop) return invoke<Status>("sync_set_main");
    const s = mockStatus();
    return Promise.resolve(saveMock({ ...s, isMain: true, mainName: s.deviceName }));
  },
  disconnect: (): Promise<Status> => {
    if (desktop) return invoke<Status>("sync_disconnect");
    localStorage.removeItem(MOCK_KEY);
    return Promise.resolve(disconnected);
  },
};

export async function setupCloudView(status: HTMLElement) {
  const $ = <T extends HTMLElement>(id: string) => document.querySelector<T>(`#${id}`)!;
  const form = $<HTMLFormElement>("cloud-connect");
  const url = $<HTMLInputElement>("cloud-url");
  const code = $<HTMLInputElement>("cloud-code");
  const device = $<HTMLInputElement>("cloud-device");
  const connectButton = $<HTMLButtonElement>("cloud-connect-button");
  const connected = $("cloud-connected");
  const note = $("cloud-note");
  const noteText = note.textContent ?? "";
  const syncNote = $("cloud-sync-note");
  const syncNow = $<HTMLButtonElement>("cloud-sync-now");
  const mainNote = $("cloud-main-note");
  const setMain = $<HTMLButtonElement>("cloud-set-main");
  const pair = $<HTMLButtonElement>("cloud-pair");
  const pairCode = $("cloud-pair-code");
  const disconnect = $<HTMLButtonElement>("cloud-disconnect");
  device.value = localStorage.getItem(DEVICE_KEY) ?? "";
  const copyPair = copyButton("つなぐコードをコピー", () => pairCode.textContent ?? "", "button is-text is-small");
  pairCode.after(copyPair);
  const showCopy = () => (copyPair.hidden = pairCode.hidden || !improved("pair-copy"));
  watchImprovements(showCopy);

  function render(s: Status) {
    form.hidden = s.connected;
    connected.hidden = !s.connected;
    if (!s.connected) {
      note.textContent = noteText;
      pairCode.hidden = true;
      showCopy();
      return;
    }
    note.textContent = `${s.url} に「${s.deviceName}」としてつないでいます（${s.userName} さん）。つないでいる端末：${s.devices.map((d) => d.name).join("、") || s.deviceName}`;
    syncNote.classList.toggle("is-error", !!s.lastError && !s.syncing);
    syncNote.textContent = s.syncing
      ? "同期しています…"
      : s.lastError
        ? `同期できませんでした：${s.lastError}。1 分ごとにやり直します。`
        : s.lastOk
          ? `1 分ごとにそろえます。最後にそろえたのは ${s.lastOk} です。`
          : "1 分ごとにそろえます。";
    syncNow.disabled = s.syncing;
    mainNote.textContent = s.isMain
      ? "この PC で箱庭を進めています。ほかの PC は、この PC の箱庭を見せます。"
      : s.mainName
        ? `「${s.mainName}」で進めています。この PC は、その箱庭を見せます。`
        : "まだ決まっていません。次にそろえたとき、この PC で進めます。";
    setMain.hidden = s.isMain;
  }

  async function run(button: HTMLButtonElement, work: () => Promise<Status | void>, done?: string) {
    button.disabled = true;
    try {
      const next = await work();
      if (next) render(next);
      if (done) status.textContent = done;
    } catch (error) {
      status.textContent = String(error);
    } finally {
      button.disabled = false;
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    localStorage.setItem(DEVICE_KEY, device.value.trim());
    void run(
      connectButton,
      async () => {
        const next = await api.connect(url.value, code.value, device.value);
        code.value = "";
        return next;
      },
      "クラウドにつなぎました。記憶をそろえています",
    );
  });
  syncNow.addEventListener("click", () => void run(syncNow, api.now, "そろえました"));
  setMain.addEventListener("click", () => void run(setMain, api.setMain, "この PC で箱庭を進めます"));
  pair.addEventListener("click", () =>
    void run(pair, async () => {
      pairCode.textContent = await api.pair();
      pairCode.hidden = false;
      showCopy();
    }, "つなぐコードを作りました"),
  );
  onDelete(disconnect, () => void run(disconnect, api.disconnect, "クラウドから切りました。この PC の中だけで動きます"));

  if (desktop) {
    await listen<Status>("sync", (event) => render(event.payload));
  }
  render(await api.status().catch(() => disconnected));
}
