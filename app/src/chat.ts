// NEMU. とのチャットの画面（#139）。右クリックで開くウィンドウ（settings.html）の最初の画面。
// 返事を作るのはバックエンドの src-tauri/src/chat/（#138・#142）。返事は少しずつ届き（chat-delta）、途中で止められる。
// ブラウザで開いたとき（npm run dev）は chat-mock.ts が返事をする。
// やりとりは localStorage に残し、次に開いたときも続きから見られる（頭脳の CLI は起動しっぱなしで、会話を覚えている）。
// 返事の途中で画面を閉じても、バックエンドは返事を作り続ける。開いたときに chat_status で途中と届いた返事を受け取る（#148）。
// 入力欄の右下のボタンで、頭脳・モデル・エフォート（考える深さ）を選べる（#159）。モデルの候補は CLI から取る（chat_models）。
// 上のタブで、ネムとの個チャ・ネルカとの個チャ・3 人のグループを切り替える（#435）。記録は部屋ごとに残し、
// ほかの部屋に返事が来たらタブに印を出す。グループでは、だれが言ったかを名前とアイコンで出す。
// デスクトップでは、記録をドキュメント\NEMU\chat\ のファイルにも残す（chat/history.rs）。クラウドにつないでいれば、
// ほかの PC の発言が同期で届き（chat-history）、こちらの記録と混ぜて出す。localStorage は、すぐ出すための写し。

import { watchHeardWords } from "./heard-words";
import { setupCamera } from "./camera";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { addFiles, sortPicked, type FileCard } from "./chat-files";
import { rebase, same } from "./chat-history";
import { addCopyButtons } from "./chat-copy";
import { Drafts, Recall } from "./chat-drafts";
import { createChatIme } from "./chat-ime";
import { mockBrains, mockModels, mockReply, mockStop } from "./chat-mock";
import { setupChatKeys } from "./chat-keys";
import { setupChatSearch } from "./chat-search";
import { Unspoken, type Skipped } from "./chat-unspoken";
import { fileCards } from "./file-cards";
import { icon, type IconName } from "./icons";
import { improved, watchImprovements } from "./improvements";
import { afterLogin, setupLogin } from "./login";
import { renderMarkdown } from "./markdown";
import { KEPT, dropTold, loadTold, shownText } from "./seen-told";
import { setupTasks } from "./tasks";
import { CHAT_TYPING_KEY } from "./will";

type Setup = { model: string | null; effort: string | null };
/** 頭脳にできる AI の CLI（chat/ の Brain と同じ） */
export type BrainInfo = { id: string; label: string; installed: boolean; defaultSetup: Setup };
/** 頭脳のモデルの候補（chat/ の ModelInfo と同じ） */
export type ModelInfo = {
  id: string;
  label: string;
  description: string;
  efforts: string[];
  defaultEffort: string | null;
  isDefault: boolean;
};
/** チャットの部屋（chat/room.rs の Room と同じ） */
export type Room = "nemu" | "nelka" | "group";
/** 話す子（characters/list.json の id と同じ） */
type Speaker = "nemu" | "nelka";
/** LINE のように、発言に付いた絵文字のリアクション（だれが, 絵文字） */
type Reaction = { from: Speaker; emoji: string };
/** at は送った・届いた時刻（ミリ秒）。scene は、兄妹が家で顔を合わせて話した会話の 1 行目に付く、何があったか（#501）。
 * photo は写真（写真のフォルダのファイル名。ブラウザのダミーでは data: の URL）。写真の発言は text が空（#505）。
 * files は、渡したファイルか、NEMU. の返事に場所が書いてあったファイル。ファイルの発言も text が空 */
type Turn = {
  /** 発言の id。ほかの PC の記録と混ぜるときに使う */
  id?: string;
  from: "user" | Speaker;
  text: string;
  failed?: boolean;
  stopped?: boolean;
  reactions?: Reaction[];
  at?: number;
  scene?: string;
  photo?: string;
  files?: FileCard[];
  /** 見たものの話の番号（決定 095）。返事そのものは記録に入れず、開いているあいだだけ出す */
  seen?: string;
  /** 話した声と、文字にしたことばが食い違った（決定 092）。声で聞こえたことば（分からなければ空） */
  misheard?: string;
  /** 声で話しかけられたことばの番号（食い違いの印を付ける発言を見分ける） */
  heard?: number;
};
/** chat/ の Answer と同じ。reaction は、その部屋でこの子でない人の最後の発言に付ける（本文が空ならリアクションだけ） */
type Answer = {
  text: string;
  stopped: boolean;
  failed: boolean;
  room: Room;
  speaker: Speaker;
  reaction?: string | null;
  scene?: string | null;
  photo?: string | null;
  files?: FileCard[];
  /** 読み上げた返事の番号（声を出せなかったときの印に使う） */
  speech?: number | null;
  /** 見たものの話の番号。text は、記録に残す決まった文 */
  seen?: string | null;
};
/** chat/ の ChatStatus と同じ */
/** heard は、声で話しかけられたことば（#569）。使う人の発言として出す */
type ChatStatus = {
  busy: boolean;
  room: Room | null;
  speaker: Speaker | null;
  partial: string;
  done: Answer[];
  forgot: string[];
  heard: { id: number; room: Room; text: string }[];
  /** 話した声と文字が食い違った（決定 092）。id は heard と同じ番号、voice は声で聞こえたことば */
  misheard?: { id: number; room: Room; voice: string }[];
};

const ROOMS: Room[] = ["nemu", "nelka", "group"];
const NAMES: Record<Speaker, string> = { nemu: "ネム", nelka: "ネルカ" };
/** 記録がまだないときに出すひとこと（グループは、画面の文言で説明する） */
const GREETINGS: Record<Speaker, string> = {
  nemu: "やあ、NEMU. だよ。なにか話しかけてね！",
  nelka: "ネルカだよ。ネムのことでも、なんでも話してね。",
};
/** 入力欄の案内 */
const PLACEHOLDERS: Record<Room, string> = {
  nemu: "ネムに話しかける",
  nelka: "ネルカに話しかける",
  group: "グループに送る",
};
/** ネムとの記録は前からの名前のまま（ほかの部屋は後ろに部屋の名前を付ける） */
const HISTORY_KEY = "nemu.chat.history";
const ROOM_KEY = "nemu.chat.room";
const UNREAD_KEY = "nemu.chat.unread";
/** 記録をファイルに移したあとなら "1"（それからは、ファイルのほうを正しいものとして読む） */
const FILED_KEY = "nemu.chat.filed";
const BRAIN_KEY = "nemu.chat.brain";
/** 頭脳ごとに選んだモデルとエフォート（後ろに頭脳の id を付ける） */
const MODEL_KEY = "nemu.chat.model.";
const EFFORT_KEY = "nemu.chat.effort.";
/** 残しておくやりとりの数 */
const KEEP = 100;

const desktop = isTauri();
const list = document.querySelector<HTMLOListElement>("#messages")!;
const form = document.querySelector<HTMLFormElement>("#composer")!;
const input = document.querySelector<HTMLTextAreaElement>("#input")!;
const sendButton = document.querySelector<HTMLButtonElement>("#send")!;
/** 見せるのは、ネムとの個チャだけ（決定 095） */
const seeNow = document.querySelector<HTMLButtonElement>("#see-now")!;
const attachButton = document.querySelector<HTMLButtonElement>("#attach")!;
const attachFile = document.querySelector<HTMLInputElement>("#attach-file")!;
const attachment = document.querySelector<HTMLElement>("#attachment")!;
const modelButton = document.querySelector<HTMLButtonElement>("#model-button")!;
const modelName = document.querySelector<HTMLElement>("#model-name")!;
const modelMenu = document.querySelector<HTMLElement>("#model-menu")!;
const brainList = document.querySelector<HTMLElement>("#brains")!;
const confirmCard = document.querySelector<HTMLElement>("#confirm")!;
const confirmText = document.querySelector<HTMLElement>("#confirm-text")!;
const roomTabs = document.querySelector<HTMLElement>("#rooms")!;
/** ブラウザのダミーで、確認を待っている質問 */
let mockQuestion: string | null = null;

/** いま開いている部屋。はじめは、デスクトップにいるキャラとの個チャ */
let room: Room = firstRoom();
const histories = new Map<Room, Turn[]>(ROOMS.map((r) => [r, load(r)]));
/** 返事が来たのに、まだ開いていない部屋 */
const unread = new Set<Room>(loadUnread());
let brains: BrainInfo[] = [];
/** 頭脳ごとのモデルの候補。取れなかったときはエラーの文 */
const models = new Map<string, ModelInfo[] | string>();
/** 返事を作っているところ（どの部屋でも、返事は 1 つずつ） */
let waiting = false;
/** 返事を作っている部屋と子（chat_status・chat-delta で届く） */
let busyRoom: Room | null = null;
let busySpeaker: Speaker | null = null;
/** 返事の途中まで届いた文字 */
let partial = "";
/** 声を出せなかった返事 */
const unspoken = new Unspoken();

