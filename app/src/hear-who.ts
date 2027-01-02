// 設定の「声」のタブの「声の聞き分け」（NEMU-Lab #285、決定 082〜084・089・090）。登録・点数・記録は、バックエンド（hear/who.rs）
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { formatSize } from "./pc-care-view";

export type WhoLabel = "me" | "aside" | "friend" | "game" | "tv" | "phone" | "other" | "none";
export type WhoPart = "talk" | "before" | "after";
type Did = "sent" | "dropped" | "ignored" | "stopped" | "went-on" | "local";
/** いちばん低い・真ん中・いちばん高い */
type Spread = [number, number, number];
type Group = { labels: WhoLabel[]; part: WhoPart; count: number; voice: Spread | null; reacted: number; right: number; missed: number; wrong: number; slips: number; letters: number };
type Why = "off" | "called" | "going-on" | "asking" | "other-voice" | "unsure-voice" | "not-for-nemu" | "no-words" | "crowd";
/** 答えるかを決める境（hear/gate.rs の Limits） */
export type WhoLimits = { voice_on: boolean; hail_on: boolean; words_on: boolean; voice: number; words: number; keep_words: boolean; keep_dropped: boolean; feel_on: boolean; send_voice: boolean; fill_on: boolean };
type Check = "right" | "missed" | "wrong";
/** 声の調子の印 */
export type WhoMood = "usual" | "lively" | "tired" | "irritated" | "laugh-only" | "laugh-talk" | "singing" | "laughing";
/** 表情と話し方に使った、はっきり分かった調子（hear/feel.rs） */
type WhoFeel = "laughing" | "singing" | "lively" | "quiet";
/** 話・笑い・歌の見立て（hear/kind.rs）と、見分けるモデル */
type WhoKind = "talk" | "laugh" | "song";
/** 調子の印と見立てを比べたまとめ（hear/who.rs の KindGroup） */
type KindGroup = { whose: "mine" | "others" | "unsure"; marked: WhoKind[]; seen: number[]; agreed: number };
type KindModel = { ready: boolean; size: number; fetching: boolean; error: string | null };
/** 大きさ（dB）・高さ（Hz）・抑揚（半音）・速さ（1 秒の字数）。差は、高さだけ半音 */
type Tone = (number | null)[];
type Heard = { tone: Tone; apart: Tone };
type MoodGroup = { moods: WhoMood[]; count: number; counts: number[]; tone: (Spread | null)[]; apart: (Spread | null)[] };
type Row = { at: string; part: WhoPart; label: WhoLabel; also?: WhoLabel[]; said?: string; again?: string; differs: boolean | null; meant?: string; check: Check | null; slips: [number, number] | null; voice: number | null; seconds: number; pc: boolean; reading: boolean; did: Did; why?: Why; points?: number; call: boolean; mood?: WhoMood; mood_also?: WhoMood[]; heard: Heard | null; kinds?: { talk: number; laugh: number; song: number }; kind: WhoKind | null; felt?: WhoFeel };
export type WhoState = {
  ready: boolean; size: number; got: number; phase: "idle" | "fetching" | "recording" | "making"; seconds: number | null;
  registered: string | null; error: string | null; limits: WhoLimits; send_refused: boolean; call: boolean; label: WhoLabel; label_left: number | null; total: number; kept: boolean; words_kept: boolean; groups: Group[]; againsts: Againsts; usual: Tone; moods: MoodGroup[]; lacking: number; kind_groups: KindGroup[]; kind_model: KindModel; recent: Row[]; ms: number | null;
};

