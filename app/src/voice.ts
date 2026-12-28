// NEMU. の声（#343）。読み上げるのはバックエンド（src-tauri/src/voice.rs）。ここは、頼むところと設定の欄。docs/voice.md
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { improved } from "./improvements";
import type { Emotion } from "./messages";
import { syncSlider } from "./ui";
import { copilotSeenNote, copilotWindowsNote, type CopilotState } from "./consent";
import { setupHearModel } from "./hear-model";
import { setupHearPace } from "./hear-pace";
import { setupHearWho } from "./hear-who";
import { setupNotices } from "./notices";
import { noticeQuiet } from "./voice-quiet";
import { setupVoiceInstall } from "./voice-setup";

/** 声を出すか（"off" なら出さない）。NEMU. のウィンドウと設定の画面で同じものを使う */
export const VOICE_ON_KEY = "nemu.voice.on";
/** セリフの音量（0〜100 の %）。NEMU. のウィンドウと設定の画面で同じものを使う（#347） */
export const VOICE_VOLUME_KEY = "nemu.voice.volume";
/** この PC で声を作るところ（"speechcpp"・"irodori"。なければ、おまかせ）。NEMU-Lab #12 */
export const VOICE_ENGINE_KEY = "nemu.voice.engine";
/** この PC だけで声を作るか（"on" なら、ElevenLabs を使わない）。NEMU-Lab #12 */
export const VOICE_LOCAL_ONLY_KEY = "nemu.voice.localOnly";
/** 声のパターン（VOICE_PATTERNS の id。なければ、パターン1） */
export const VOICE_PATTERN_KEY = "nemu.voice.pattern";
/** 声の設定の、localStorage のキー。どれかが変わったら、バックエンドに渡し直す */
/** 話さない時間が何分続いたら、この PC の声のモデル（約 2 GB）を手放すか。なければ、手放さない（NEMU-Lab #155） */
export const VOICE_REST_KEY = "nemu.voice.restMinutes";
/** 選べる長さ（分） */
export const VOICE_REST_MINUTES = [10, 30, 60] as const;
export const VOICE_KEYS: readonly string[] = [VOICE_ON_KEY, VOICE_VOLUME_KEY, VOICE_ENGINE_KEY, VOICE_LOCAL_ONLY_KEY, VOICE_PATTERN_KEY, VOICE_REST_KEY];
/** 選べる声。id・名前は src-tauri/voice/patterns.py と同じ（声そのものの決まりはそちら）。はじめの 1 つが、選んでいないときの声。
 * note は声の特徴、time は応答時間の目安（アプリの中で測った値だけを書く。測っていなければ空にする。docs/voice.md の「声を選ぶ」） */
export const VOICE_PATTERNS: { id: string; name: string; short: string; note: string; time: string }[] = [
  {
    id: "original", name: "NEMU._voice_1", short: "NEMU._voice_1",
    note: "これまでの声です。澄んだ、はっきりした声で話します。録音してあるセリフと、ElevenLabs（設定したとき）も使います。",
    time: "声が出るまで 約 0.5〜0.65 秒（この PC で作るとき。内蔵 GPU で測った中央値）",
  },
  {
    id: "voice2", name: "NEMU._voice_2", short: "NEMU._voice_2",
    note: "いつも少し眠そうな、やわらかい声です。気持ちが動いた文だけ声が変わり、またいつもの調子に戻ります。どの文もこの PC だけで作ります（この声のあいだ、ElevenLabs は使いません。ElevenLabs で読んでいるネルカの声も出ません）。",
    time: "声が出るまで 約 0.4〜0.6 秒（内蔵 GPU で測った中央値）。CPU だけの PC では 5 秒ほど",
  },
  {
    id: "voice3", name: "NEMU._voice_3", short: "NEMU._voice_3",
    note: "NEMU._voice_2 と同じ人の声で、文の終わりが伸びたり上がったりしにくく、なめらかにつながる声です。話す速さは少しゆっくりです。どの文もこの PC だけで作ります（この声のあいだ、ElevenLabs は使いません。ElevenLabs で読んでいるネルカの声も出ません）。",
    time: "",
  },
];
export type VoicePattern = string;
/** 聞き比べに使う文（どの声でも、この PC で作る） */
export const PATTERN_LINES = ["おかえり〜。今日は何してたの？", "んー……起きてるよ。ちゃんと、聞いてる。", "やった、当たったよ！", "できた。もう寝ていい？", "無理しなくていいよ。ネム、ここにいるから。"];
/** 設定の画面の「聞く」で読むセリフ（録音してある。src-tauri/voice/presets.json） */
const TRY_LINE = "さっきの作業、終わったよ。";