// ---- 改善の切り替え（improvements.ts）で、オンのときだけ使うもの ----
const jumpButton = document.querySelector<HTMLButtonElement>("#jump-latest")!;
/** いちばん下からこれだけ離れていたら、読み返しているとみなす（px） */
const READING_GAP = 80;
/** 部屋ごとの書きかけ（drafts） */
const DRAFTS_KEY = "nemu.chat.drafts";
const drafts = new Drafts(DRAFTS_KEY, localStorage);
/** ↑ で呼び出す、前に送った文（recall） */
const recall = new Recall();
/** 会話の中を探す（chat-search） */
const search = setupChatSearch(list);
type Sent = { to: Room; text: string; photo: string | null; files: FileCard[]; filed: boolean; look?: boolean };
/** まだ返事が届いていない、最後に送ったもの。filed は、記録に出し終えたか */
let lastSent: Sent | null = null;
/** 声で話しかけた、最後のことば */
let lastHeard: Sent | null = null;
/** もう一度頼める、失敗した返事の id と、頼むもの（retry。開いているあいだだけ） */
let retryable: { id: string; sent: Sent } | null = null;
/** いま届いている返事の発言 */
let liveItem: HTMLLIElement | null = null;

function firstRoom(): Room {
  const saved = localStorage.getItem(ROOM_KEY);
  if (ROOMS.includes(saved as Room)) return saved as Room;
  return localStorage.getItem("nemu.character") === "nelka" ? "nelka" : "nemu";
}

function historyKey(r: Room): string {
  return r === "nemu" ? HISTORY_KEY : `${HISTORY_KEY}.${r}`;
}

function load(r: Room): Turn[] {
  try {
    const turns = JSON.parse(localStorage.getItem(historyKey(r)) ?? "[]");
    return Array.isArray(turns) ? turns : [];
  } catch {
    return [];
  }
}

function loadUnread(): Room[] {
  try {
    const rooms = JSON.parse(localStorage.getItem(UNREAD_KEY) ?? "[]");
    return Array.isArray(rooms) ? rooms.filter((r) => ROOMS.includes(r)) : [];
  } catch {
    return [];
  }
}

/** いまの部屋の記録 */
function turns(r: Room = room): Turn[] {
  return histories.get(r)!;
}

/** 部屋 r で、from でない人の最後の発言にリアクションを付ける（同じ子のリアクションは付け替える） */
function react(r: Room, from: Speaker, emoji: string) {
  const target = [...turns(r)].reverse().find((turn) => turn.from !== from && !turn.failed);
  if (!target) return;
  target.reactions = [...(target.reactions ?? []).filter((x) => x.from !== from), { from, emoji }];
  if (r !== room) unread.add(r);
}

function push(r: Room, turn: Turn): string {
  const id = newId();
  turns(r).push({ ...turn, id, at: turn.at ?? Date.now() });
  if (r !== room && turn.from !== "user") unread.add(r);
  return id;
}

function newId(): string {
  return crypto.randomUUID().replaceAll("-", "").slice(0, 16);
}

function save() {
  for (const r of ROOMS) {
    const kept = turns(r).slice(-KEEP);
    histories.set(r, kept);
    localStorage.setItem(historyKey(r), JSON.stringify(kept));
  }
  localStorage.setItem(UNREAD_KEY, JSON.stringify([...unread]));
  if (fileReady) void saveToFile();
}

/** ファイルの記録を読み終えたら true（それまでは、古い写しでファイルを上書きしない） */
let fileReady = false;

/** ファイルに残すのは 1 つずつ（順に並べる） */
let filing: Promise<void> = Promise.resolve();

/** 記録をファイルに残し、同期で届いた発言と混ぜた記録に置き換える */
function saveToFile(): Promise<void> {
  // 前の回が失敗しても、次は残す（safe-save）
  const before = improved("safe-save") ? filing.catch(() => {}) : filing;
  filing = before.then(async () => {
    let changed = false;
    for (const r of ROOMS) {
      for (const turn of turns(r)) turn.id ??= newId();
      const sent = snapshot(turns(r));
      const merged = await invoke<Turn[]>("chat_history_save", { room: r, turns: sent }).catch((e) => {
        console.warn("チャットの記録をファイルに残せなかった", e);
        return null;
      });
      if (merged) changed = adopt(r, sent, merged) || changed;
    }
    localStorage.setItem(FILED_KEY, "1");
    if (changed) {
      for (const r of ROOMS) localStorage.setItem(historyKey(r), JSON.stringify(turns(r)));
      localStorage.setItem(UNREAD_KEY, JSON.stringify([...unread]));
      render();
    }
  });
  return filing;
}

/** はじめに、ファイルの記録を読む（まだファイルに移していなければ、いまの記録を移す） */
async function loadFromFile() {
  if (localStorage.getItem(FILED_KEY) !== "1") {
    fileReady = true;
    return saveToFile();
  }
  for (const r of ROOMS) {
    const filed = await invoke<Turn[]>("chat_history_load", { room: r }).catch(() => null);
    if (filed) histories.set(r, filed);
  }
  for (const r of ROOMS) localStorage.setItem(historyKey(r), JSON.stringify(turns(r)));
  fileReady = true;
  render();
}

function snapshot(list: Turn[]): Turn[] {
  return JSON.parse(JSON.stringify(list));
}

/** ファイルと混ぜた記録 merged を、部屋 r の記録にする。ほかの子の新しい発言が届いたら、その部屋に印を出す。記録が変わったら true */
function adopt(r: Room, sent: Turn[], merged: Turn[]): boolean {
  const now = turns(r);
  const { next, arrived } = rebase(now, sent, merged, KEEP);
  if (r !== room && arrived.some((t) => t.from !== "user")) unread.add(r);
  if (same(next, now)) return false;
  histories.set(r, next);
  return true;
}

/** カメラの映りを出して、撮った 1 枚を、書いてあることばと一緒に見せる（決定 108） */
const camera = setupCamera({
  ready: () => (desktop ? invoke<void>("see_camera") : Promise.resolve()),
  visible: async () => !desktop || ((await getCurrentWindow().isVisible()) && !(await getCurrentWindow().isMinimized())),
  shot: (jpeg) => {
    if (waiting || composing || submitting || room !== "nemu") return false;
    const text = input.value.trim() || "これ見て";
    input.value = "";
    drafts.set("nemu", "");
    fitInput();
    void send("nemu", text, null, [], false, true, jpeg);
    return true;
  },
});
camera.room(room === "nemu");
/** 「カメラで見て」と頼まれていれば、映りを出す。ウィンドウを開いたばかりのときは、読み込んだあとにここへ来る */
async function askedCamera() {
  if (!(await invoke<boolean>("see_camera_wanted"))) return;
  openRoom("nemu");
  camera.open();
}
if (desktop) void listen("camera", () => void askedCamera()).then(askedCamera);
/** 部屋を切り替える（上のタブ） */
function openRoom(next: Room) {
  closeReactionCard();
  if (next !== room) search.close();
  if (improved("drafts")) {
    if (next !== room) drafts.set(room, input.value);
    if (next !== room || input.value === "") input.value = drafts.get(next);
    fitInput();
  }
  if (returned.has(next)) {
    input.value = [returned.get(next), input.value].filter(Boolean).join("\n");
    returned.delete(next);
    if (improved("drafts")) drafts.set(next, input.value);
    keepQueued();
    fitInput();
  }
  recall.reset();
  drawn = null;
  room = next;
  seeNow.classList.toggle("is-elsewhere", room !== "nemu");
  camera.room(room === "nemu");
  unread.delete(next);
  localStorage.setItem(ROOM_KEY, next);
  save();
  input.placeholder = PLACEHOLDERS[next];
  input.setAttribute("aria-label", PLACEHOLDERS[next]);
  showWaiting(waiting);
  render();
  // 家の「呼び出す」ボタンの相手を合わせる（house.ts）
  dispatchEvent(new Event("chat-room"));
}

/** いま開いている部屋 */
export function currentRoom(): Room {
  return room;
}

