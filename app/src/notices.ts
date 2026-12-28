// 設定の「声」のタブの「まわりの音」（決定 097）。聞き分けるのは、バックエンド（notice.rs）
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

type What = "music" | "talk" | "other" | "me" | "someone" | "unknown";
export type Notice = {
  what: What; sure: "unknown" | "maybe" | "clear"; from: "pc" | "mic"; at: string; seconds: number; going: boolean;
  cues: { loud?: number; sudden: boolean; title?: string; bpm?: number; lively?: number; overMe: boolean; with?: What; call: boolean; laughed: boolean; sang: boolean };
};

const NAMES: Record<What, string> = { music: "曲", talk: "話し声", other: "そのほかの音", me: "あなたの声", someone: "あなたではない声", unknown: "分からない音" };
const SURES: Record<Notice["sure"], string> = { clear: "はっきり", maybe: "たぶん", unknown: "" };
const FROMS: Record<Notice["from"], string> = { pc: "PC", mic: "マイク" };

/** 続いた長さは知らせが来ないので、欄を開いているあいだはこの間隔で見直す（ミリ秒） */
const EVERY = 2000;

/** 何の音か・どれだけ確かか */
export function noticeName({ what, sure, from, cues }: Notice): string {
  const name = what === "unknown" && from === "mic" ? "分からない声" : NAMES[what];
  return `${name}${cues.call ? "（通話中）" : SURES[sure] && `（${SURES[sure]}）`}`;
}

export function lengthNote(seconds: number): string {
  const whole = Math.max(1, Math.round(seconds));
  return whole < 60 ? `${whole} 秒` : `${Math.floor(whole / 60)} 分${whole % 60 ? ` ${whole % 60} 秒` : ""}`;
}

/** 出どころと、分かった手がかり */
export function noticeNote({ from, at, seconds, cues }: Notice): string {
  const time = new Date(at).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return [
    `${FROMS[from]}・${time} から ${lengthNote(seconds)}`,
    cues.title && `「${cues.title}」`,
    cues.bpm && `テンポ ${Math.round(cues.bpm)}`,
    cues.lively && `にぎやかさ ふだんの ${cues.lively.toFixed(1)} 倍`,
    cues.loud !== undefined && `大きさ ${Math.round(cues.loud)} dB`,
    cues.sudden && "急に大きくなった",
    cues.overMe && "あなたの声と重なった",
    cues.with && `一緒に ${NAMES[cues.with]}`,
    cues.laughed && "笑った",
    cues.sang && "歌った",
  ].filter(Boolean).join("・");
}

function item(notice: Notice): HTMLLIElement {
  const line = Object.assign(document.createElement("li"), { className: "who-record" });
  const text = (className: string, textContent: string) => Object.assign(document.createElement("p"), { className, textContent });
  line.append(text("who-said", noticeName(notice)), text("row-note", noticeNote(notice)));
  return line;
}

export async function setupNotices() {
  const find = (id: string) => document.querySelector<HTMLElement>(`#notices${id}`)!;
  let looks = 0;
  const show = (notices: Notice[]) => {
    looks++;
    const now = notices.filter((notice) => notice.going);
    const past = notices.filter((notice) => !notice.going);
    find("-empty").hidden = now.length > 0;
    find("-now").replaceChildren(...now.map(item));
    find("-past").hidden = past.length === 0;
    find("-past-list").replaceChildren(...past.map(item));
  };
  const look = async () => {
    const turn = looks;
    const notices = await invoke<Notice[]>("notices").catch(() => null);
    // 待つあいだに知らせが届いていれば、古いほうは使わない
    if (notices && turn === looks) show(notices);
  };
  await listen<Notice[]>("notices", ({ payload }) => show(payload));
  window.setInterval(() => {
    if (document.visibilityState === "visible" && find("-now").getClientRects().length) void look();
  }, EVERY);
  await look();
}