type VoiceStyle = "neutral" | "sleepy" | "happy" | "awkward";
const STYLES: Record<Emotion, VoiceStyle> = {
  neutral: "neutral",
  happy: "happy",
  surprised: "happy",
  angry: "sleepy",
  relaxed: "sleepy",
  sad: "awkward",
};

export type VoiceEngine = "speechcpp" | "irodori";
type VoiceRequest =
  | { type: "configure"; enabled: boolean; volume: number; engine?: VoiceEngine; localOnly: boolean; pattern?: VoicePattern; restMinutes?: number }
  | { type: "bubble"; text: string; style: VoiceStyle; pattern?: VoicePattern; queue?: BubbleQueue }
  | { type: "humStop" };

// 1 つずつ順に渡す。続けて出した設定が入れ替わって届くと、画面と違う声で話すことがある
let sent: Promise<unknown> = Promise.resolve();

function request(request: VoiceRequest): Promise<unknown> {
  if (!isTauri()) return Promise.resolve();
  sent = sent.then(() => invoke("voice_request", { request }).catch(console.error));
  return sent;
}

export function voiceOn(): boolean {
  return localStorage.getItem(VOICE_ON_KEY) !== "off";
}

/** セリフの音量（0〜1）。保存していなければ 1 */
export function voiceVolume(): number {
  const percent = Number(localStorage.getItem(VOICE_VOLUME_KEY) ?? 100);
  return Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) / 100 : 1;
}

/** 夜（22 時〜7 時）か（改善の切り替えの night-voice） */
export function isNight(hour = new Date().getHours()): boolean {
  return hour >= 22 || hour < 7;
}

/** 設定で選んだ、声を作るところ。選んでいなければ（おまかせ）undefined */
export function voiceEngine(): VoiceEngine | undefined {
  const saved = localStorage.getItem(VOICE_ENGINE_KEY);
  return saved === "speechcpp" || saved === "irodori" ? saved : undefined;
}

/** この PC だけで声を作るか */
export function voiceLocalOnly(): boolean {
  return localStorage.getItem(VOICE_LOCAL_ONLY_KEY) === "on";
}

/** 話さない時間が何分続いたら、声のモデルを手放すか。選んでいなければ null（手放さない） */
export function voiceRestMinutes(text: string | null = localStorage.getItem(VOICE_REST_KEY)): number | null {
  const minutes = Number(text);
  return VOICE_REST_MINUTES.find((choice) => choice === minutes) ?? null;
}

/** 選んである声のパターン。選んでいない・知らない名前（新しい版で選んだもの）なら、パターン1 */
export function voicePattern(): VoicePattern {
  const saved = localStorage.getItem(VOICE_PATTERN_KEY);
  return VOICE_PATTERNS.find((pattern) => pattern.id === saved)?.id ?? VOICE_PATTERNS[0].id;
}

/** バックエンドに渡す声の設定（パターン1 のときは、前の版と同じ形） */
export function voiceConfig(): Extract<VoiceRequest, { type: "configure" }> {
  const engine = voiceEngine();
  const pattern = voicePattern();
  const restMinutes = voiceRestMinutes();
  return {
    type: "configure", enabled: voiceOn(), volume: voiceVolume() * (improved("night-voice") && isNight() ? 0.5 : 1), ...(engine ? { engine } : {}), localOnly: voiceLocalOnly(),
    ...(pattern === VOICE_PATTERNS[0].id ? {} : { pattern }),
    ...(restMinutes === null ? {} : { restMinutes }),
  };
}

/** 保存してある声の設定（オン・オフ、音量、声を作るところ、この PC だけか）を、バックエンドに渡す */
export function configureVoice() {
  return request(voiceConfig());
}

/**
 * 吹き出しの声の順番（ワーカーの say_bubble）。どれも、鳴っている文とチャットの返事を途中で止めない。
 * next：鳴っている文のあとに読む（まだ待っている前の吹き出しは読まない）。more：前の吹き出しの続き。light：何も鳴っていないときだけ読む
 */
