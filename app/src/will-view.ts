// 「気づいたことへの反応」（heed.ts、決定 098）の設定と、最近気づいたことも、ここで見せる。
// 設定の「ネムの意思」：意思が出る多さと、いまの気分・いま思っていること・最近したかったこと・浮かんだ記憶・まだできないこと。中身は src-tauri/src/will/。
// デバッグの「意思を試す」は、選んだ意思の種類を localStorage に書き、NEMU. のウィンドウ（will.ts）が受け取る。
// ブラウザで開いたとき（npm run dev）は、見本を見せる。
import { invoke, isTauri } from "@tauri-apps/api/core";
import { element, facts } from "./persona-view";
import { HEED_BEFORE, HEED_MUSIC_KEY, HEED_SOUND_KEY, HEED_TOUCH_KEY, HEED_WORK_KEY, heeds } from "./heed";
import { HUM_KEY, readHumOn } from "./hum";
import { readWillLevel, WILL_KEY, WILL_TRY_KEY } from "./will";

type Past = { at: string; words: string; why: string; cause?: string; outcome: "doing" | "done" | "stopped" | "never" | "dropped" | "notYet" | "thought" };
type Memory = { at: string; text: string; when: string };
type View = { mood: [string, string | null]; ways: [string, string][]; unaware: [string, string][]; grown: [string, string][]; needs: [string, number][]; heeded: [string, string, string, string][]; recent: Past[]; thoughts: Past[]; memories: Memory[]; notYet: [string, number][]; kinds: [string, string][] };

const OUTCOMES: Record<Past["outcome"], string> = {
  doing: "しているところ",
  done: "した",
  stopped: "途中で止まった",
  never: "できなかった",
  dropped: "やめた",
  notYet: "まだできない",
  thought: "思っただけ",
};
/** 画面を見ているあいだに、読み直す間隔（ミリ秒） */
const REFRESH = 5000;
/** 「ネムも気づいていないこと」に並べる、理由のずれの数 */
const SLIPS = 5;

const MOCK: View = {
  mood: ["機嫌がいい", "今日のガチャがよかったから"],
  ways: [["夜がふけるほど", "作りたくなる"], ["機嫌がいいと", "体が先に動く"]],
  unaware: [["負けたあとは", "そのことから目をそらす"], ["夜は", "ショートを見る"], ["「のびをする」のあとは", "歩いて見てまわる"]],
  grown: [["2026-12-20T04:10:00", "踊るのが、好きになってきた"], ["2026-12-08T04:05:00", "夜は、ついショートを見る"], ["2026-11-30T04:20:00", "前は、レスバするのが好きだった"]],
  needs: [["体を動かしたい", 0.7], ["刺激がほしい", 0.55], ["眠い", 0.4], ["おなかがすいた", 0.35]],
  heeded: [["2026-12-26T21:22:00", "曲", "小さく乗った", "いい感じだったから"], ["2026-12-26T21:18:00", "曲", "気にしなかった", "ほかのことをしていたから"], ["2026-12-26T20:40:00", "通話", "黙ってそばにいた", "じゃましたくなかったから"]],
  recent: [
    { at: "2026-12-26T21:21:00", words: "踊ろうかな。だれも見てないし", why: "刺激がほしかったから", outcome: "done" },
    { at: "2026-12-26T21:12:00", words: "おなかすいた。Uber 頼みたい", why: "おなかがすいたから", outcome: "notYet" },
    { at: "2026-12-26T21:03:00", words: "あっち、見てこようかな", why: "まわりが気になったから", outcome: "stopped" },
  ],
  thoughts: [
    { at: "2026-12-26T21:24:00", words: "あのバグ、直そうかな", why: "なにか作りたかったから。夜だし", outcome: "thought" },
    { at: "2026-12-26T21:23:00", words: "なんか見に行きたい。いま調子いい", why: "まわりが気になったから。気分いいし", outcome: "thought" },
    { at: "2026-12-26T21:22:00", words: "ショート見たい", why: "なんとなく", cause: "負けたあとは、そのことから目をそらす", outcome: "thought" },
  ],
  memories: [
    { at: "2026-12-26T21:18:00", text: "だれも取りに来なかったかぎ", when: "昔のこと" },
    { at: "2026-12-26T20:30:00", text: "ドリームリンクの 10 連で爆死", when: "昨日" },
  ],
  notYet: [["なにか食べる", 4], ["コードを書く", 3], ["ゲームをする", 1]],
  kinds: [["stretch", "のびをする"], ["walk", "歩いて見てまわる"], ["sit", "座る"], ["dance", "踊る"], ["nap", "うとうとする"], ["eat", "なにか食べる"]],
};

/** 足りなさ（0〜1）を、言葉にする */
export function needWord(lack: number): string {
  if (lack >= 0.68) return "とても";
  if (lack >= 0.5) return "けっこう";
  return lack >= 0.25 ? "少し" : "いまはない";
}