const LABEL_IDS = ["none", "me", "aside", "friend", "game", "phone", "tv", "other"] as const;
export const LABELS: Record<WhoLabel, string> = {
  me: "自分：NEMU. に話した", aside: "自分：NEMU. のほかに話した", friend: "通話の友達", game: "PC のゲーム・動画", phone: "スマホなど、別の機器の動画", tv: "テレビ", other: "ほかの人", none: "印なし",
};
const PARTS: Record<WhoPart, string> = { talk: "話の区切り", before: "声を休める前", after: "声を休めたあと" };
/** 1 行ごとのボタンに出す、短い名前 */
const SHORT: [WhoLabel, string][] = [["me", "NEMU. に話した"], ["aside", "ほかに話した"], ["friend", "友達"], ["game", "ゲーム・動画"], ["phone", "別の機器"], ["tv", "テレビ"], ["other", "ほかの人"]];
const MOODS: [WhoMood, string][] = [["usual", "ふだんどおり"], ["lively", "元気"], ["tired", "疲れている"], ["irritated", "いらいら"], ["laugh-only", "笑い声だけ"], ["laugh-talk", "笑いながら話す"], ["singing", "歌っている"], ["laughing", "笑っている（前の印）"]];
const WHOSE: Record<KindGroup["whose"], string> = { mine: "あなたの声", others: "ほかの声", unsure: "分からない・混ざった声" };
const KINDS: [WhoKind, string][] = [["talk", "話"], ["laugh", "笑い"], ["song", "歌"]];
/** 声の調子の数：名前・単位・小数の桁・差の単位（1 つめと 2 つめの単位が違うのは、高さだけ） */
const TONES = [["大きさ", "dB", 1, "dB"], ["高さ", "Hz", 0, "半音"], ["抑揚", "半音", 1, "半音"], ["速さ", "字/秒", 1, "字/秒"]] as const;
const FEELS: Record<WhoFeel, string> = { laughing: "笑っている", singing: "歌っている", lively: "ふだんより弾んでいる", quiet: "ふだんより静か" };
const CHECKS: Record<Check, string> = { right: "合っていた", missed: "答えそこねた", wrong: "よけいに答えた" };
const DIDS: Record<Did, string> = { sent: "送った", dropped: "ことばがなかった", ignored: "流した", stopped: "読み上げを止めた", "went-on": "読み上げを続けた", local: "AI に送らず返した" };

const WHYS: Record<Why, string> = {
  off: "", called: "名前を呼んだ", "going-on": "会話の続き", asking: "頼み・質問・あいさつ", "other-voice": "登録した声と違う", "unsure-voice": "だれの声か、はっきりしない", "not-for-nemu": "話しかけたことばではなさそう", "no-words": "", crowd: "まわりに人がいるので、名前を呼んだときだけ",
};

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

/** いま、どう聞き分けているか */
export function limitsNote(state: Pick<WhoState, "limits" | "registered" | "call">): string {
  const { voice_on, words_on } = state.limits;
  return [
    voice_on && !state.registered ? "声を登録するまでは、だれの声かは見分けません。" : "",
    words_on ? (state.call ? "いまは、ほかのアプリがマイクを使っているので、通話中とみています。名前を呼ぶか、NEMU. との会話の続きのときだけ答えます。" : "いまは、通話していないとみています。") : "",
  ].filter(Boolean).join(" ");
}

/** 誤りの割合。正しい文より余分なことばが多いと、100% を超える */
const share = (slips: number, letters: number) => (letters ? `${Math.round((slips / letters) * 100)}%` : "—");
const names = (labels: WhoLabel[]) => labels.map((label) => LABELS[label]).join("＋");

/** 印ごとの点数の表の中身 */
export function groupRows(groups: Group[]): string[][] {
  return groups.map((g) => {
    const checked = g.right + g.missed + g.wrong;
    return [names(g.labels), PARTS[g.part], `${g.count} 回のうち ${g.reacted} 回`, checked ? `${checked} 回のうち ${g.right} 回` : "—", share(g.slips, g.letters), spread(g.voice)];
  });
}

/** 印を付けた記録の成績。声が 1 つのものと、混ざったものを分ける */
export function checkNote(groups: Group[]): string {
  const line = (name: string, some: Group[]) => {
    const sum = (key: "right" | "missed" | "wrong") => some.reduce((all, g) => all + g[key], 0);
    const [right, missed, wrong] = [sum("right"), sum("missed"), sum("wrong")];
    const all = right + missed + wrong;
    return all ? `${name}：${all} 件のうち、合っていた ${right}・答えそこねた ${missed}・よけいに答えた ${wrong}。` : "";
  };
  return [line("声が 1 つ", groups.filter((g) => g.labels.length < 2)), line("混ざっている", groups.filter((g) => g.labels.length > 1))].filter(Boolean).join(" ");
}