export type BubbleQueue = "next" | "more" | "light";
/** なでた・頭をぶつけたときのひとことを、続けて声にしない時間（ミリ秒） */
const REACTION_VOICE_GAP = 8000;
let reactedAt = -Infinity;

/** デスクトップの吹き出しのひとことを、声でも言う（NEMU-Lab #74）。「！」のように読むところのないものは送らない */
export function sayBubble(text: string, emotion: Emotion = "neutral", queue: BubbleQueue = "next", now = performance.now()) {
  if (!voiceOn() || !/[\p{L}\p{N}]/u.test(text)) return;
  if (queue === "light") {
    if (now - reactedAt < REACTION_VOICE_GAP) return;
    reactedAt = now;
  }
  void request({ type: "bubble", text, style: STYLES[emotion], queue });
}

let humVoice = false;
/** 鼻歌の録音と同じ声（パターン2・3）で話せるか。その声は speech.cpp でだけ話せ、なければワーカーがパターン1 で代わりに話す */
export async function checkHumVoice() {
  humVoice = voiceEngine() !== "irodori" && (await voicePc()).found.speechcpp;
}
export const canHumVoice = () => humVoice;

/** 録音してある鼻歌を鳴らす（hum.ts）。何も鳴っていないときだけ */
export function sayHum(text: string) {
  void request({ type: "bubble", text, style: "sleepy", queue: "light" });
}

/** 鳴っている鼻歌だけを止める（ほかの声は止めない） */
export function stopHum() {
  void request({ type: "humStop" });
}

/** 前の声を止めて、すぐ読み上げる（設定の「聞く」と、終わりのあいさつ） */
export async function speakText(text: string, emotion: Emotion = "neutral", pattern?: VoicePattern) {
  if (voiceOn() && text.trim()) await request({ type: "bubble", text, style: STYLES[emotion], ...(pattern ? { pattern } : {}) });
}

/** 設定の画面の「声」の欄 */
export async function setupVoiceSettings() {
  const on = document.querySelector<HTMLInputElement>("#voice-on")!;
  const tryButton = document.querySelector<HTMLButtonElement>("#voice-try")!;
  const volume = document.querySelector<HTMLInputElement>("#voice-volume")!;
  const volumeValue = document.querySelector<HTMLOutputElement>("#voice-volume-value")!;
  const showVolume = () => {
    volumeValue.textContent = `${volume.value}%`;
    syncSlider(volume);
  };
  const show = () => {
    on.checked = voiceOn();
    volume.value = String(Math.round(voiceVolume() * 100));
    showVolume();
  };
  show();
  window.addEventListener("storage", (event) => {
    if (event.key === VOICE_ON_KEY || event.key === VOICE_VOLUME_KEY || event.key === null) show();
  });
  on.addEventListener("change", () => {
    localStorage.setItem(VOICE_ON_KEY, on.checked ? "on" : "off");
    void configureVoice();
    tryButton.disabled = volume.disabled = !on.checked;
  });
  // 動かしているあいだは数字だけ替え、離したら保存する。次のセリフからその音量で鳴る
  volume.addEventListener("input", showVolume);
  volume.addEventListener("change", () => {
    localStorage.setItem(VOICE_VOLUME_KEY, volume.value);
    void configureVoice();
  });
  tryButton.addEventListener("click", () => {
    void speakText(TRY_LINE);
    void noticeQuiet(tryButton.closest(".row")!);
  });
  const pc = await voicePc();
  const note = document.querySelector<HTMLElement>("#voice-note")!;
  const firstNote = note.textContent;
  const showPc = () => {
    on.disabled = !pc.available;
    tryButton.disabled = volume.disabled = !pc.available || !on.checked;
    note.textContent = pc.available ? firstNote : "この PC には、声を作るものがまだ入っていません。下の「この PC の声を入れる」から入れられます。";
  };
  showPc();
  const shows = [showPc, setupCloudSettings(pc), setupEngineSettings(pc), await setupPatternSettings(pc, on)];
  setupHearSettings();
  if (!isTauri()) return;
  void setupHearModel();
  void setupHearWho();
  void setupHearPace();
  void setupNotices();
  // 声を作るものを入れ終わったら、設定を開き直さなくても使えるようにする
  await setupVoiceInstall(async () => {
    Object.assign(pc, await voicePc());
    for (const show of shows) show();
    void configureVoice();
  });
}