/** 上のタブ（ネム・ネルカ・グループ）。返事が来て、まだ開いていない部屋には印を出す */
function renderTabs() {
  roomTabs.replaceChildren(
    ...ROOMS.map((r) => {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = "tab room-tab";
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", String(r === room));
      const faces = document.createElement("span");
      faces.className = "room-faces";
      faces.setAttribute("aria-hidden", "true");
      for (const who of r === "group" ? (["nemu", "nelka"] as Speaker[]) : [r]) {
        const face = document.createElement("span");
        face.className = `avatar is-${who}`;
        faces.append(face);
      }
      const name = document.createElement("span");
      name.textContent = r === "group" ? "グループ" : NAMES[r];
      tab.append(faces, name);
      if (unread.has(r)) {
        const dot = document.createElement("span");
        dot.className = "unread-dot";
        dot.setAttribute("aria-label", "新しい返事があります");
        tab.append(dot);
      }
      tab.addEventListener("click", () => openRoom(r));
      return tab;
    }),
  );
}

/** live は、返事がまだ届いている途中か（黒板を、届いた順に描く） */
function bubble(turn: Turn, prev?: Turn, live = false): HTMLLIElement {
  const item = document.createElement("li");
  const character = turn.from !== "user";
  // グループで同じ子が続けて言ったら、LINE のように名前とアイコンを 2 つ目から省く
  const continued = character && room === "group" && prev?.from === turn.from;
  if (turn.id) item.dataset.id = turn.id;
  item.className = `message from-${character ? "character" : "user"} is-${turn.from}${turn.failed ? " failed" : ""}${continued ? " is-continued" : ""}`;
  if (character) {
    const face = document.createElement("span");
    face.className = `avatar is-${turn.from}`;
    face.setAttribute("aria-hidden", "true");
    item.append(face);
  }
  // グループでは、だれの発言かを名前でも出す
  if (character && room === "group" && !continued) {
    const name = document.createElement("span");
    name.className = "message-name";
    name.textContent = NAMES[turn.from as Speaker];
    item.append(name);
  }
  // ネムとネルカの返事は Markdown と数式で見せる（markdown.ts）。考え中・失敗・使う人の発言は、そのままの文字
  const words = shownText(turn);
  // 見たものの話は、画面に出ていたことばが混ざるので、リンクなどにせず、そのままの文字で出す
  const rich = character && !turn.failed && !turn.seen && turn.text !== "";
  // 写真の発言は、LINE のように写真だけ（押すと大きく開く）
  const text = turn.photo ? photoFrame(turn) : turn.files?.length ? fileCards(turn.files, openFile) : document.createElement(rich ? "div" : "p");
  if (turn.photo || turn.files?.length) {
    // 写真とファイルは、上で中身を入れた
  } else if (rich) {
    text.className = "md";
    renderMarkdown(text, turn.text, live);
    if (!live && improved("copy")) addCopyButtons(text, turn.text);
  } else {
    text.textContent = words;
  }
  // 見たものの話は、いつもの頭脳に渡っていない。保存や作業を頼むときは、渡す文を入力欄に出し、使う人が読んで送ったものだけを渡す
  if (turn.seen && turn.text === KEPT && words !== turn.text) {
    const ask = document.createElement("button");
    ask.type = "button";
    ask.className = "button is-tonal is-small retry";
    ask.textContent = "この内容で頼む";
    ask.addEventListener("click", () => {
      input.value = `${input.value.trim() || "次の内容で、お願い。（してほしいことに書きかえてね）"}\n「${words}」`;
      // 見た中身が入ったので、書きかけをファイルに残さない
      drafts.hold(room);
      drafts.set(room, input.value);
      fitInput();
      input.focus();
    });
    text.append(ask);
  }
  if (turn.stopped) {
    const note = document.createElement("small");
    note.className = "stopped-note";
    note.textContent = "（ここで止めたよ）";
    text.append(note);
  }
  if (turn.misheard !== undefined) {
    const note = document.createElement("small");
    note.className = "stopped-note";
    note.textContent = turn.misheard ? `（声では「${turn.misheard}」と聞こえた）` : "（声では、ちがうことばに聞こえた）";
    text.append(note);
  }
  const silent = unspoken.note(turn.id);
  if (silent) {
    const note = document.createElement("small");
    note.className = "stopped-note";
    note.textContent = silent;
    text.append(note);
  }
  if (retryable && retryable.id === turn.id && improved("retry")) {
    const { sent } = retryable;
    const again = document.createElement("button");
    again.type = "button";
    again.className = "button is-tonal is-small retry";
    again.textContent = "もう一度頼む";
    again.disabled = waiting;
    again.addEventListener("click", () => {
      if (!waiting) void send(sent.to, sent.text, sent.photo, sent.files, sent.filed, sent.look);
    });
    text.append(again);
  }
  // リアクションは、LINE のように発言の下のすみに絵文字だけ重ねて出す（同じ絵文字は 1 つにまとめて数を付ける）
  if (turn.reactions?.length) {
    const reactions = document.createElement("span");
    reactions.className = "reactions";
    const groups = new Map<string, Speaker[]>();
    for (const reaction of turn.reactions) groups.set(reaction.emoji, [...(groups.get(reaction.emoji) ?? []), reaction.from]);
    for (const [emoji, from] of groups) {
      // 押すと、だれが付けたかの一覧を出す（LINE のように）
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "reaction";
      pill.setAttribute("aria-label", `${from.map((who) => NAMES[who]).join("と")}のリアクション ${emoji}`);
      pill.setAttribute("aria-haspopup", "dialog");
      pill.textContent = from.length > 1 ? `${emoji} ${from.length}` : emoji;
      const all = turn.reactions;
      pill.addEventListener("click", (event) => {
        event.stopPropagation();
        toggleReactionCard(pill, all);
      });
      reactions.append(pill);
    }
    text.append(reactions);
  }
  item.append(text);
  // LINE のように、発言の横に時刻をうっすら出す（前からの記録には時刻がない）
  if (turn.at) {
    const time = document.createElement("time");
    time.className = "message-time";
    time.dateTime = new Date(turn.at).toISOString();
    time.textContent = clock(turn.at);
    item.append(time);
  }
  return item;
}

/** 時刻（20:15 の形） */
function clock(at: number): string {
  const d = new Date(at);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** その日の 0 時（日付の区切りを出すかどうかに使う） */
function dayOf(at: number): number {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** 日付の区切りの文字：今日・昨日・12月9日（火） */
function dayLabel(at: number): string {
  const day = dayOf(at);
  const today = dayOf(Date.now());
  if (day === today) return "今日";
  if (day === dayOf(today - 12 * 60 * 60 * 1000)) return "昨日";
  const d = new Date(at);
  const week = "日月火水木金土"[d.getDay()];
  const year = d.getFullYear() === new Date().getFullYear() ? "" : `${d.getFullYear()}年`;
  return `${year}${d.getMonth() + 1}月${d.getDate()}日（${week}）`;
}

/** 発言のあいだに出すお知らせ（日付の区切り・兄妹が家で話した場面） */
function notice(className: string, text: string, iconName?: IconName): HTMLLIElement {
  const item = document.createElement("li");
  item.className = className;
  if (iconName) item.append(icon(iconName));
  const label = document.createElement("span");
  label.textContent = text;
  item.append(label);
  return item;
}

/** 読んだ写真（名前 → data: の URL）。画面を描き直すたびに読み直さない */
const photos = new Map<string, string>();

/** 写真の発言の中身：押すと Windows の写真のアプリで開く */
function photoFrame(turn: Turn): HTMLButtonElement {
  const frame = document.createElement("button");
  frame.type = "button";
  frame.className = "photo";
  frame.setAttribute("aria-label", `${turn.from === "user" ? "送った" : `${NAMES[turn.from as Speaker]}の`}写真を開く`);
  const image = document.createElement("img");
  image.alt = "";
  image.addEventListener("load", () => {
    // 読み終わって高さが変わったら、いちばん下を見せたまま
    if (list.scrollHeight - list.scrollTop - list.clientHeight < image.height + 80) list.scrollTop = list.scrollHeight;
  });
  void photoSource(turn.photo!).then((src) => {
    if (src) image.src = src;
  });
  frame.append(image);
  frame.addEventListener("click", () => {
    if (desktop) void invoke("chat_open_photo", { name: turn.photo }).catch(console.error);
  });
  return frame;
}

async function photoSource(name: string): Promise<string | null> {
  if (name.startsWith("data:") || name.startsWith("/")) return name;
  if (!desktop) return null;
  const cached = photos.get(name);
  if (cached) return cached;
  try {
    const src = await invoke<string>("chat_photo", { name });
    photos.set(name, src);
    return src;
  } catch (error) {
    console.error(error);
    return null;
  }
}

/** ファイルのカードを押したとき */
async function openFile(file: FileCard, folder: boolean) {
  if (!desktop) throw new Error("（ブラウザのダミー）アプリでは、ここで開きます");
  await invoke("chat_open_file", { path: file.path, folder });
}

/** 送る前のファイル */
let pendingFiles: File[] = [];
/** 足せなかったファイルの理由（次に足すか外すまで出す） */
let pendingProblem: string | null = null;

/** 作業フォルダに写し終えたもの（途中で失敗して送りなおすときに、2 つ目を作らない） */
const handed = new WeakMap<File, FileCard>();

/** 選んだ・貼り付けた・ドラッグしたものを、送る前のところに足す */
async function attachAll(picked: File[]) {
  if (picked.length === 0) return;
  const { photo, files } = sortPicked(picked, pending !== null);
  ({ files: pendingFiles, problem: pendingProblem } = addFiles(pendingFiles, files));
  showAttachment();
  input.focus();
  if (photo) await attach(photo);
}

/** ファイルを作業フォルダに写す。中身は大きいので、JSON にせずそのまま渡す */
async function handOver(file: File): Promise<FileCard> {
  if (!desktop) return { name: file.name, path: file.name };
  const done = handed.get(file);
  if (done) return done;
  let bytes: ArrayBuffer;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    throw new Error(`「${file.name}」を読めなかったよ（フォルダは渡せないので、中のファイルを選んでね）`);
  }
  const card = await invoke<FileCard>("chat_attach_file", new Uint8Array(bytes), { headers: { "x-file-name": encodeURIComponent(file.name) } });
  handed.set(file, card);
  return card;
}

/** 送る前の写真（1600px までの JPEG の data: の URL） */
let pending: string | null = null;

/** 写真を 1600px までの JPEG に縮める（頭脳に渡せる大きさにする） */
async function shrink(file: Blob): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL("image/jpeg", 0.85);
}

