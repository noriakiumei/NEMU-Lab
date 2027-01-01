// 設定の「声」のタブの「返事の速さと食い違い」（決定 088）。測る・残すのは、バックエンド（hear/pace.rs）
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

type Cause = "misheard" | "voices" | "notes" | "brain" | "unknown";
type Early = "used" | "dropped" | "none";
type Spread = { count: number; middle: number; slow: number };
type Row = {
  at: string; wait: number | null; text: number; held: number; think: number | null; voice: number | null; total: number | null;
  early: Early; cold: boolean; with: string; end: "said" | "silent" | "stopped" | "failed"; off?: Cause; heard: string | null; reply: string | null;
};
type Group = { with: string; count: number; brain: Spread | null; total: Spread | null; off: number };
export type PaceState = {
  count: number; stages: (Spread | null)[]; work: (Spread | null)[]; held: number; drops: number;
  early: Partial<Record<Early, number>>; guesses: [number, number]; causes: Partial<Record<Cause, number>>; brains: Group[]; recent: Row[];
};

const STAGES = ["話し終わりを待つ", "文字にする", "考える（最初の文字まで）", "声にする（音が出るまで）", "合計"];
const WORK = ["声を文字にする", "頭脳が最初の文字を返す", "はじめの文を声にする"];
const CAUSES: [Cause, string][] = [["misheard", "聞き間違い"], ["voices", "ほかの人の声"], ["notes", "渡した情報"], ["brain", "頭脳そのもの"], ["unknown", "分からない"]];
const EARLIES: Record<Early, string> = { used: "先に考えた返事を使った", dropped: "先に考えた返事を捨てた", none: "" };
const ENDS: Record<Row["end"], string> = { said: "", silent: "黙っていた", stopped: "途中で止めた", failed: "返事ができなかった" };
/** はじめに出す数と、「もっと前」で足す数 */
const FIRST = 10;
const MORE = 30;

const secs = (value: number) => `${value.toFixed(1)} 秒`;

/** 表の中身。まだ測れていない段階は「—」 */
const spreadRows = (names: string[], spreads: (Spread | null)[]) => names.map((name, i) => {
  const spread = spreads[i];
  return spread ? [name, `${spread.count} 回`, secs(spread.middle), secs(spread.slow)] : [name, "0 回", "—", "—"];
});
export const stageRows = (state: Pick<PaceState, "stages">) => spreadRows(STAGES, state.stages);
export const workRows = (state: Pick<PaceState, "work">) => spreadRows(WORK, state.work);

const pair = (spread: Spread | null) => spread ? `${secs(spread.middle)} ／ ${secs(spread.slow)}` : "—";
export const brainRows = ({ brains }: Pick<PaceState, "brains">) => brains.map(({ with: name, count, brain, total, off }) => [name || "（分からない）", `${count} 回`, pair(brain), pair(total), `${off} 回`]);

export function heldNote(state: Pick<PaceState, "held">): string {
  return state.held ? `前の返事などを待ってから考え始めた ${state.held} 回は、合計に入れていません。` : "";
}

/** 先に考え始めた返事（決定 071）を、どうしたか */
export function earlyNote({ early, drops, guesses: [tried, hit] }: Pick<PaceState, "early" | "drops" | "guesses">): string {
  const guessed = tried ? `反応を予測していた ${tried} 回のうち、当たって出だしから話したのは ${hit} 回です。` : "";
  return `先に考え始めた返事：使った ${early.used ?? 0} 回・捨てて考え直した ${early.dropped ?? 0} 回・先に考え始めなかった ${early.none ?? 0} 回。話の途中もふくめて、捨てた用意は ${drops} 個です。${guessed}`;
}

export function causeNote({ causes, count }: Pick<PaceState, "causes" | "count">): string {
  const marked = CAUSES.filter(([cause]) => causes[cause]).map(([cause, name]) => ({ name, times: causes[cause]! }));
  const all = marked.reduce((sum, { times }) => sum + times, 0);
  return all ? `会話と合わない返事：${count} 回のうち ${all} 回。${marked.map(({ name, times }) => `${name} ${times}`).join("・")}。` : "会話と合わない返事の印は、まだありません。";
}

/** 1 回の返事の、時間とようす */
export function rowNote(row: Omit<Row, "at" | "heard" | "reply" | "off">): string {
  const parts = [
    row.wait === null ? "" : `待つ ${row.wait.toFixed(1)}`,
    `文字 ${row.text.toFixed(1)}`,
    row.held >= 0.5 ? `前の返事を待つ ${row.held.toFixed(1)}` : "",
    row.think === null ? "" : `考える ${row.think.toFixed(1)}`,
    row.voice === null ? "" : `声 ${row.voice.toFixed(1)}`,
  ].filter(Boolean).join("＋");
  return [row.total === null ? `${parts}（秒）` : `${parts}＝${secs(row.total)}`, ENDS[row.end], EARLIES[row.early], row.cold ? "頭脳の起動をふくむ" : "", row.with].filter(Boolean).join("・");
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = "") => Object.assign(document.createElement(tag), { className, textContent: text });
const time = (at: string) => new Date(at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });

function item(row: Row, mark: (cause: Cause | null) => void): HTMLLIElement {
  const line = make("li", "who-record");
  const when = time(row.at);
  if (row.heard === null) line.append(make("p", "who-said is-empty", "ことばは、アプリを閉じたので残っていません"));
  else line.append(make("p", "who-said", `あなた「${row.heard}」`), make("p", "who-said", row.reply ? `返事「${row.reply}」` : ENDS[row.end]));
  const marks = make("div", "who-marks");
  marks.setAttribute("role", "group");
  marks.setAttribute("aria-label", `${when} の返事が会話と合わない原因`);
  marks.append(make("span", "row-note", "合わない原因"));
  for (const [cause, name] of CAUSES) {
    const on = row.off === cause;
    const button = Object.assign(make("button", `button ${on ? "is-tonal" : "is-text"}`, name), { type: "button" as const });
    button.dataset.cause = cause;
    button.setAttribute("aria-pressed", String(on));
    button.addEventListener("click", () => mark(on ? null : cause));
    marks.append(button);
  }
  line.append(marks, make("p", "row-note", `${when}　${rowNote(row)}`));
  line.dataset.at = row.at;
  return line;
}

function fill(table: HTMLTableElement, rows: string[][]) {
  table.tBodies[0].replaceChildren(...rows.map((cells) => {
    const row = document.createElement("tr");
    row.append(...cells.map((text) => Object.assign(document.createElement("td"), { textContent: text })));
    return row;
  }));
}

export async function setupHearPace() {
  const find = <T extends HTMLElement>(id: string) => document.querySelector<T>(`#hear-pace${id}`)!;
  const list = find("-recent");
  const more = find<HTMLButtonElement>("-more");
  const trouble = find("-trouble");
  let limit = FIRST;
  let looks = 0;
  /** 一覧を触っているあいだに届いた、新しい記録があるか */
  let waiting = false;
  /** 押そうとしたボタンがずれないように、触っているあいだは新しい返事を足さない */
  const held = () => list.matches(":hover, :has(:focus-visible)");
  const show = (state: PaceState) => {
    find("-empty").hidden = state.count > 0;
    find("-log").hidden = state.count === 0;
    fill(find<HTMLTableElement>("-stages"), stageRows(state));
    fill(find<HTMLTableElement>("-work"), workRows(state));
    fill(find<HTMLTableElement>("-brains"), brainRows(state));
    find("-held").textContent = heldNote(state);
    find("-early").textContent = earlyNote(state);
    find("-causes").textContent = causeNote(state);
    // 作り直しても、キーボードで押していたボタンに戻す
    const focused = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement : null;
    const [at, cause] = [focused?.closest("li")?.dataset.at, focused?.dataset.cause];
    // 印を押したときに、新しい返事を足してボタンをずらさない。離れてから出す
    const newest = held() ? (list.firstElementChild as HTMLElement | null)?.dataset.at : undefined;
    const from = newest ? state.recent.findIndex((row) => row.at === newest) : 0;
    waiting = from > 0;
    list.replaceChildren(...state.recent.slice(Math.max(from, 0)).map((row) => item(row, (next) => void ask("hear_pace_mark", { at: row.at, cause: next }))));
    if (at && cause) [...list.children].find((line) => (line as HTMLElement).dataset.at === at)?.querySelector<HTMLElement>(`[data-cause="${cause}"]`)?.focus();
    const older = state.count - state.recent.length;
    more.hidden = older <= 0;
    more.textContent = `もっと前の返事を出す（残り ${older} 件）`;
  };
  const look = async () => {
    const turn = ++looks;
    const state = await invoke<PaceState | null>("hear_pace", { limit }).catch(() => null);
    // 遅れて届いた、前の状態は使わない
    if (turn !== looks) return;
    find("").hidden = !state;
    if (state) show(state);
  };
  const ask = async (command: string, args?: Record<string, unknown>) => {
    trouble.textContent = "";
    await invoke(command, args).catch((error) => (trouble.textContent = String(error)));
    await look();
  };
  const later = () => window.setTimeout(() => {
    if (waiting && !held()) void look();
  });
  list.addEventListener("mouseleave", later);
  list.addEventListener("focusout", later);
  more.addEventListener("click", () => {
    limit += MORE;
    void look();
  });
  find("-clear").addEventListener("click", () => void ask("hear_pace_clear"));
  void listen("hear-pace", () => {
    if (held()) waiting = true;
    else void look();
  });
  await look();
}