/** この PC で声を作れるか・どれで作れるか */
type VoicePc = { available: boolean; found: VoiceEngines };

async function voicePc(): Promise<VoicePc> {
  const none: VoiceEngines = { speechcpp: false, irodori: false, auto: null };
  const available = isTauri() && (await invoke<boolean>("voice_available").catch(() => false));
  return { available, found: available ? await invoke<VoiceEngines>("voice_engines").catch(() => none) : none };
}

type VoiceEngines = { speechcpp: boolean; irodori: boolean; auto: VoiceEngine | null };
const ENGINE_NAMES: Record<VoiceEngine, string> = { speechcpp: "speech.cpp", irodori: "Irodori" };

/** 「この PC で声を作るところ」の下に出す文：いま使うものと、選んだものが入っていないときの知らせ */
export function engineNote(chosen: VoiceEngine | undefined, found: VoiceEngines): string {
  if (!found.auto) return "この PC には、どちらも入っていません。";
  if (!chosen) return `いまは ${ENGINE_NAMES[found.auto]} で作ります。`;
  if (found[chosen]) return `${ENGINE_NAMES[chosen]} で作ります。次の返事から変わります。`;
  return `${ENGINE_NAMES[chosen]} はこの PC に入っていないので、${ENGINE_NAMES[found.auto]} で作ります。`;
}

/** 設定の画面の「この PC で声を作るところ」の欄（NEMU-Lab #12）：speech.cpp と Irodori の切りかえ、この PC だけで作るか */
function setupEngineSettings(pc: VoicePc) {
  const choices = [...document.querySelectorAll<HTMLInputElement>('input[name="voice-engine"]')];
  const note = document.querySelector<HTMLElement>("#voice-engine-note")!;
  const localOnly = document.querySelector<HTMLInputElement>("#voice-local-only")!;
  const show = () => {
    const { available, found } = pc;
    const chosen = voiceEngine();
    for (const choice of choices) {
      choice.checked = choice.value === (chosen ?? "auto");
      choice.disabled = !available;
    }
    localOnly.disabled = !available;
    localOnly.checked = voiceLocalOnly();
    const rest = document.querySelector<HTMLSelectElement>("#voice-rest")!;
    rest.value = String(voiceRestMinutes() ?? "");
    // 効くのは speech.cpp で作るときだけ（Irodori は、前から数分で手放す）
    rest.disabled = !found.speechcpp || (chosen ?? found.auto) !== "speechcpp";
    note.textContent = engineNote(chosen, found);
  };
  show();
  for (const choice of choices) {
    choice.addEventListener("change", () => {
      if (!choice.checked) return;
      if (choice.value === "auto") localStorage.removeItem(VOICE_ENGINE_KEY);
      else localStorage.setItem(VOICE_ENGINE_KEY, choice.value);
      void configureVoice();
      show();
    });
  }
  localOnly.addEventListener("change", () => {
    localStorage.setItem(VOICE_LOCAL_ONLY_KEY, localOnly.checked ? "on" : "off");
    void configureVoice();
  });
  const rest = document.querySelector<HTMLSelectElement>("#voice-rest")!;
  rest.addEventListener("change", () => {
    if (rest.value === "") localStorage.removeItem(VOICE_REST_KEY);
    else localStorage.setItem(VOICE_REST_KEY, rest.value);
    void configureVoice();
  });
  window.addEventListener("storage", (event) => {
    if (event.key === VOICE_ENGINE_KEY || event.key === VOICE_LOCAL_ONLY_KEY || event.key === VOICE_REST_KEY || event.key === null) show();
  });
  return show;
}

export type PatternState = { id: string; state: "preparing" | "ready" | "failed"; reason?: "engine" | "start" | "stalled" };