async function attach(file: Blob) {
  try {
    pending = await shrink(file);
  } catch (error) {
    console.error(error);
    pending = null;
  }
  showAttachment();
  input.focus();
}

/** 入力欄の上に、送る前の写真とファイルを小さく出す（× で外す） */
function showAttachment() {
  attachment.hidden = !pending && pendingFiles.length === 0 && !pendingProblem;
  attachment.replaceChildren();
  if (pending) showPhoto(pending);
  for (const file of pendingFiles) {
    const chip = document.createElement("div");
    chip.className = "attachment-file";
    const name = document.createElement("span");
    name.textContent = file.name;
    name.title = file.name;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "icon-button";
    remove.title = "ファイルを外す";
    remove.setAttribute("aria-label", `${file.name} を外す`);
    remove.append(icon("close"));
    remove.addEventListener("click", () => {
      pendingFiles = pendingFiles.filter((f) => f !== file);
      pendingProblem = null;
      showAttachment();
      input.focus();
    });
    chip.append(icon("file"), name, remove);
    attachment.append(chip);
  }
  if (pendingProblem) {
    const note = document.createElement("small");
    note.className = "file-problem";
    note.setAttribute("role", "status");
    note.textContent = pendingProblem;
    attachment.append(note);
  }
  list.scrollTop = list.scrollHeight;
}

function showPhoto(src: string) {
  const frame = document.createElement("div");
  frame.className = "attachment-photo";
  const image = document.createElement("img");
  image.src = src;
  image.alt = "添付する写真";
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "icon-button attachment-remove";
  remove.title = "写真を外す";
  remove.setAttribute("aria-label", "写真を外す");
  remove.append(icon("close"));
  remove.addEventListener("click", () => {
    pending = null;
    showAttachment();
    input.focus();
  });
  // 入力欄が高くなった分、いちばん下の発言が隠れないように（写真を読み終えてから高さが決まる）
  image.addEventListener("load", () => (list.scrollTop = list.scrollHeight));
  frame.append(image, remove);
  attachment.append(frame);
}

/** リアクションを押したときに出す、だれが付けたかの一覧（いつも 1 つだけ） */
let reactionCard: HTMLElement | null = null;
let reactionAnchor: HTMLElement | null = null;

function closeReactionCard() {
  reactionCard?.remove();
  reactionCard = null;
  reactionAnchor = null;
}

function toggleReactionCard(pill: HTMLElement, reactions: Reaction[]) {
  if (reactionAnchor === pill) {
    closeReactionCard();
    return;
  }
  closeReactionCard();
  const card = document.createElement("div");
  card.className = "menu reaction-card";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "リアクションした人");
  for (const reaction of reactions) {
    const row = document.createElement("div");
    row.className = "reaction-row";
    const face = document.createElement("span");
    face.className = `avatar is-${reaction.from}`;
    face.setAttribute("aria-hidden", "true");
    const name = document.createElement("span");
    name.className = "reaction-name";
    name.textContent = NAMES[reaction.from];
    const emoji = document.createElement("span");
    emoji.textContent = reaction.emoji;
    row.append(face, name, emoji);
    card.append(row);
  }
  document.body.append(card);
  // ピルのすぐ下に出す（下に入らなければ上）。画面からはみ出さないように寄せる
  const at = pill.getBoundingClientRect();
  const size = card.getBoundingClientRect();
  const gap = 6;
  const below = at.bottom + gap + size.height <= window.innerHeight;
  card.style.top = `${below ? at.bottom + gap : Math.max(gap, at.top - gap - size.height)}px`;
  card.style.left = `${Math.min(Math.max(gap, at.left), window.innerWidth - size.width - gap)}px`;
  reactionCard = card;
  reactionAnchor = pill;
}

/** いちばん下を見ているか */
const atBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < READING_GAP;
/** 最後に描いた部屋（部屋を替えたら、いちばん下から見せる） */
let drawn: Room | null = null;

/** 描く前に呼ぶ。返した関数を描いたあとに呼ぶと、いちばん下か、読み返していたところを見せる */
function keepPlace(): () => void {
  const top = list.scrollTop;
  const reading = drawn === room && (search.open || (improved("keep-reading") && !atBottom()));
  return () => {
    list.scrollTop = reading ? top : list.scrollHeight;
    jumpButton.hidden = !improved("keep-reading") || atBottom();
  };
}

function render() {
  const settle = keepPlace();
  renderTabs();
  liveItem = null;
  list.replaceChildren();
  const history = turns();
  if (history.length === 0) {
    if (room === "group") {
      const note = document.createElement("li");
      note.className = "room-note";
      note.textContent = "ネムとネルカと 3 人で話せます。名前を呼ぶと、その子が先に答えます。";
      list.append(note);
    } else {
      list.append(bubble({ from: room, text: GREETINGS[room] }));
    }
  }
  let lastDay: number | null = null;
  history.forEach((turn, i) => {
    let prev: Turn | undefined = history[i - 1];
    // 日がかわったら、LINE のように日付の区切りを出す
    if (turn.at && dayOf(turn.at) !== lastDay) {
      lastDay = dayOf(turn.at);
      list.append(notice("day-divider", dayLabel(turn.at)));
      prev = undefined;
    }
    // 兄妹が家で顔を合わせて話した会話は、何があったかを先に出す（LINE ではなく、部屋での会話だと分かるように）
    if (turn.scene) {
      list.append(notice("scene-note", turn.scene, "home"));
      prev = undefined;
    }
    list.append(bubble(turn, prev));
  });
  // 返事の途中は、返事を作っている部屋にだけ出す
  if (waiting && busyRoom === room) {
    const who = busySpeaker ?? (room === "group" ? "nemu" : room);
    if (partial) {
      // 届いたところまで出す
      liveItem = bubble({ from: who, text: partial }, history.at(-1), true);
      list.append(liveItem);
    } else {
      const item = bubble({ from: who, text: "" }, history.at(-1));
      item.classList.add("thinking");
      item.querySelector("p")!.innerHTML = "<span></span><span></span><span></span>";
      item.setAttribute("aria-label", `${NAMES[who]}が考えています`);
      list.append(item);
      liveItem = item;
    }
  }
  for (const item of queued) if (item.to === room) list.append(queuedBubble(item));
  drawn = room;
  showThinkingTime();
  search.refresh();
  settle();
}

/** 届いている返事の発言だけを描き直す（light-stream・keep-reading）。できなければ false */
function renderLive(): boolean {
  if (!liveItem?.isConnected || !partial || busyRoom !== room) return false;
  const settle = keepPlace();
  const next = bubble({ from: busySpeaker ?? (room === "group" ? "nemu" : room), text: partial }, turns().at(-1), true);
  liveItem.replaceWith(next);
  liveItem = next;
  settle();
  return true;
}

