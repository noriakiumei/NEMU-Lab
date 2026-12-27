// 設定の「声」のタブの「声の聞き分け（記録だけ）」（NEMU-Lab #285、決定 082）。登録・点数・記録は、バックエンド（hear/who.rs）
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { formatSize } from "./pc-care-view";

export type WhoLabel = "me" | "tv" | "phone" | "other" | "none";
export type WhoPart = "talk" | "before" | "after";
type Did = "sent" | "dropped" | "stopped" | "went-on";
/** いちばん低い・真ん中・いちばん高い */
type Spread = [number, number, number];
type Group = { label: WhoLabel; part: WhoPart; count: number; voice: Spread | null; mic: Spread | null };
type Row = { at: string; part: WhoPart; label: WhoLabel; voice: number | null; mic: number | null; seconds: number; pc: boolean; reading: boolean; did: Did };
export type WhoState = {
  ready: boolean; size: number; got: number; phase: "idle" | "fetching" | "recording" | "making"; seconds: number | null;
  registered: string | null; error: string | null; label: WhoLabel; label_left: number | null; total: number; kept: boolean; groups: Group[]; recent: Row[]; ms: number | null;
};

const LABEL_IDS = ["none", "me", "tv", "phone", "other"] as const;
export const LABELS: Record<WhoLabel, string> = { me: "本人", tv: "テレビ", phone: "スマホなど、別の機器の動画", other: "ほかの人", none: "印なし" };
const PARTS: Record<WhoPart, string> = { talk: "話の区切り", before: "声を休める前", after: "声を休めたあと" };
const DIDS: Record<Did, string> = { sent: "送った", dropped: "捨てた", stopped: "読み上げを止めた", "went-on": "読み上げを続けた" };

/** 登録で、これだけ話したら終われる・ひとりでに終わる（秒） */
const LEAST = 15;
const MOST = 30;
/** 登録のあいだ、進み具合を見に行く間隔（ミリ秒） */
const POLL = 500;
/** 新しい記録を、はじめに出す数と、「もっと前」で足す数 */
const FIRST = 20;
const MORE = 50;