/** 「声のパターン」の下に出す文：選んだ声の説明と、用意の状況・使えない理由 */
export function patternNote(chosen: VoicePattern, state: PatternState | null, engine: VoiceEngine | null): string {
  const pattern = VOICE_PATTERNS.find((entry) => entry.id === chosen) ?? VOICE_PATTERNS[0];
  if (pattern.id === VOICE_PATTERNS[0].id) return `いまの声は ${pattern.short} です。`;
  const back = `${VOICE_PATTERNS[0].short}を選ぶと、これまでの声で話します。`;
  if (engine !== "speechcpp" || (state?.id === pattern.id && state.reason === "engine")) {
    return `${pattern.short}は speech.cpp でだけ作れます。いまは speech.cpp で作っていないので、${VOICE_PATTERNS[0].short}の声で話します。下の「この PC で声を作るところ」で speech.cpp を選んでください。`;
  }
  if (state?.id !== pattern.id) return `いまの声は ${pattern.short} です。`;
  if (state.state === "preparing") return `${pattern.short}の声を用意しています。はじめの 1 回だけ、1 分ほどかかることがあります。`;
  if (state.state === "failed") return `${pattern.short}の声を用意できませんでした${state.reason === "stalled" ? "（声を作る処理が止まりました）" : ""}。${back}`;
  return `いまの声は ${pattern.short} です。いま使えます。`;
}

/** 応答時間の目安の文。測った値がない声は、測っていないと書く */
export function patternTime(pattern: { time: string }): string {
  return pattern.time ? `応答時間の目安：${pattern.time}` : "応答時間の目安：まだ測っていません";
}

/** 設定の画面の「声を選ぶ」の欄：声ごとに、名前・特徴・応答時間の目安・聞く・選ぶ。聞くだけでは、選んである声は変わらない */
async function setupPatternSettings(pc: VoicePc, on: HTMLInputElement) {
  const group = document.querySelector<HTMLElement>("#voice-pattern")!;
  const note = document.querySelector<HTMLElement>("#voice-pattern-note")!;
  const line = document.querySelector<HTMLSelectElement>("#voice-pattern-line")!;
  for (const text of PATTERN_LINES) line.append(new Option(text, text));
  const choices = VOICE_PATTERNS.map((pattern) => {
    const row = document.createElement("div");
    row.className = "row voice-choice";
    row.dataset.voice = pattern.id;
    const text = document.createElement("span");
    text.className = "row-text";
    const title = document.createElement("span");
    title.className = "row-title";
    title.textContent = pattern.name;
    const feature = document.createElement("span");
    feature.className = "row-note";
    feature.textContent = pattern.note;
    const time = document.createElement("span");
    time.className = "row-note";
    time.textContent = patternTime(pattern);
    text.append(title, feature, time);
    const buttons = document.createElement("span");
    buttons.className = "button-row";
    const listen = document.createElement("button");
    listen.type = "button";
    listen.className = "button";
    listen.textContent = "聞く";
    listen.setAttribute("aria-label", `${pattern.name} を聞く`);
    listen.addEventListener("click", () => {
      void speakText(line.value, "neutral", pattern.id);
      void noticeQuiet(row);
    });
    const choose = document.createElement("button");
    choose.type = "button";
    choose.className = "button";
    choose.textContent = "この声にする";
    listen.disabled = choose.disabled = true; // この PC で使えるかが分かるまで（下の show）は押せない
    choose.addEventListener("click", () => {
      if (voicePattern() === pattern.id) return;
      localStorage.setItem(VOICE_PATTERN_KEY, pattern.id);
      state = null;
      void configureVoice();
      show();
    });
    buttons.append(listen, choose);
    row.append(text, buttons);
    group.append(row);
    return { id: pattern.id, name: pattern.name, row, listen, choose };
  });
  let state = pc.available ? await invoke<PatternState | null>("voice_pattern_state").catch(() => null) : null;
  const show = () => {
    const { available, found } = pc;
    const chosen = voicePattern();
    const engine = voiceEngine();
    for (const { id, name, row, listen, choose } of choices) {
      const selected = id === chosen;
      row.classList.toggle("is-selected", selected);
      choose.textContent = selected ? "選択中" : "この声にする";
      choose.setAttribute("aria-label", selected ? `${name}（選択中）` : `${name} にする`);
      choose.setAttribute("aria-pressed", String(selected));
      choose.classList.toggle("is-primary", selected);
      choose.disabled = !available;
      listen.disabled = !available || !on.checked;
    }
    line.disabled = !available || !on.checked;
    note.textContent = available
      ? patternNote(chosen, state, engine && found[engine] ? engine : found.auto)
      : "この PC には、声を作るものがまだ入っていません。上の「この PC の声を入れる」から入れられます。";
  };
  show();
  on.addEventListener("change", show);
  window.addEventListener("storage", (event) => {
    if (event.key === VOICE_PATTERN_KEY || event.key === VOICE_ENGINE_KEY || event.key === VOICE_ON_KEY || event.key === null) show();
  });
  for (const choice of document.querySelectorAll<HTMLInputElement>('input[name="voice-engine"]')) choice.addEventListener("change", show);
  if (isTauri()) {
    void listen<PatternState>("voice-pattern", (event) => {
      state = event.payload;
      show();
    });
  }
  return show;
}