/** 選ばれている頭脳。選んでいなければ、入っているものの最初 */
function chosenBrain(): BrainInfo | undefined {
  const saved = localStorage.getItem(BRAIN_KEY);
  return brains.find((b) => b.id === saved && b.installed) ?? brains.find((b) => b.installed);
}

/** 選ばれている頭脳の id（ルーティンを試すときにも使う） */
export function chosenBrainId(): string | null {
  return chosenBrain()?.id ?? null;
}

function chooseBrain(id: string) {
  localStorage.setItem(BRAIN_KEY, id);
  showBrains();
}

function showBrains() {
  const chosen = chosenBrain();
  if (desktop) void invoke("chat_brain", { brain: chosen?.id ?? null });
  void showModels();
  brainList.replaceChildren();
  for (const brain of brains) {
    const label = document.createElement("label");
    label.className = "choice";
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "brain";
    radio.value = brain.id;
    radio.checked = brain.id === chosen?.id;
    radio.disabled = !brain.installed;
    radio.addEventListener("change", () => chooseBrain(brain.id));
    const name = document.createElement("span");
    name.className = "choice-name";
    name.textContent = brain.label;
    const note = document.createElement("span");
    note.className = "choice-note";
    note.textContent = brain.installed ? "この PC に入っています" : "見つかりません";
    label.append(radio, name, note);
    brainList.append(label);
  }
}

/** 頭脳ごとの、取りにいっている途中のモデルの候補（返ってくる前に同じ頭脳をまた選んでも、CLI を重ねて起動しない。#195） */
const loading = new Map<string, Promise<ModelInfo[] | string>>();

/** いまの頭脳のモデルの候補。まだ取っていなければ CLI に聞く（初めては数秒かかる） */
async function modelsOf(brain: string): Promise<ModelInfo[] | string> {
  const known = models.get(brain);
  if (known) return known;
  let pending = loading.get(brain);
  if (!pending) {
    pending = (
      desktop
        ? invoke<ModelInfo[]>("chat_models", { brain }).catch((error) => String(error))
        : mockModels(brain)
    ).finally(() => loading.delete(brain));
    loading.set(brain, pending);
  }
  const list = await pending;
  // 失敗も覚えておき、理由をメニューに出す（メニューを開き直すと、もう一度聞く）
  models.set(brain, list);
  return list;
}

/** 保存したモデル、NEMU. の既定、CLI の既定の順で、使えるモデルを選ぶ。 */
function chosenModel(brain: BrainInfo, list: ModelInfo[]): ModelInfo | undefined {
  const saved = localStorage.getItem(MODEL_KEY + brain.id);
  return list.find((m) => m.id === saved) ?? list.find((m) => m.id === brain.defaultSetup.model)
    ?? list.find((m) => m.isDefault) ?? list[0];
}

/** 右下のボタンの文字と、開いているならメニューを、いまの選び方に合わせる。候補をまだ取っていなければ取る */
async function showModels() {
  const brain = chosenBrain()?.id;
  if (brain && !models.has(brain)) {
    showPicker();
    await modelsOf(brain);
  }
  showPicker();
}

function showPicker() {
  const brain = chosenBrain();
  const list = brain ? models.get(brain.id) : undefined;
  if (!brain) modelName.textContent = "AI の CLI がありません";
  else if (list === undefined) modelName.textContent = "読み込み中…";
  else if (typeof list === "string" || list.length === 0) modelName.textContent = brain.label;
  else {
    const model = chosenModel(brain, list);
    const effort = chosenSetup(brain).effort;
    modelName.textContent = [model ? model.label : brain.label, effort].filter(Boolean).join(" · ");
  }
  modelButton.title = brain ? `頭脳：${brain.label}` : "";
  if (!modelMenu.hidden) renderMenu();
}

/** メニューの1つの選択肢。押すと pick を呼ぶ（null なら押せない）。note はマウスを乗せると出る */
function menuItem(className: string, title: string, note: string, checked: boolean, pick: (() => void) | null) {
  const item = document.createElement("button");
  item.type = "button";
  item.className = className;
  item.setAttribute("role", "menuitemradio");
  item.setAttribute("aria-checked", String(checked));
  item.textContent = title;
  if (note) item.title = note;
  if (pick) item.addEventListener("click", pick);
  else item.disabled = true;
  return item;
}

function menuRow(className: string, items: HTMLElement[]): HTMLElement {
  const row = document.createElement("div");
  row.className = className;
  row.setAttribute("role", "group");
  row.append(...items);
  return row;
}

function menuText(className: string, text: string): HTMLElement {
  const element = document.createElement("div");
  element.className = className;
  element.textContent = text;
  return element;
}

/** メニューの中身：上に頭脳の切り替え、まんなかにモデル、下にエフォート */
function renderMenu() {
  const brain = chosenBrain();
  const parts: HTMLElement[] = [
    menuRow(
      "menu-brains",
      brains.map((b) =>
        menuItem(
          "menu-brain",
          b.label,
          b.installed ? "" : "この PC に見つかりません",
          b.id === brain?.id,
          b.installed ? () => chooseBrain(b.id) : null,
        ),
      ),
    ),
  ];
  const list = brain ? models.get(brain.id) : undefined;
  if (!brain || list === undefined) {
    parts.push(menuText("menu-note", brain ? "モデルを読み込み中…" : "AI の CLI を入れてログインしてね"));
  } else if (typeof list === "string" || list.length === 0) {
    const why = typeof list === "string" ? `モデルの一覧を読めなかった（${list}）。` : "";
    const { model, effort } = chosenSetup(brain);
    parts.push(menuText("menu-note", [why, model, effort].filter(Boolean).join(" ")));
  } else {
    const model = chosenModel(brain, list);
    for (const m of list) {
      parts.push(
        menuItem("menu-item", m.label, m.description, m.id === model?.id, () => {
          localStorage.setItem(MODEL_KEY + brain.id, m.id);
          showPicker();
        }),
      );
    }
    const efforts = model?.efforts ?? [];
    if (efforts.length > 0) {
      const chosen = chosenSetup(brain).effort ?? "";
      const auto = model?.defaultEffort ? `CLI の既定（${model.defaultEffort}）` : "CLI の既定";
      const chips = [["", "自動", auto], ...efforts.map((e) => [e, e, ""])].map(([value, label, note]) =>
        menuItem("effort", label, note, chosen === value, () => {
          localStorage.setItem(EFFORT_KEY + brain.id, value);
          showPicker();
        }),
      );
      const row = menuRow("efforts", chips);
      row.title = "エフォート（考える深さ）";
      parts.push(row);
    }
  }
  modelMenu.replaceChildren(...parts);
}

function openMenu(open: boolean) {
  modelMenu.hidden = !open;
  modelButton.setAttribute("aria-expanded", String(open));
  if (open) {
    // 前に読めなかった頭脳は、開くたびにもう一度聞く
    const brain = chosenBrain()?.id;
    if (brain && typeof models.get(brain) === "string") {
      models.delete(brain);
      void showModels();
    }
    renderMenu();
    modelMenu.querySelector<HTMLElement>("[aria-checked=true]")?.focus();
  }
}

/** 空文字は「自動」を選んだ記録。初回は、モデルが対応していれば high にする。 */
function chosenSetup(brain: BrainInfo | undefined): Setup {
  if (!brain) return { model: null, effort: null };
  const list = models.get(brain.id);
  const info = Array.isArray(list) ? chosenModel(brain, list) : undefined;
  const savedModel = localStorage.getItem(MODEL_KEY + brain.id);
  const model = info?.id ?? savedModel ?? brain.defaultSetup.model;
  const savedEffort = localStorage.getItem(EFFORT_KEY + brain.id);
  const effort = savedEffort ?? (info || model === brain.defaultSetup.model ? brain.defaultSetup.effort : null);
  return { model, effort: effort && (!info || info.efforts.includes(effort)) ? effort : null };
}

/** 送るボタンと止めるボタンを切り替える。ほかの部屋の返事を作っているあいだは、送れない（返事は 1 つずつ） */
function showWaiting(on: boolean) {
  if (on && !waiting) thinkingSince = performance.now();
  // 終わったときの後始末（記録に足す・描き直す）が済んでから送る
  if (!on && waiting && queued.length > 0) window.setTimeout(sendQueued, 0);
  waiting = on;
  const here = on && (busyRoom === null || busyRoom === room);
  sendButton.replaceChildren(icon(here ? "stop" : "send"));
  sendButton.setAttribute("aria-label", here ? "返事を止める" : "送る");
  sendButton.classList.toggle("stop", here);
  sendButton.disabled = on && !here;
  sendButton.title = on && !here ? `${busyRoom === "group" ? "グループ" : NAMES[busyRoom as Speaker]}の返事を考えています` : "";
}