const score = (value: number | null) => (value === null ? "—" : value.toFixed(2));
const spread = (value: Spread | null) => (value ? `${score(value[1])}（${score(value[0])}〜${score(value[2])}）` : "—");
const time = (at: string) => new Date(at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** 登録の状態の文 */
export function whoNote(state: WhoState): string {
  if (state.phase === "fetching") return `声を見分けるモデルを取っています… ${formatSize(state.got)} / ${formatSize(state.size)}`;
  if (state.phase === "recording") {
    if (state.seconds === null) return "マイクを開いています…";
    return `聞いています… ${Math.floor(state.seconds)} 秒。${state.seconds < LEAST ? `${LEAST} 秒より長く話してください。` : `「終わる」を押すか、${MOST} 秒で終わります。`}`;
  }
  if (state.phase === "making") return "声の特徴を出しています…";
  const error = state.error ? `登録できませんでした。（${state.error}）` : "";
  const now = state.registered ? `登録してあります（${time(state.registered)}）。` : state.ready ? "まだ登録していません。" : "はじめに、声を見分けるモデルを取ります。";
  return [error, now].filter(Boolean).join(" ");
}

/** 選んだ印が、いつまで付くか */
export function labelNote(state: Pick<WhoState, "label" | "label_left">): string {
  if (state.label === "none" || state.label_left === null) return "";
  return `あと ${Math.max(1, Math.ceil(state.label_left / 60))} 分、「${LABELS[state.label]}」の印を付けます。`;
}

/** 印ごとの点数の表の中身 */
export function groupRows(groups: Group[]): string[][] {
  return groups.map((g) => [LABELS[g.label], PARTS[g.part], String(g.count), spread(g.voice), spread(g.mic)]);
}

/** 新しい記録の表の中身 */
export function recentRows(rows: Row[]): string[][] {
  return rows.map((r) => {
    const around = [r.reading ? "読み上げ中" : "", r.pc ? "PC の音あり" : ""].filter(Boolean).join("・");
    return [time(r.at), LABELS[r.label], PARTS[r.part], score(r.voice), score(r.mic), `${r.seconds.toFixed(1)} 秒`, around || "—", DIDS[r.did]];
  });
}

function fill(table: HTMLTableElement, rows: string[][]) {
  table.tBodies[0].replaceChildren(
    ...rows.map((cells) => {
      const row = document.createElement("tr");
      row.append(...cells.map((text) => Object.assign(document.createElement("td"), { textContent: text })));
      return row;
    }),
  );
}

export async function setupHearWho() {
  const find = <T extends HTMLElement>(id: string) => document.querySelector<T>(`#hear-who${id}`)!;
  const card = find("");
  const note = find("-note");
  const bar = find("-bar");
  const script = find("-script");
  const [start, finish, cancel, forget, clear] = ["-start", "-finish", "-cancel", "-forget", "-clear"].map((id) => find<HTMLButtonElement>(id));
  const label = find<HTMLSelectElement>("-label");
  const empty = find("-empty");
  const log = find("-log");
  const speed = find("-speed");
  const options = () => LABEL_IDS.map((id) => new Option(LABELS[id], id));
  label.replaceChildren(...options());
  const more = find<HTMLButtonElement>("-more");
  const left = find("-label-left");
  let timer = 0;
  let limit = FIRST;
  /** もう残した記録の印を付け直す欄 */
  const pick = (row: Row) => {
    const select = document.createElement("select");
    select.className = "select";
    select.setAttribute("aria-label", `${time(row.at)} はだれの声か`);
    select.append(...options());
    select.value = row.label;
    select.addEventListener("keydown", (event) => {
      if (event.key === "Escape") select.blur();
    });
    select.addEventListener("change", () => {
      select.blur();
      void ask("hear_who_relabel", { at: row.at, part: row.part, label: select.value });
    });
    return select;
  };
  const show = (state: WhoState) => {
    const { phase } = state;
    const idle = phase === "idle";
    note.textContent = whoNote(state);
    bar.hidden = phase !== "fetching" && phase !== "recording";
    const share = phase === "fetching" ? state.got / state.size : (state.seconds ?? 0) / MOST;
    bar.style.setProperty("--share", `${Math.min(share, 1) * 100}%`);
    script.hidden = !state.ready || !(phase === "recording" || (idle && !state.registered));
    start.hidden = !idle;
    start.textContent = !state.ready ? `用意する（${formatSize(state.size)} を取る）` : state.registered ? "登録し直す" : "声を登録する";
    finish.hidden = phase !== "recording";
    finish.disabled = (state.seconds ?? 0) < LEAST;
    cancel.hidden = phase !== "fetching" && phase !== "recording";
    forget.hidden = !idle || !state.registered;
    label.value = state.label;
    left.textContent = labelNote(state);
    more.hidden = state.total <= state.recent.length;
    more.textContent = `もっと前の記録を出す（残り ${state.total - state.recent.length} 件）`;
    fill(find<HTMLTableElement>("-groups"), groupRows(state.groups));
    const recent = find<HTMLTableElement>("-recent");
    // 印を選んでいる途中で作り直すと、開いた一覧が閉じる
    if (!recent.contains(document.activeElement)) {
      fill(recent, recentRows(state.recent));
      state.recent.forEach((row, i) => recent.tBodies[0].rows[i].cells[1].replaceChildren(pick(row)));
    }
    log.hidden = state.recent.length === 0;
    empty.hidden = !log.hidden;
    clear.hidden = !state.kept;
    speed.textContent = state.ms === null ? "" : `点数 1 つを出すのにかかった時間：${state.ms} ミリ秒（真ん中の値）`;
  };
  const look = async () => {
    window.clearTimeout(timer);
    const state = await invoke<WhoState | null>("hear_who", { limit }).catch(() => null);
    card.hidden = !state;
    if (!state) return;
    show(state);
    window.clearTimeout(timer);
    if (state.phase !== "idle") timer = window.setTimeout(() => void look(), POLL);
    // 印が「印なし」に戻るところと、残りの分を出し直す
    else if (state.label_left !== null) timer = window.setTimeout(() => void look(), ((state.label_left % 60) + 1) * 1000);
  };
  const ask = async (command: string, args?: Record<string, unknown>) => {
    let trouble = "";
    await invoke(command, args).catch((error) => (trouble = String(error)));
    await look();
    if (trouble) note.textContent = trouble;
  };
  start.addEventListener("click", () => void ask("hear_who_start"));
  finish.addEventListener("click", () => void ask("hear_who_finish", { cancel: false }));
  cancel.addEventListener("click", () => void ask("hear_who_finish", { cancel: true }));
  forget.addEventListener("click", () => void ask("hear_who_forget"));
  clear.addEventListener("click", () => void ask("hear_who_clear"));
  more.addEventListener("click", () => {
    limit += MORE;
    more.blur();
    void look();
  });
  label.addEventListener("change", () => void ask("hear_who_label", { label: label.value }));
  find("-recent").addEventListener("focusout", () => void look());
  void listen("hear-who", () => void look());
  await look();
}