/** 記録 1 つの、NEMU. の動き */
export const didText = (row: Pick<Row, "did" | "why">) => (row.why && WHYS[row.why] ? `${DIDS[row.did]}（${WHYS[row.why]}）` : DIDS[row.did]);

/** 記録 1 つの、数とまわりのようす */
export function rowNote(r: Row): string {
  const around = [r.reading ? "読み上げ中" : "", r.pc ? "PC の音あり" : "", r.call ? "通話中" : "", r.felt ? `「${FEELS[r.felt]}」とみた` : ""];
  return [PARTS[r.part], `声の点数 ${score(r.voice)}`, `ことばの点数 ${score(r.points ?? null)}`, `${r.seconds.toFixed(1)} 秒`, ...around].filter(Boolean).join("・");
}

/** 真ん中の半分の範囲を出す、いちばん少ない件数。これより少ないと、離れた 1 件が範囲を広げる */
const ENOUGH_RANGE = 5;

const signed = (value: number) => {
  const text = Math.abs(value).toFixed(1);
  return text === "0.0" ? "±0.0" : `${value > 0 ? "＋" : "−"}${text}`;
};
const plain = (value: number, digits: number) => value.toFixed(digits).replace("-", "−");

/** 記録 1 つの、声の調子と、ふだんとの差 */
export function toneNote(heard: Heard | null): string {
  if (!heard) return "";
  const parts = TONES.map(([name, unit, digits, apartUnit], i) => {
    const [value, apart] = [heard.tone[i], heard.apart[i]];
    if (value === null) return `${name} —`;
    return `${name} ${plain(value, digits)} ${unit}${apart === null ? "" : `（ふだんとの差 ${signed(apart)} ${apartUnit}）`}`;
  });
  return `声の調子：${parts.join("・")}`;
}

/** 調子の印ごとの表の中身。ふだんとの差（真ん中と、真ん中の半分の範囲）。次の行に、測ったままの真ん中の値・差を出せた件数 */
export function moodRows(groups: MoodGroup[]): string[][] {
  return groups.map((g) => [
    MOODS.filter(([mood]) => g.moods.includes(mood)).map(([, name]) => name).join("＋"),
    `${g.count} 件`,
    ...TONES.map(([, unit, digits, apartUnit], i) => {
      const [value, apart, count] = [g.tone[i], g.apart[i], g.counts[i]];
      if (!value) return "—";
      const range = apart && count >= ENOUGH_RANGE ? `（${signed(apart[0])}〜${signed(apart[2])}）` : "";
      return `${apart ? `${signed(apart[1])} ${apartUnit}${range}` : "差はまだ出せない"}\n${plain(value[1], digits)} ${unit}${apart ? `・${count} 件` : ""}`;
    }),
  ]);
}

/** 調子の印と見立てを比べた表の中身 */
export function kindRows(groups: KindGroup[]): string[][] {
  return groups.map(({ whose, marked, seen, agreed }) => [
    WHOSE[whose],
    KINDS.filter(([kind]) => marked.includes(kind)).map(([, name]) => name).join("＋"),
    KINDS.map(([, name], i) => (seen[i] ? `${name} ${seen[i]}` : "")).filter(Boolean).join("・"),
    agreeText(agreed, seen.reduce((sum, count) => sum + count, 0)),
  ]);
}

const agreeText = (agreed: number, all: number) => `${all} 件のうち ${agreed} 件（${share(agreed, all)}）`;

/** 記録 1 つの、話・笑い・歌の見立て */
export function kindNote(row: Pick<Row, "kind" | "kinds">): string {
  const { kind, kinds } = row;
  if (!kind || !kinds) return "";
  return `見立て：${KINDS.find(([id]) => id === kind)![1]}（${KINDS.map(([id, name]) => `${name} ${score(kinds[id])}`).join("・")}）`;
}

/** 「用意する」を出すか。あるのに使えなかったときも、取り直せるように出す */
export const needsKinds = (model: KindModel) => !model.fetching && (!model.ready || model.error !== null);

/** 調子の印を付けられるか。だれの声でも、見立てが合っていたかを確かめられるように、話の区切りならいつも付けられる */
export const canMood = (row: Pick<Row, "part">) => row.part === "talk";