type CloudFailure = { kind: "key" | "network" | "busy" | "credits"; reason: string };
type CloudVoice = { hasKey: boolean; voice: string; nelka: string; lastError: CloudFailure | null };

/** ElevenLabs の最後の失敗を、使う人の言葉にする。失敗がなければ null */
export function cloudFailureText(failure: CloudFailure | null): string | null {
  if (!failure) return null;
  const why = {
    key: "キーか声の ID がちがうようです。キーと声の ID を確かめて、保存し直してください",
    network: "ElevenLabs につながりませんでした。少しあとでまた試します",
    busy: "ElevenLabs が混んでいます。少しあとでまた試します",
    credits: "ElevenLabs の使える量を超えました。30 分ほどあとでまた試します",
  }[failure.kind];
  return `ElevenLabs で読めなかったので、この PC の声で話しています。${why}${failure.reason ? `（${failure.reason}）` : ""}。`;
}

/** 設定の画面の「ElevenLabs ですぐ話す」の欄（#591）。キーはバックエンドが Windows の資格情報に置き、画面には戻さない */
function setupCloudSettings(pc: VoicePc) {
  const form = document.querySelector<HTMLFormElement>("#voice-cloud-form")!;
  const key = document.querySelector<HTMLInputElement>("#voice-cloud-key")!;
  const voice = document.querySelector<HTMLInputElement>("#voice-cloud-voice")!;
  const nelka = document.querySelector<HTMLInputElement>("#voice-cloud-nelka")!;
  const clear = document.querySelector<HTMLButtonElement>("#voice-cloud-clear")!;
  const status = document.querySelector<HTMLElement>("#voice-cloud-status")!;
  const show = (state: CloudVoice) => {
    key.value = "";
    key.placeholder = state.hasKey ? "保存済み（変えるときだけ入れる）" : "";
    voice.value = state.voice;
    nelka.value = state.nelka;
    clear.disabled = !state.hasKey;
    const failed = cloudFailureText(state.lastError);
    if (failed) status.textContent = failed;
  };
  const showPc = () => {
    for (const element of [key, voice, nelka, clear, form.querySelector("button[type=submit]")!] as HTMLInputElement[]) {
      element.disabled = !pc.available;
    }
    if (pc.available) void invoke<CloudVoice>("voice_cloud_get").then(show).catch(console.error);
  };
  showPc();
  if (!isTauri()) return showPc;
  // 読み上げの途中で ElevenLabs が失敗した・読めるようになったとき、バックエンドが知らせる
  void listen<CloudVoice>("voice-cloud", (event) => {
    // 入れかけのキーを消さないように、欄はそのままにして、知らせだけ替える
    const failed = cloudFailureText(event.payload.lastError);
    if (failed) status.textContent = failed;
    else if (status.textContent?.startsWith("ElevenLabs で読めなかった")) status.textContent = "";
  });
  const save = async (newKey: string | null, newVoice: string, newNelka: string, done: string) => {
    try {
      show(await invoke<CloudVoice>("voice_cloud_set", { key: newKey, voice: newVoice, nelka: newNelka }));
      status.textContent = done;
    } catch (error) {
      status.textContent = String(error);
    }
  };
  // 欄を書きかえたら、「保存する」を押さなくても保存する。入れ終わっていないあいだは黙って待つ
  const submit = (quiet: boolean) => {
    const typed = key.value.trim();
    if (!typed && !key.placeholder) {
      if (!quiet) status.textContent = "API キーを入れてください。";
      return;
    }
    if (!voice.value.trim()) {
      if (!quiet) status.textContent = "声の ID を入れてください。";
      return;
    }
    void save(typed || null, voice.value, nelka.value, "保存しました。次の返事から ElevenLabs で話します。");
  };
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submit(false);
  });
  for (const field of [key, voice, nelka]) field.addEventListener("change", () => submit(true));
  clear.addEventListener("click", () => void save("", "", "", "キーを消しました。この PC の声で話します。"));
  return showPc;
}