/** again は、もう一度頼むとき（使う人の発言は、もう記録に出ている）。look は、いま使っているウィンドウを見せて聞くとき */
async function send(to: Room, text: string, photo: string | null = null, files: FileCard[] = [], again = false, look = false, picture: string | null = null) {
  retryable = null;
  lastSent = { to, text, photo, files, filed: again, look };
  // 写真は先に写真のフォルダに置いて、名前で記録する（ブラウザのダミーでは data: の URL のまま）
  let name: string | null = photo;
  if (photo && desktop && !again) {
    try {
      name = await invoke<string>("chat_attach", { data: photo });
    } catch (error) {
      failed(to, push(to, { from: to === "group" ? "nemu" : to, text: error instanceof Error ? error.message : String(error), failed: true }));
      save();
      render();
      return;
    }
  }
  if (!again) {
    if (name) push(to, { from: "user", text: "", photo: name });
    if (files.length > 0) push(to, { from: "user", text: "", files });
    if (text) push(to, { from: "user", text });
  }
  const sent: Sent = { to, text, photo: name, files, filed: true, look };
  // カメラの写真は残さないので、失敗しても、やり直し（画面を見せる形になる）は出さない
  lastSent = picture ? null : sent;
  // 送ったら、読み返していても、いちばん下を見せる
  drawn = null;
  save();
  partial = "";
  busyRoom = to;
  busySpeaker = null;
  showWaiting(true);
  render();
  try {
    if (desktop) {
      // 返事は chat-done のあとに chat_status で受け取る（画面を閉じても届くように）
      const brain = chosenBrain();
      if (picture) await invoke("chat_camera", { brain: brain?.id ?? null, ...chosenSetup(brain), text, picture });
      else if (look) await invoke("chat_look", { brain: brain?.id ?? null, ...chosenSetup(brain), text });
      else await invoke("chat_send", { room: to, brain: brain?.id ?? null, ...chosenSetup(brain), text, photo: name, files: files.map((file) => file.name) });
    } else {
      // ブラウザのダミー：グループでは、ネムとネルカが 1 回ずつ答える
      const speakers: Speaker[] = to === "group" ? (/ネルカ/.test(text) ? ["nelka", "nemu"] : ["nemu", "nelka"]) : [to];
      for (const who of speakers) {
        busySpeaker = who;
        partial = "";
        render();
        let sent = "";
        // ダミーでも、ときどきリアクションを付ける（！や？の入った文に）。本物と同じく、返事を書く前に出す
        if (/[！!？?]/.test(text) && Math.random() < 0.5) react(to, who, who === "nemu" ? "👀" : "👍");
        const reply = await mockReply(text || (name ? "（写真）" : "（ファイル）"), (delta) => onDelta((sent += delta)), who);
        if (reply.text || !reply.stopped) {
          push(to, { from: who, text: reply.text, stopped: reply.stopped });
          lastSent = null;
        }
        if (reply.stopped) break;
      }
      // 操作を頼まれたら（PC の操作は NEMU. が自分で判断して任せる。#187）、少しして「送っていい？」の確認を出す
      if (/送|押|かけ|開い/.test(text)) {
        window.setTimeout(() => {
          mockQuestion = "「送信」を押していい？";
          void showConfirm();
        }, 1500);
      }
    }
  } catch (error) {
    console.error(error);
    failed(to, push(to, { from: to === "group" ? "nemu" : to, text: error instanceof Error ? error.message : String(error), failed: true }));
  } finally {
    if (desktop) {
      await collect();
      // ここまでに失敗と分からなければ、あとから届く別の失敗（任せた作業の報告など）と取り違えないように忘れる
      if (lastSent === sent) lastSent = null;
    } else {
      partial = "";
      busyRoom = null;
      busySpeaker = null;
      showWaiting(false);
      save();
      render();
    }
  }
}

/** 返事が終わったら送る文（queue）。写真とファイルは取っておけないので、文だけ */
let queued: { to: Room; text: string }[] = [];
/** 送らずに戻す文のうち、まだ開いていない部屋の分 */
const returned = new Map<Room, string>();
/** 送る前にアプリを閉じても文が消えないように、取っておいた文を残すところ */
const QUEUED_KEY = "nemu.chat.queued";

function keepQueued() {
  const waitingTexts = [...[...returned].map(([to, text]) => ({ to, text })), ...queued];
  if (waitingTexts.length === 0) localStorage.removeItem(QUEUED_KEY);
  else localStorage.setItem(QUEUED_KEY, JSON.stringify(waitingTexts));
}

/** 前に閉じたとき送っていなかった文を、入力欄に戻す（勝手には送らない） */
function restoreQueued() {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(QUEUED_KEY) ?? "[]");
    if (Array.isArray(saved)) queued = saved.filter((item) => ROOMS.includes(item?.to) && typeof item.text === "string");
  } catch {
    // 壊れていたら、取っておいた文はないものとして始める
  }
  returnQueued();
}

/** 入力欄の文を、返事が終わるまで取っておく */
async function queueInput() {
  const text = input.value.trim();
  if (!text || composing || pending !== null || pendingFiles.length > 0) return;
  const to = room;
  if (desktop && text.length <= 20 && (await invoke<boolean>("chat_refuse", { room: to, text }).catch(() => false))) {
    push(to, { from: "user", text });
    if (input.value.trim() === text) input.value = "";
    drafts.set(to, "");
    fitInput();
    save();
    render();
    return;
  }
  // 聞いているあいだに書き足していたら、ためずに、もう一度送ってもらう
  if (input.value.trim() !== text) return;
  queued.push({ to: room, text });
  keepQueued();
  input.value = "";
  recall.reset();
  if (improved("drafts")) drafts.set(room, "");
  fitInput();
  drawn = null;
  render();
}

/** 返事が終わったので、取っておいた文を 1 つ送る。送ると、その返事が終わったときに次を送る */
function sendQueued() {
  if (waiting || queued.length === 0) return;
  // ファイルを渡している途中なら、終わるのを待つ
  if (submitting) {
    window.setTimeout(sendQueued, 300);
    return;
  }
  const { to, text } = queued.shift()!;
  void send(to, text);
  keepQueued();
}

/** 返事に失敗したら、続けて送っても失敗しやすい。取っておいた文は送らずに、入力欄に戻す（ほかの部屋の分は、その部屋を開いたとき） */
function returnQueued() {
  for (const r of ROOMS) {
    const texts = queued.filter((item) => item.to === r).map((item) => item.text);
    if (texts.length === 0) continue;
    if (r === room) {
      input.value = [...texts, input.value].filter(Boolean).join("\n");
      fitInput();
    } else {
      returned.set(r, [...texts, returned.get(r)].filter(Boolean).join("\n"));
    }
  }
  queued = [];
  if (improved("drafts")) drafts.set(room, input.value);
  keepQueued();
}

/** 取っておいた文の見た目。取り消すと、入力欄が空ならそこに戻す */
function queuedBubble(item: { to: Room; text: string }): HTMLLIElement {
  const li = bubble({ from: "user", text: item.text });
  li.classList.add("is-queued");
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "button is-text is-small";
  cancel.textContent = "送るのをやめる";
  cancel.addEventListener("click", () => {
    queued = queued.filter((other) => other !== item);
    keepQueued();
    if (!input.value) input.value = item.text;
    fitInput();
    render();
    input.focus();
  });
  const note = document.createElement("small");
  note.className = "queued-note";
  note.append("返事が終わったら送ります", cancel);
  li.append(note);
  return li;
}

/** ログインし直せた：ログイン切れで答えられなかった、最後の文を送り直す */
function resendAfterLogin() {
  const last = retryable;
  const text = last ? turns(last.sent.to).find((turn) => turn.id === last.id)?.text : undefined;
  const next = afterLogin(waiting || submitting, text);
  if (next === "wait") window.setTimeout(resendAfterLogin, 300);
  else if (next === "send" && last) void send(last.sent.to, last.sent.text, last.sent.photo, last.sent.files, last.sent.filed, last.sent.look);
}

/** 部屋 to の返事が失敗した。id はその発言。最後に送ったものへの返事なら、もう一度頼めるようにする */
function failed(to: Room, id: string) {
  if (lastSent?.to === to) retryable = { id, sent: lastSent };
  returnQueued();
  lastSent = null;
}

/** 見たものの話の返事を、番号で読む（記録には、番号と決まった文しか入っていない） */
async function readTold() {
  if (desktop) await loadTold(ROOMS.flatMap((r) => turns(r)), (id) => invoke<string | null>("see_told", { id }));
}