/** 調子の印はあるのに、だれの声か分からず、調子の表に入れていない記録の案内 */
export const mineNote = (row: Pick<Row, "mood" | "label" | "heard">) =>
  (row.mood && row.label === "none" && !row.heard ? "だれの声か分からないので、調子の表には入れていません。あなたの声なら、「NEMU. に話した」か「ほかに話した」も押すと、測れた数だけ入ります。" : "");

/** 話・笑い・歌を見分けるモデルの、いまの状態 */
export function kindModelNote(model: KindModel): string {
  if (model.fetching) return "話・笑い・歌を見分けるモデルを取っています…";
  if (model.error) return `いまは使えません。（${model.error}）`;
  return model.ready ? "用意してあります。これからの記録に、見立てが付きます。" : "";
}

/** ふだんの値を出せるか */
export const usualNote = (lacking: number, usual: Tone) =>
  (lacking > 0 ? `ふだんとの差は、あなたの声と分かった記録があと ${lacking} 件たまると出ます。声の高さを測れなかった記録と、「ふだんどおり」のほかの調子の印を付けた記録は数えません。` : `いまの${toneNote({ tone: usual, apart: [null, null, null, null] }).replace("声の調子", "ふだん")}`);

/** 聞き取りの正確さ */
export function slipNote(row: Pick<Row, "slips">): string {
  if (!row.slips) return "";
  const [slips, letters] = row.slips;
  return slips ? `${letters} 字のうち ${slips} 字違う（${share(slips, letters)}）` : "聞き取りは合っています";
}

/** 2 回の文字起こしが食い違った記録・同じだった記録の [数, 聞き違いのあった数] */
type Againsts = [[number, number], [number, number]];

/** もう 1 回の文字起こしの食い違いが、聞き違いの目印になりそうか。正しい文を入れた記録がなければ空 */
export function againstNote(againsts: Againsts): string {
  const [differing, same] = againsts;
  if (!differing[0] && !same[0]) return "";
  const of = ([count, wrong]: [number, number]) => (count ? `${count} 件のうち聞き違い ${wrong} 件（${share(wrong, count)}）` : "0 件");
  return `もう 1 回の聞き取りと食い違った記録：${of(differing)}。同じだった記録：${of(same)}。`;
}

/** 印のボタンを押したあとの印。混ざっているときだけ、2 つ以上選べる。押してある印をもう一度押すと、外れる */
export function pressed<T>(labels: T[], label: T, mixed: boolean): T[] {
  if (labels.includes(label)) return labels.filter((one) => one !== label);
  return mixed ? [...labels, label] : [label];
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = "") => Object.assign(document.createElement(tag), { className, textContent: text });
const keyOf = (row: Pick<Row, "at" | "part">) => `${row.at} ${row.part}`;
const labelsOf = (row: Row): WhoLabel[] => (row.label === "none" ? [] : [row.label, ...(row.also ?? [])]);

const moodsOf = (row: Row): WhoMood[] => (row.mood ? [row.mood, ...(row.mood_also ?? [])] : []);