type HearSettings = { always: boolean; copilot: CopilotState; key: string; label: string; fallback: string };

/** 押したキーを、ショートカットキーの書き方（例：Ctrl+Shift+M）にする。Ctrl・Alt・Shift・Win だけなら null */
export function shortcutText(event: Pick<KeyboardEvent, "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "code">): string | null {
  if (/^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/.test(event.code)) return null;
  const key = event.code.replace(/^Key/, "").replace(/^Digit/, "");
  const mods = [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Super"].filter(Boolean);
  return [...mods, key].join("+");
}

/** 設定の画面の「声で話しかける」の欄（#624）：待ち受けのオン・オフと、話しかけるキー */
function setupHearSettings() {
  const always = document.querySelector<HTMLInputElement>("#hear-always")!;
  const label = document.querySelector<HTMLElement>("#hear-key-label")!;
  const note = document.querySelector<HTMLElement>("#hear-key-note")!;
  const change = document.querySelector<HTMLButtonElement>("#hear-key-change")!;
  const copilot = document.querySelector<HTMLButtonElement>("#hear-key-copilot")!;
  const replace = document.querySelector<HTMLInputElement>("#hear-copilot")!;
  const replaceNote = document.querySelector<HTMLElement>("#hear-copilot-note")!;
  const firstNote = note.textContent ?? "";
  const firstReplaceNote = replaceNote.textContent ?? "";
  if (!isTauri()) {
    for (const element of [always, change, copilot, replace]) element.disabled = true;
    return;
  }
  const showCopilot = (state: CopilotState) => {
    replace.checked = state.replace;
    replace.disabled = !state.available;
    replaceNote.textContent = state.available ? firstReplaceNote + copilotSeenNote(state) + copilotWindowsNote(state) : "Copilot キーの置き換えは Windows だけで使えます。";
  };
  const show = (state: HearSettings) => {
    always.checked = state.always;
    label.textContent = state.label;
    copilot.hidden = state.key === "Copilot";
    showCopilot(state.copilot);
    const noKey = state.key === "Copilot" && !state.copilot.replace;
    note.textContent = noKey
      ? `Copilot キーを置き換えていないので、いまは話しかけるキーがありません。上でオンにするか、「キーを変える」で ${state.fallback} などにしてください。`
      : firstNote + (state.key === "Copilot" ? `Copilot キーがない PC では「キーを変える」で ${state.fallback} などにしてください。` : "");
  };
  replace.addEventListener("change", () => {
    void invoke<HearSettings>("hear_copilot_set", { on: replace.checked }).then(show).catch((error) => {
      replace.checked = !replace.checked;
      replaceNote.textContent = String(error);
    });
  });
  // インストーラーかセットアップで選んだとき・この PC で Copilot キーが押されたと分かったとき
  void listen<{ copilot: CopilotState }>("consent", () => void invoke<HearSettings>("hear_settings").then(show));
  void invoke<HearSettings>("hear_settings").then(show).catch(console.error);
  // 待ち受けを始められなかった（モデルのダウンロードやマイクの失敗）とき、バックエンドがオフに戻して知らせる
  void listen<HearSettings>("hear-settings", (event) => {
    show(event.payload);
    note.textContent = "待ち受けを始められなかったので、オフに戻しました（ネットとマイクを確かめて、もう一度オンにしてください）。";
  });
  always.addEventListener("change", () => {
    void invoke<HearSettings>("hear_always_set", { on: always.checked }).then(show).catch((error) => {
      always.checked = !always.checked;
      note.textContent = String(error);
    });
  });
  const setKey = (key: string) => invoke<HearSettings>("hear_key_set", { key }).then(show).catch((error) => (note.textContent = String(error)));
  copilot.addEventListener("click", () => void setKey("Copilot"));
  change.addEventListener("click", () => {
    note.textContent = "使いたいキーを、Ctrl や Alt と一緒に押してください（Esc でやめる）。";
    const capture = (event: KeyboardEvent) => {
      event.preventDefault();
      if (event.code === "Escape") {
        window.removeEventListener("keydown", capture, true);
        void invoke<HearSettings>("hear_settings").then(show);
        return;
      }
      const text = shortcutText(event);
      if (!text) return;
      window.removeEventListener("keydown", capture, true);
      void setKey(text);
    };
    window.addEventListener("keydown", capture, true);
  });
}
