// 設定の「声」のタブの「この PC の声を入れる」（NEMU-Lab #71）。取るもの・大きさ・ライセンスは、バックエンドの voice-supply.json から来る
import { invoke } from "@tauri-apps/api/core";
import { formatSize } from "./pc-care-view";

export type SetupItem = { id: string; name: string; license: string; sources: string[]; size: number; ready: boolean; got: number };
export type Setup = { place: string; items: SetupItem[]; running: string | null; placing: boolean; error: string | null };

/** 進み具合を見に行く間隔（ミリ秒） */
const POLL = 700;

const left = (setup: Setup) => setup.items.filter((item) => !item.ready);
const sum = (items: SetupItem[], key: "size" | "got") => items.reduce((total, item) => total + item[key], 0);

/** この欄を出すか：足りないものがあるか、入れている途中のとき */
export function needsSetup(setup: Setup | null): setup is Setup {
  return !!setup && (setup.running !== null || left(setup).length > 0);
}

/** 欄の下に出す文：進み具合・失敗・置き場所 */
export function setupNote(setup: Setup): string {
  const missing = left(setup);
  if (setup.running !== null) {
    const now = setup.items.find((item) => item.id === setup.running);
    if (setup.placing) return `${now?.name ?? ""}を展開しています…`;
    if (now && now.got >= now.size) return `${now.name}の中身を確かめています…`;
    return `取っています… ${formatSize(sum(missing, "got"))} / ${formatSize(sum(missing, "size"))}`;
  }
  if (setup.error) return `入れられませんでした。もう一度押すと、続きから入れます。（${setup.error}）`;
  return `置き場所：${setup.place}`;
}

/** いま足りないものの、取り終えた割合（0〜1） */
export function setupShare(setup: Setup): number {
  const size = sum(left(setup), "size");
  return size ? sum(left(setup), "got") / size : 1;
}

/** 1 つ分の行：名前・大きさ・ライセンス・配布元 */
function row(item: SetupItem) {
  const line = document.createElement("div");
  line.className = "row";
  const text = document.createElement("span");
  text.className = "row-text";
  const title = document.createElement("span");
  title.className = "row-title";
  title.textContent = item.name;
  const note = document.createElement("span");
  note.className = "row-note voice-setup-source";
  note.textContent = `${item.ready ? "入っています" : formatSize(item.size)}・ライセンス：${item.license}・配布元：${item.sources.join("、")}`;
  text.append(title, note);
  line.append(text);
  return line;
}

/** 入れ終わったら done を呼ぶ */
export async function setupVoiceInstall(done: () => void) {
  const card = document.querySelector<HTMLElement>("#voice-setup")!;
  const list = document.querySelector<HTMLElement>("#voice-setup-items")!;
  const bar = document.querySelector<HTMLElement>("#voice-setup-bar")!;
  const note = document.querySelector<HTMLElement>("#voice-setup-note")!;
  const start = document.querySelector<HTMLButtonElement>("#voice-setup-start")!;
  const stop = document.querySelector<HTMLButtonElement>("#voice-setup-stop")!;
  let timer = 0;
  let wasRunning = false;
  const show = (setup: Setup | null) => {
    card.hidden = !needsSetup(setup);
    if (!needsSetup(setup)) return;
    const running = setup.running !== null;
    list.replaceChildren(...setup.items.map(row));
    start.textContent = `入れる（${formatSize(sum(left(setup), "size"))} を取る）`;
    start.hidden = running;
    stop.hidden = bar.hidden = !running;
    if (!running) stop.disabled = false;
    bar.style.setProperty("--share", `${setupShare(setup) * 100}%`);
    note.textContent = setupNote(setup);
  };
  const look = async () => {
    window.clearTimeout(timer);
    const setup = await invoke<Setup | null>("voice_setup_state").catch(() => null);
    show(setup);
    const running = !!setup && setup.running !== null;
    if (running) timer = window.setTimeout(() => void look(), POLL);
    if (wasRunning && setup && !needsSetup(setup)) done();
    wasRunning = running;
  };
  start.addEventListener("click", async () => {
    start.hidden = wasRunning = true;
    let trouble = "";
    await invoke("voice_setup_start").catch((error) => (trouble = String(error)));
    await look();
    if (trouble) note.textContent = trouble;
  });
  stop.addEventListener("click", () => {
    stop.disabled = true;
    void invoke("voice_setup_stop");
  });
  await look();
}