/** バックエンドから、届いた返事と、いま考えているかを受け取って出す */
async function collect() {
  const status = await invoke<ChatStatus>("chat_status").catch((error) => {
    console.error(error);
    return { busy: false, room: null, speaker: null, partial: "", done: [], forgot: [], heard: [] } as ChatStatus;
  });
  // 忘れたこと（閉じているあいだに忘れた分も）を先に記録から消す（外部監査⑬）
  if (status.forgot.length > 0) forgetTurns(status.forgot);
  // 声で話しかけられたことばは、返事より先に出す
  for (const heard of status.heard ?? []) {
    const to = ROOMS.includes(heard.room) ? heard.room : "nemu";
    push(to, { from: "user", text: heard.text, heard: heard.id });
    // 声で話しかけたことばも、失敗したらもう一度頼める（前に失敗した文と取り違えない）
    retryable = null;
    lastSent = lastHeard = { to, text: heard.text, photo: null, files: [], filed: true };
  }
  // 声と文字が食い違ったら、その発言に印を付ける
  for (const { id, room: to, voice } of status.misheard ?? []) {
    const said = [...turns(to)].reverse().find((turn) => turn.heard === id);
    if (said) said.misheard = voice;
  }
  for (const answer of status.done) {
    const to = ROOMS.includes(answer.room) ? answer.room : "nemu";
    const from = answer.speaker ?? "nemu";
    if (answer.reaction) react(to, from, answer.reaction);
    // リアクションだけの返事は、発言を足さない
    if (answer.text || answer.failed || answer.stopped || !answer.reaction) {
      const id = push(to, {
        from,
        text: answer.text,
        stopped: answer.stopped,
        failed: answer.failed,
        scene: answer.scene ?? undefined,
        photo: answer.photo ?? undefined,
        seen: answer.seen ?? undefined,
      });
      if (answer.failed) failed(to, id);
      // グループで 1 人でも答えていたら、もう一度は頼まない（同じことに 2 回答えるため）
      else if (lastSent?.to === to && (to === "group" || lastSent === lastHeard)) lastSent = null;
      if (answer.files?.length) push(to, { from, text: "", files: answer.files });
      if (answer.speech && !answer.failed && !answer.stopped) unspoken.answered(id, answer.speech);
    }
  }
  partial = status.busy ? status.partial : "";
  // ルーティンのひとことを考えているあいだ（部屋の知らせがない）は、どの部屋にも「考え中」を出さない
  busyRoom = status.busy ? status.room : null;
  busySpeaker = status.busy ? status.speaker : null;
  showWaiting(status.busy);
  // 受け取った返事を、待たずに記録に残してから読む
  save();
  await readTold();
  render();
}

/** 返事の途中。all はそこまでに届いた全部。本物では、どの部屋のだれの返事かも届く */
function onDelta(all: string, from?: { room: Room; speaker: Speaker; reaction?: string | null }) {
  if (!waiting) return;
  const before = busyRoom;
  let reacted = false;
  if (from) {
    busyRoom = from.room;
    busySpeaker = from.speaker;
    // リアクションは、返事を書き終わるのを待たずに、決まったらすぐ出す
    const target = [...turns(from.room)].reverse().find((turn) => turn.from !== from.speaker && !turn.failed);
    if (from.reaction && !target?.reactions?.some((x) => x.from === from.speaker && x.emoji === from.reaction)) {
      react(from.room, from.speaker, from.reaction);
      reacted = true;
      save();
    }
  }
  partial = all;
  if (!reacted && before === busyRoom && (improved("light-stream") || improved("keep-reading")) && renderLive()) return;
  render();
}

/** いまカードに出している確認の番号 */
let confirmId: number | null = null;

/** 取り消せない操作の前の確認（#164）。待っている質問があれば、カードを出す */
async function showConfirm() {
  const pending = desktop
    ? await invoke<{ id: number; question: string } | null>("ai_confirm_status").catch(() => null)
    : mockQuestion ? { id: 0, question: mockQuestion } : null;
  confirmCard.hidden = !pending;
  confirmText.textContent = pending?.question ?? "";
  // 答えは、いまカードに出している確認の番号に返す（同時に別の確認が来ても取り違えない）
  confirmId = pending?.id ?? null;
  if (!pending) return;
  // 打っている途中の Enter で OK にならないように（confirm-safe）
  if (improved("confirm-safe")) {
    const typing = document.hasFocus() && document.activeElement?.matches("textarea, input:not([type=checkbox], [type=radio])");
    if (!typing) document.querySelector<HTMLButtonElement>("#confirm-cancel")!.focus();
  } else document.querySelector<HTMLButtonElement>("#confirm-ok")!.focus();
}

async function answerConfirm(ok: boolean) {
  // 2 行めからは書き込む中身なので、会話には 1 行めだけ残す
  const question = confirmText.textContent?.split("\n")[0];
  const id = confirmId;
  confirmCard.hidden = true;
  confirmId = null;
  push(room, { from: "user", text: ok ? `OK（${question}）` : `やめて（${question}）` });
  save();
  render();
  if (desktop) {
    if (id !== null) await invoke("ai_confirm", { id, ok }).catch(console.error);
    // ほかにも待っている確認があれば、次のカードを出す
    await showConfirm();
  } else {
    mockQuestion = null;
    push(room, { from: room === "group" ? "nemu" : room, text: ok ? "（ブラウザのダミー）押したよ！" : "（ブラウザのダミー）押さずにやめたよ" });
    save();
    render();
  }
}

/** 考え始めた時刻（thinking-time） */
let thinkingSince = 0;
/** これより長く待ったら、時間を出す（秒） */
const THINKING_SHOWN = 10;
function showThinkingTime() {
  const dots = list.querySelector<HTMLElement>(".message.thinking > p");
  const seconds = Math.floor((performance.now() - thinkingSince) / 1000);
  if (!dots || !waiting || !improved("thinking-time") || seconds < THINKING_SHOWN) return;
  let label = dots.querySelector("small");
  if (!label) {
    label = document.createElement("small");
    // 1 秒ごとに読み上げない
    label.setAttribute("aria-hidden", "true");
    dots.append(label);
  }
  label.textContent = seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}
window.setInterval(showThinkingTime, 1000);

/** 返事の途中で止める */
function stop() {
  if (desktop) void invoke("chat_stop").catch(console.error);
  else mockStop();
}

/** 入力欄の高さを、中の文字に合わせる（5 行まで） */
function fitInput() {
  input.style.height = "auto";
  // scrollHeight は枠線をふくまないので、上下の枠線（1px ずつ）を足す。足さないとスクロールバーが出る
  const height = input.scrollHeight + 2;
  input.style.height = `${Math.min(height, 120)}px`;
  input.style.overflowY = height > 120 ? "auto" : "hidden";
}

const inputFocused = () => document.hasFocus() && document.activeElement === input;
const ime = desktop ? createChatIme((action) => invoke("chat_ime", { action }), inputFocused) : null;
let composing = false;
input.addEventListener("compositionstart", () => {
  composing = true;
  ime?.interact();
});
input.addEventListener("compositionend", () => {
  composing = false;
});
if (ime) {
  input.addEventListener("focus", ime.focus);
  input.addEventListener("blur", ime.cancel);
  window.addEventListener("blur", ime.cancel);
  input.addEventListener("keydown", ime.interact);
  input.addEventListener("input", ime.interact);
}

// マウスで送るときも、入力欄からボタンにフォーカスを移さない。Tab での操作はそのまま。
sendButton.addEventListener("mousedown", (event) => {
  if (event.button === 0 && inputFocused() && !waiting && !composing) event.preventDefault();
});