/** 新しい記録の 1 つ。作り直さずに中身だけを直す（入れている途中の文と、押しているボタンを消さない） */
type Change = { labels?: WhoLabel[]; moods?: WhoMood[]; meant?: string };
function recordItem(first: Row, send: (row: Row, change: Change) => Promise<string>) {
  let row = first;
  /** 保存できなかったわけ。次に保存できるまで、入れた文を消さない */
  let trouble = "";
  /** 笑い方を分ける前の印が、付いていたか */
  let older = false;
  // 続けて押しても前の印が消えないように、手元の記録を先に直す
  const save = (now: Row, change: Change) => {
    trouble = "";
    const [label = "none", ...also] = change.labels ?? labelsOf(now);
    const [mood, ...mood_also] = change.moods ?? moodsOf(now);
    update({ ...now, label, also, mood, mood_also, meant: change.meant ?? now.meant });
    void send(now, change).then((why) => {
      trouble = why;
      if (why) slips.textContent = why;
    });
  };
  const item = make("li", "who-record");
  const when = time(row.at);
  const said = make("p", "who-said");
  const did = make("span", "row-note");
  const check = make("span", "chip");
  const head = make("div", "who-head");
  head.append(did, check);
  const buttons = SHORT.map(([label, name]) => {
    const button = Object.assign(make("button", "button is-text", name), { type: "button" as const });
    button.addEventListener("click", () => save(row, { labels: pressed(labelsOf(row), label, mixed.checked) }));
    return { label, button };
  });
  const mixed = Object.assign(make("input", ""), { type: "checkbox" });
  const mixedLabel = make("label", "who-mixed");
  mixedLabel.append(mixed, "混ざっている（2 つ以上選ぶ）");
  mixed.addEventListener("change", () => {
    // 1 つに戻すときは、はじめの印だけを残す
    if (!mixed.checked && labelsOf(row).length > 1) save(row, { labels: labelsOf(row).slice(0, 1) });
  });
  const marks = make("div", "who-marks");
  marks.setAttribute("role", "group");
  marks.setAttribute("aria-label", `${when} はだれの声か`);
  marks.append(...buttons.map(({ button }) => button), mixedLabel);
  const moods = make("div", "who-marks");
  moods.setAttribute("role", "group");
  moods.setAttribute("aria-label", `${when} の声の調子`);
  const moodButtons = MOODS.map(([mood, name]) => {
    const button = Object.assign(make("button", "button is-text", name), { type: "button" as const });
    button.addEventListener("click", () => save(row, { moods: pressed(moodsOf(row), mood, true) }));
    return { mood, button };
  });
  moods.append(make("span", "row-note", "声の調子（途中で変わったら 2 つ以上）"), ...moodButtons.map(({ button }) => button));
  const meant = Object.assign(make("input", "input"), { type: "text", maxLength: 1000, placeholder: "正しい文" });
  meant.setAttribute("aria-label", `${when} の正しい文`);
  const same = Object.assign(make("button", "button is-tonal", "聞き取りは合っている"), { type: "button" as const });
  const slips = make("span", "row-note");
  const words = make("div", "who-meant");
  words.append(meant, same, slips);
  const again = make("p", "row-note");
  const keep = () => {
    if (meant.value.trim() !== (row.meant ?? "")) save(row, { meant: meant.value.trim() });
  };
  meant.addEventListener("change", keep);
  meant.addEventListener("keydown", (event) => {
    // 変換を決める Enter では、保存しない
    if (event.key === "Enter" && !event.isComposing) keep();
  });
  same.addEventListener("click", () => {
    meant.value = row.said ?? "";
    save(row, { meant: meant.value });
  });
  const numbers = make("p", "row-note");
  const tone = make("p", "row-note");
  const kind = make("p", "row-note");
  const mine = make("p", "row-note");
  item.append(said, again, head, marks, moods, mine, words, numbers, kind, tone);
  const update = (next: Row) => {
    row = next;
    said.textContent = row.said ? `「${row.said}」` : row.said === "" ? "ことばを聞き取れなかった" : "セリフの記録なし";
    said.classList.toggle("is-empty", !row.said);
    again.hidden = !row.differs;
    again.textContent = row.differs ? `少し遅くすると：「${row.again}」` : "";
    did.textContent = `${when}　${didText(row)}`;
    check.hidden = !row.check;
    check.textContent = row.check ? CHECKS[row.check] : "";
    check.className = `chip is-${row.check ?? "none"}`;
    const labels = labelsOf(row);
    const press = (button: HTMLButtonElement, on: boolean) => {
      button.setAttribute("aria-pressed", String(on));
      button.classList.toggle("is-tonal", on);
      button.classList.toggle("is-text", !on);
    };
    for (const { label, button } of buttons) press(button, labels.includes(label));
    for (const { mood, button } of moodButtons) {
      press(button, moodsOf(row).includes(mood));
      // 笑い方を分ける前の印は、付いていた記録でだけ出す（外したり、まちがえて外したのを戻したりできるように）
      if (mood === "laughing") button.hidden = !(older ||= moodsOf(row).includes(mood));
    }
    moods.hidden = !canMood(row);
    mine.textContent = mineNote(row);
    mine.hidden = !mine.textContent;
    kind.textContent = kindNote(row);
    kind.hidden = !kind.textContent;
    tone.hidden = !row.heard;
    tone.textContent = toneNote(row.heard);
    if (labels.length > 1) mixed.checked = true;
    // 入れている途中の文は、書きかえない
    if (document.activeElement !== meant && !trouble) meant.value = row.meant ?? "";
    same.hidden = !row.said || row.slips?.[0] === 0;
    slips.textContent = trouble || slipNote(row);
    numbers.textContent = rowNote(row);
  };
  update(first);
  return { item, update };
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
  const clearWords = find<HTMLButtonElement>("-clear-words");
  const label = find<HTMLSelectElement>("-label");
  const empty = find("-empty");
  const log = find("-log");
  const speed = find("-speed");
  label.replaceChildren(...LABEL_IDS.map((id) => new Option(LABELS[id], id)));
  const kinds = find<HTMLButtonElement>("-kinds");
  const more = find<HTMLButtonElement>("-more");
  const left = find("-label-left");
  const voiceOn = find<HTMLInputElement>("-voice-on");
  const wordsOn = find<HTMLInputElement>("-words-on");
  const hailOn = find<HTMLInputElement>("-hail-on");
  const hailLast = find("-hail-last");
  const keepWords = find<HTMLInputElement>("-keep-words");
  const keepDropped = find<HTMLInputElement>("-keep-dropped");
  const fillOn = find<HTMLInputElement>("-fill-on");
  const feelOn = find<HTMLInputElement>("-feel-on");
  const sendVoice = find<HTMLInputElement>("-send-voice");
  const sendRefused = find("-send-refused");
  const voice = find<HTMLInputElement>("-voice");
  const words = find<HTMLInputElement>("-words");
  const showLimits = () => {
    find("-voice-value").textContent = Number(voice.value).toFixed(2);
    find("-words-value").textContent = Number(words.value).toFixed(2);
  };
  let timer = 0;
  let limit = FIRST;
  const list = find("-recent");
  const items = new Map<string, ReturnType<typeof recordItem>>();
  /** 一覧を触っているあいだは、新しい記録を足さず、上の集計も変えない（押そうとしたボタンが、ずれないように）。マウスで押したあとの焦点は数えない */
  const held = () => items.size > 0 && list.matches(":hover, :has(:focus-visible)");
  /** 保存しているところの数と、その順番 */
  let saving = 0;
  let saved = Promise.resolve();
  const send = (row: Row, change: Change) => {
    saving += 1;
    const done = saved.then(async () => {
      let why = "";
      await invoke("hear_who_relabel", { at: row.at, part: row.part, labels: change.labels ?? null, moods: change.moods ?? null, meant: change.meant ?? null }).catch((error) => (why = String(error)));
      saving -= 1;
      return why;
    });
    // 保存の結果をその行に出してから、読み直す
    saved = done.then(() => void window.setTimeout(() => void look()));
    return done;
  };
  const showRecent = (recent: Row[]) => {
    const rows = held() ? recent.filter((row) => items.has(keyOf(row))) : recent.slice(0, limit);
    const keys = new Set([...rows.map(keyOf), ...(held() ? items.keys() : [])]);
    for (const [key, { item }] of items) {
      if (keys.has(key)) continue;
      item.remove();
      items.delete(key);
    }
    rows.forEach((row, i) => {
      const key = keyOf(row);
      const known = items.get(key) ?? recordItem(row, send);
      if (items.has(key)) known.update(row);
      items.set(key, known);
      if (list.children[i] !== known.item) list.insertBefore(known.item, list.children[i] ?? null);
    });
    const waiting = recent.findIndex((row) => keys.has(keyOf(row)));
    find("-recent-title").textContent = waiting > 0 ? `新しい記録（ほかに ${waiting} 件。一覧から離れると出ます）` : "新しい記録";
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
    voiceOn.checked = state.limits.voice_on;
    wordsOn.checked = state.limits.words_on;
    hailOn.checked = state.limits.hail_on;
    void invoke<{ quiet: number; words: number; voice: number; total: number } | null>("hear_hail_last").then((last) => {
      hailLast.textContent = last
        ? `前の呼びかけは、呼び終わりから声を頼むまで ${last.total.toFixed(1)} 秒（間を見つける ${last.quiet.toFixed(1)}・文字にする ${last.words.toFixed(1)}・声の確認 ${last.voice.toFixed(1)}）`
        : "";
    });
    keepWords.checked = state.limits.keep_words;
    keepDropped.checked = state.limits.keep_dropped;
    feelOn.checked = state.limits.feel_on;
    fillOn.checked = state.limits.fill_on;
    sendVoice.checked = state.limits.send_voice;
    sendRefused.hidden = !state.send_refused;
    // 動かしている途中のつまみを、戻さない
    if (document.activeElement !== voice) voice.value = String(state.limits.voice);
    if (document.activeElement !== words) words.value = String(state.limits.words);
    showLimits();
    find("-limits-note").textContent = limitsNote(state);
    label.value = state.label;
    left.textContent = labelNote(state);
    const older = state.total - Math.min(limit, state.recent.length);
    more.hidden = older <= 0;
    more.textContent = `もっと前の記録を出す（残り ${older} 件）`;
    if (!held()) {
      fill(find<HTMLTableElement>("-groups"), groupRows(state.groups));
      find("-checks").textContent = checkNote(state.groups);
      find("-againsts").textContent = againstNote(state.againsts);
      fill(find<HTMLTableElement>("-moods"), moodRows(state.moods));
      find("-moods").hidden = state.moods.length === 0;
      fill(find<HTMLTableElement>("-agree"), kindRows(state.kind_groups));
      find("-agree").hidden = state.kind_groups.length === 0;
      find("-usual").textContent = usualNote(state.lacking, state.usual);
    }
    find("-kinds-note").textContent = kindModelNote(state.kind_model);
    kinds.hidden = !needsKinds(state.kind_model);
    kinds.textContent = `用意する（${formatSize(state.kind_model.size)} を取る）`;
    // 保存の途中で読んだものは、押したばかりの印を消すので使わない。保存が終わると、読み直す
    if (!saving) showRecent(state.recent);
    log.hidden = state.recent.length === 0;
    empty.hidden = !log.hidden;
    clear.hidden = !state.kept;
    clearWords.hidden = !state.words_kept;
    speed.textContent = state.ms === null ? "" : `点数 1 つを出すのにかかった時間：${state.ms} ミリ秒（真ん中の値）`;
  };
  let looks = 0;
  const look = async () => {
    window.clearTimeout(timer);
    const turn = ++looks;
    const state = await invoke<WhoState | null>("hear_who", { limit: held() ? limit + MORE : limit }).catch(() => null);
    // 遅れて届いた、前の状態は使わない
    if (turn !== looks) return;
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
  kinds.addEventListener("click", () => void ask("hear_who_kinds"));
  start.addEventListener("click", () => void ask("hear_who_start"));
  finish.addEventListener("click", () => void ask("hear_who_finish", { cancel: false }));
  cancel.addEventListener("click", () => void ask("hear_who_finish", { cancel: true }));
  forget.addEventListener("click", () => void ask("hear_who_forget"));
  clear.addEventListener("click", () => void ask("hear_who_clear", { wordsOnly: false }));
  clearWords.addEventListener("click", () => void ask("hear_who_clear", { wordsOnly: true }));
  more.addEventListener("click", () => {
    limit += MORE;
    more.blur();
    void look();
  });
  label.addEventListener("change", () => void ask("hear_who_label", { label: label.value }));
  const setLimits = () => void ask("hear_who_limits", { limits: { voice_on: voiceOn.checked, hail_on: hailOn.checked, words_on: wordsOn.checked, voice: Number(voice.value), words: Number(words.value), keep_words: keepWords.checked, keep_dropped: keepDropped.checked, feel_on: feelOn.checked, send_voice: sendVoice.checked, fill_on: fillOn.checked } });
  for (const input of [voiceOn, hailOn, wordsOn, keepWords, keepDropped, fillOn, feelOn, sendVoice, voice, words]) input.addEventListener("change", setLimits);
  for (const input of [voice, words]) input.addEventListener("input", showLimits);
  find("-reset").addEventListener("click", () => {
    voice.value = "0.36";
    words.value = "0.5";
    setLimits();
  });
  // 離れたら、待たせていた新しい記録を出す
  const later = () => window.setTimeout(() => void look());
  list.addEventListener("focusout", (event) => {
    if (!list.contains(event.relatedTarget as Node | null)) later();
  });
  list.addEventListener("mouseleave", later);
  void listen("hear-who", () => void look());
  await look();
}