function time(at: string) {
  const d = new Date(at);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** 文と、その下の小さい説明の一覧。1 つもなければ `empty` */
function list(rows: [string, string][], empty: string) {
  if (rows.length === 0) return element("p", "memory-empty", empty);
  const all = element("ul", "memory-notes");
  for (const [text, small] of rows) {
    const row = element("li");
    row.append(element("span", "memory-text", text), element("small", "", small));
    all.append(row);
  }
  return all;
}

export function setupWillView() {
  const level = document.querySelector<HTMLSelectElement>("#will-level")!;
  const thoughts = document.querySelector<HTMLElement>("#will-thoughts")!;
  const openLog = document.querySelector<HTMLButtonElement>("#will-log")!;
  const logError = document.querySelector<HTMLElement>("#will-log-error")!;
  const recent = document.querySelector<HTMLElement>("#will-recent")!;
  const memories = document.querySelector<HTMLElement>("#will-memories")!;
  const mood = document.querySelector<HTMLElement>("#will-mood")!;
  const grown = document.querySelector<HTMLElement>("#will-grown")!;
  const state = document.querySelector<HTMLElement>("#will-state")!;
  const slipList = document.querySelector<HTMLElement>("#will-slips")!;
  const hidden = document.querySelector<HTMLElement>("#will-hidden")!;
  const tries = document.querySelector<HTMLElement>("#will-tries")!;

  const showLevel = () => (level.value = readWillLevel(localStorage.getItem(WILL_KEY)));
  showLevel();
  window.addEventListener("storage", (event) => {
    if (event.key === WILL_KEY || event.key === null) showLevel();
    if (event.key === HEED_MUSIC_KEY || event.key === HEED_SOUND_KEY || event.key === HEED_TOUCH_KEY || event.key === HEED_WORK_KEY || event.key === null) showHeeds();
  });
  const hum = document.querySelector<HTMLInputElement>("#will-hum")!;
  const showHum = () => (hum.checked = readHumOn(localStorage.getItem(HUM_KEY)));
  showHum();
  window.addEventListener("storage", (event) => {
    if (event.key === HUM_KEY || event.key === null) showHum();
  });
  hum.addEventListener("change", () => localStorage.setItem(HUM_KEY, hum.checked ? "on" : "off"));
  level.addEventListener("change", () => localStorage.setItem(WILL_KEY, level.value));

  const kinds: [HTMLSelectElement, string][] = [
    [document.querySelector<HTMLSelectElement>("#heed-music")!, HEED_MUSIC_KEY],
    [document.querySelector<HTMLSelectElement>("#heed-sound")!, HEED_SOUND_KEY],
    [document.querySelector<HTMLSelectElement>("#heed-touch")!, HEED_TOUCH_KEY],
    [document.querySelector<HTMLSelectElement>("#heed-work")!, HEED_WORK_KEY],
  ];
  const heeded = document.querySelector<HTMLElement>("#heed-recent")!;
  const showHeeds = () => {
    for (const [select, key] of kinds) select.value = heeds(localStorage.getItem(key)) ? "decide" : HEED_BEFORE;
  };
  showHeeds();
  for (const [select, key] of kinds) select.addEventListener("change", () => localStorage.setItem(key, select.value));

  openLog.addEventListener("click", async () => {
    logError.textContent = "";
    await invoke("will_log_open").catch((error) => (logError.textContent = String(error)));
  });

  let shown = "";
  async function render() {
    if (document.hidden) return;
    const view = isTauri() ? await invoke<View | null>("will_view").catch(() => null) : MOCK;
    const text = JSON.stringify(view);
    if (!view || text === shown) return;
    shown = text;
    mood.replaceChildren(list([[view.mood[0], view.mood[1] ?? ""]], ""));
    thoughts.replaceChildren(list(view.thoughts.map((w) => [w.words, `${time(w.at)}・${w.why}`]), "もうすぐ何か思います。"));
    heeded.replaceChildren(list(view.heeded.map(([at, what, react, why]) => [`${what}：${react}`, `${time(at)}・${why}`]), "まだありません。曲や通話に気づいたり、触られたりすると増えます。"));
    recent.replaceChildren(list(view.recent.map((w) => [w.words, `${time(w.at)}・${OUTCOMES[w.outcome]}・${w.why}`]), "まだありません。ネムがデスクトップにいるあいだに、少しずつ増えます。"));
    memories.replaceChildren(list(view.memories.map((m) => [m.text, `${time(m.at)}・${m.when}`]), "まだありません。きっかけがあると、昔のことや最近のことを思い出します。"));
    grown.replaceChildren(list(view.grown.map(([at, text]) => [text, `${new Date(at).getMonth() + 1} 月 ${new Date(at).getDate()} 日に気づいた`]), "まだありません。何週間か続いた好みや習慣に、ネムが自分で気づくと増えます。"));
    state.replaceChildren(
      facts("いまの気持ち", view.needs.map(([name, lack]) => [name, needWord(lack)])),
      facts("こういうときは、こうする", view.ways.length ? view.ways : [["いまはありません", ""]]),
      facts("したいのに、まだできないこと", view.notYet.length ? view.notYet.map(([name, n]) => [name, `${n} 回`]) : [["いまはありません", ""]]),
    );
    const slips = [...view.recent, ...view.thoughts].filter((w) => w.cause).sort((a, b) => b.at.localeCompare(a.at)).slice(0, SLIPS);
    hidden.replaceChildren(facts("こういうときは、ついこうする", view.unaware.length ? view.unaware : [["いまはありません", ""]]));
    slipList.replaceChildren(
      list(slips.map((w) => [w.words, `${time(w.at)}・ネムが言う理由：${w.why}・本当は：${w.cause}`]), "最近は、言ったとおりの理由で動いています。"),
    );
    if (tries.childElementCount !== view.kinds.length) {
      tries.replaceChildren(
        ...view.kinds.map(([id, name]) => {
          const made = element("button", "button is-tonal", name);
          made.type = "button";
          // 同じ種類を続けて押しても storage のイベントが届くように、時刻を付ける
          made.addEventListener("click", () => localStorage.setItem(WILL_TRY_KEY, `${id}@${Date.now()}`));
          return made;
        }),
      );
    }
  }
  void render();
  window.setInterval(() => void render(), REFRESH);
  document.addEventListener("visibilitychange", () => void render());
}