let submitting = false;
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submitting) return;
  // Enter で送ったとき（ボタンでは送っていない）は、返事を止めずに、終わるまで取っておく（queue）
  if (waiting && improved("queue") && event instanceof SubmitEvent && event.submitter !== sendButton) {
    void queueInput();
    return;
  }
  if (waiting) {
    stop();
    return;
  }
  if (composing) return;
  const draft = input.value;
  const text = draft.trim();
  const photo = pending;
  const files = pendingFiles;
  if (!text && !photo && files.length === 0) return;
  const to = room;
  submitting = true;
  const restore = ime && inputFocused() ? await ime.beforeSend() : undefined;
  submitting = false;
  // IME の応答待ちに編集した下書きを消したり、別の部屋へ送ったりしない。
  if (waiting || composing || room !== to || input.value !== draft || pending !== photo || pendingFiles !== files) return;
  // ファイルを写すあいだは、書き足しも次の送信も待ってもらう。写せなければ、文も添付も残したまま理由を出す
  const cards: FileCard[] = [];
  if (files.length > 0) {
    submitting = input.readOnly = sendButton.disabled = true;
    try {
      for (const file of files) cards.push(await handOver(file));
    } catch (error) {
      pendingProblem = error instanceof Error ? error.message : String(error);
      showAttachment();
      return;
    } finally {
      submitting = input.readOnly = false;
      showWaiting(waiting);
    }
  }
  // ファイルを写すあいだに部屋を替えていたら、入力欄はその部屋の書きかけ（drafts）
  if (room === to || !improved("drafts")) input.value = "";
  recall.reset();
  if (improved("drafts")) drafts.set(to, "");
  pending = null;
  pendingFiles = pendingFiles.filter((file) => !files.includes(file));
  pendingProblem = null;
  showAttachment();
  fitInput();
  if (document.activeElement === sendButton) input.focus();
  void send(to, text, photo, cards);
  void restore?.();
});
/** 書いてあることばと一緒に、いま使っているウィンドウをネムに見せる（決定 095） */
seeNow.addEventListener("click", () => {
  if (waiting || composing || submitting || room !== "nemu") return;
  const text = input.value.trim() || "これ見て";
  input.value = "";
  drafts.set("nemu", "");
  fitInput();
  void send("nemu", text, null, [], false, true);
});
attachButton.addEventListener("click", () => attachFile.click());
attachFile.addEventListener("change", () => {
  const picked = [...(attachFile.files ?? [])];
  attachFile.value = "";
  void attachAll(picked);
});
// 写真やファイルを貼り付けても渡せる。文字も一緒にあれば（Word や Excel からのコピー）、文字のほうを貼る
input.addEventListener("paste", (event) => {
  const picked = [...(event.clipboardData?.files ?? [])];
  if (picked.length === 0 || event.clipboardData?.getData("text/plain")) return;
  event.preventDefault();
  void attachAll(picked);
});
// ファイルをチャットの上に落としても渡せる。ほかの場所に落としたときも、画面がそのファイルに切り替わらないように止める
const chatPane = form.closest<HTMLElement>("main")!;
const carriesFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;
const overChat = (event: DragEvent) => event.target instanceof Node && chatPane.contains(event.target);
document.addEventListener("dragover", (event) => {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  event.dataTransfer!.dropEffect = overChat(event) ? "copy" : "none";
  form.classList.toggle("is-dropping", overChat(event));
});
document.addEventListener("dragleave", (event) => {
  if (!event.relatedTarget) form.classList.remove("is-dropping");
});
document.addEventListener("drop", (event) => {
  form.classList.remove("is-dropping");
  if (!carriesFiles(event)) return;
  event.preventDefault();
  if (overChat(event)) void attachAll([...event.dataTransfer!.files]);
});
input.addEventListener("input", fitInput);
// 打っているあいだは、ネムが自分から動いたりつぶやいたりしない（will.ts）。知らせるのは時刻だけ
let typingToldAt = 0;
input.addEventListener("input", () => {
  if (Date.now() - typingToldAt < 3000) return;
  typingToldAt = Date.now();
  localStorage.setItem(CHAT_TYPING_KEY, String(typingToldAt));
});
input.addEventListener("input", () => {
  if (improved("drafts")) drafts.set(room, input.value);
});
document.querySelector("#confirm-ok")!.addEventListener("click", () => void answerConfirm(true));
document.querySelector("#confirm-cancel")!.addEventListener("click", () => void answerConfirm(false));
modelButton.addEventListener("click", () => openMenu(modelMenu.hidden));
jumpButton.addEventListener("click", () => (list.scrollTop = list.scrollHeight));
list.addEventListener("scroll", () => {
  if (improved("keep-reading")) jumpButton.hidden = atBottom();
});
// リアクションの一覧は、ピルの位置に置いているので、発言が動いたら閉じる
list.addEventListener("scroll", closeReactionCard);
window.addEventListener("resize", closeReactionCard);
setupChatKeys(list, (index) => {
  if (ROOMS[index] === room) return;
  openRoom(ROOMS[index]);
  input.focus();
});
// メニューの外を押すか Esc で閉じる
document.addEventListener("pointerdown", (event) => {
  if (reactionCard && !(event.target instanceof Node && (reactionCard.contains(event.target) || reactionAnchor?.contains(event.target)))) {
    closeReactionCard();
  }
  if (!modelMenu.hidden && !(event.target instanceof Node && modelButton.parentElement!.contains(event.target))) {
    openMenu(false);
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && reactionCard) {
    const pill = reactionAnchor;
    closeReactionCard();
    pill?.focus();
    return;
  }
  if (event.key === "Escape" && !modelMenu.hidden) {
    openMenu(false);
    modelButton.focus();
    return;
  }
  // 日本語の変換を消す Esc では止めない。ほかの部屋・設定を見ているときも止めない
  if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented && waiting && busyRoom === room && list.offsetParent && improved("esc-stop")) stop();
});
input.addEventListener("keydown", (event) => {
  // Enter で送る。Shift+Enter で改行。日本語入力の変換を決める Enter では送らない
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    form.requestSubmit();
  }
  if ((event.key === "ArrowUp" || event.key === "ArrowDown") && !event.shiftKey && !event.isComposing && improved("recall")) {
    // 確認カードの答えは、送った文ではないので出さない
    const sent = turns().filter((turn) => turn.from === "user" && turn.text && !/^(OK|やめて)（.*）$/s.test(turn.text)).map((turn) => turn.text);
    const text = recall.move(sent, input.value, event.key === "ArrowUp" ? 1 : -1);
    if (text === null) return;
    event.preventDefault();
    input.value = text;
    input.dispatchEvent(new Event("input"));
  }
});

/**
 * NEMU. が忘れたこと（chat/ の forgot。chat_status の forgot で届く）を、チャットの記録からも消す（外部監査⑬）。
 * そのことばをふくむやりとりを消し、忘れたことと、会話の流れを新しくしたことを 1 行残す
 */
function forgetTurns(words: string[]) {
  dropTold(words);
  let gone = 0;
  for (const r of ROOMS) {
    const kept = turns(r).filter((turn) => !words.some((word) => turn.text.includes(word) || turn.misheard?.includes(word) || turn.files?.some((file) => file.path.includes(word) || file.name.includes(word))));
    gone += turns(r).length - kept.length;
    histories.set(r, kept);
  }
  push(room, {
    from: room === "group" ? "nemu" : room,
    text: `（忘れたよ。${gone > 0 ? `チャットの記録から ${gone} 件消して、` : ""}話の流れも新しくしたよ）`,
  });
  save();
  render();
}

/** チャットの記録（全部の部屋）と NEMU. の記憶を消す（設定画面のボタン）。消せなかったらエラーを投げる */
export async function clearChat() {
  if (desktop) await invoke("chat_forget");
  dropTold();
  for (const r of ROOMS) histories.set(r, []);
  unread.clear();
  drafts.clear();
  queued = [];
  returned.clear();
  keepQueued();
  retryable = lastSent = null;
  save();
  render();
}

export async function setupChat() {
  openRoom(room);
  restoreQueued();
  watchImprovements(() => {
    // 切っているあいだは使わないだけで、残した書きかけは消さない（オン・オフをくり返して見比べるため）
    if (improved("drafts")) {
      if (input.value) drafts.set(room, input.value);
      else input.value = drafts.get(room);
      fitInput();
    }
    render();
  });
  if (desktop) {
    await listen<{ all: string; room: Room; speaker: Speaker; reaction: string | null }>("chat-delta", (event) =>
      onDelta(event.payload.all, { room: event.payload.room, speaker: event.payload.speaker, reaction: event.payload.reaction }),
    );
    await listen("chat-done", () => void collect());
    await listen<Skipped>("voice-skipped", (event) => {
      unspoken.skipped(event.payload);
      render();
    });
    // 声で話している途中の、聞こえたことば。話し終わると、使う人の発言になる
    await watchHeardWords(document.querySelector<HTMLElement>("#chat-heard")!, 0);
    await listen("ai-confirm", () => void showConfirm());
    // デスクトップ通知を押した（#621、src-tauri/src/notify.rs）：その部屋を開く
    await listen<Room>("chat-open-room", (event) => {
      if (ROOMS.includes(event.payload)) openRoom(event.payload);
    });
    // ほかの PC の発言が同期で届いた
    await listen("chat-history", () => {
      if (fileReady) void saveToFile();
    });
    await loadFromFile();
    await showConfirm();
    await setupTasks();
    await setupLogin(resendAfterLogin);
    // 閉じているあいだに届いた返事と、考えている途中なら、その続き
    await collect();
  } else {
    render();
  }
  input.focus();
  brains = desktop ? await invoke<BrainInfo[]>("chat_brains").catch(() => []) : mockBrains();
  showBrains();
}
