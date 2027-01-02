import { SMOOTHNESS_KEY, smoothness } from "./smoothness";
import "./fonts";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { setupCueSettings } from "./cue-settings";
import { chosenBrainId, clearChat, currentRoom, setupChat } from "./chat";
import { ANTIALIAS_KEY, readAntialias } from "./graphics";
import { CLOTH_KEY, clothChoice, REBUILT_FILE } from "./cloth-choice";
import { JOINT_KEY, jointChoice } from "./joint-choice";
import { saveDesktopStatus, watchDesktopStatus } from "./desktop-status";
import { DYNAMIC_IDLE_KEY, IDLE_FREQUENCY, IDLE_FREQUENCY_KEY, readDynamicIdle, readIdleFrequency } from "./idle";
import { setupCloudView } from "./cloud-view";
import { setupGuessView } from "./guess-view";
import { setupMemoryView } from "./memory-view";
import { setupPersonaView } from "./persona-view";
import { setupLessonView } from "./lesson-view";
import { setupWillView } from "./will-view";
import { setupHouse } from "./house";
import { EFFECT_KINDS, EFFECT_LABELS } from "./effects";
import MOTION_LIST from "./motions.json";
import { setupRoutines } from "./routine";
import { hydrateIcons, icon, type IconName } from "./icons";
import { readTheme, setTheme, setupTheme, type ThemeChoice } from "./theme";
import { setupSliders, setupToast, syncSlider } from "./ui";
import UI_LIST from "./ui.json";
import { readStrollLevel, STROLL_KEY } from "./stroll";
import { setupVoiceSettings } from "./voice";
import { setupNotifySettings } from "./notify-settings";
import { setupDanceFind } from "./dance-find";
import { setupDanceSettings } from "./dance-settings";
import { setupSongFeel } from "./song-feel-settings";
import { setupDialSettings } from "./dial-settings";
import { setupScreenSettings } from "./screen-settings";
import { setupConsent } from "./consent";
import { setupPcCare } from "./pc-care";
import { setupSee } from "./see";
import { onDelete } from "./ask-twice";
import { foldList, setupCardFolds } from "./fold";
import { setupImprovementsView } from "./improvements-view";
import { setupSettingsSearch } from "./settings-search";

setupTheme();
hydrateIcons();

// ---- チャットの画面と設定の画面の切り替え。チャットの上のバーの設定のボタンで設定へ、設定の左上の「←」で戻る ----
// チャットの画面は、家（箱庭）と並べて #home に入れてある（#383）
const homeView = document.querySelector<HTMLElement>("#home")!;
const settingsView = document.querySelector<HTMLElement>("#settings")!;
/** デバッグ用の欄を入れるタブ */
const debugPanel = document.querySelector<HTMLElement>("#debug")!;
void setupCueSettings(isTauri());
function showView(view: "chat" | "settings") {
  homeView.hidden = view !== "chat";
  settingsView.hidden = view !== "settings";
  if (view === "chat") document.querySelector<HTMLTextAreaElement>("#input")!.focus();
}
document.querySelector("#open-settings")!.addEventListener("click", () => showView("settings"));
document.querySelector("#back-to-chat")!.addEventListener("click", () => showView("chat"));

// ---- 設定のタブ。settings.html の .tab-panel ごとに 1 つ作る（名前とアイコンは data-tab-label・data-tab-icon） ----
const TAB_KEY = "nemu.settings-tab";
const tabList = document.querySelector<HTMLElement>("#settings-tabs")!;
const panels = [...document.querySelectorAll<HTMLElement>(".tab-panel")];
const tabs = panels.map((panel) => {
  const tab = document.createElement("button");
  tab.type = "button";
  tab.className = "tab";
  tab.id = `tab-button-${panel.id}`;
  tab.setAttribute("role", "tab");
  tab.setAttribute("aria-controls", panel.id);
  tab.classList.toggle("is-debug", panel === debugPanel);
  tab.append(icon(panel.dataset.tabIcon as IconName), panel.dataset.tabLabel ?? "");
  tab.addEventListener("click", () => showTab(panel.id));
  panel.setAttribute("aria-labelledby", tab.id);
  tabList.append(tab);
  return tab;
});
function showTab(id: string, focus = false) {
  const index = Math.max(0, panels.findIndex((panel) => panel.id === id));
  panels.forEach((panel, i) => {
    panel.classList.toggle("is-open", i === index);
    tabs[i].setAttribute("aria-selected", String(i === index));
    tabs[i].tabIndex = i === index ? 0 : -1;
  });
  sessionStorage.setItem(TAB_KEY, panels[index].id);
  document.querySelector(".settings-content")!.scrollTop = 0;
  // せまいときは横に並ぶので、選んだタブが見えるところまで動かす
  tabs[index].scrollIntoView({ block: "nearest", inline: "nearest" });
  if (focus) tabs[index].focus();
}
// 矢印のキーでとなりのタブへ
tabList.addEventListener("keydown", (event) => {
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
  if (!step) return;
  event.preventDefault();
  const now = tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
  showTab(panels[(now + step + panels.length) % panels.length].id, true);
});
// タスクトレイの「デバッグ」からは #debug で開く
if (location.hash === "#debug") {
  showTab("debug");
  showView("settings");
} else {
  showTab(sessionStorage.getItem(TAB_KEY) ?? panels[0].id);
}

// ---- 家（箱庭、#383）。幅が広いときは左にチャット・右に家、せまいときは左右端の三角で切り替える ----
function showNarrow(which: "house" | "chat") {
  homeView.dataset.narrow = which;
  if (which === "chat") document.querySelector<HTMLTextAreaElement>("#input")!.focus();
}
const narrowHome = matchMedia("(max-width: 600px)");
const compactChatButton = document.querySelector<HTMLButtonElement>("#compact-chat")!;
compactChatButton.hidden = !isTauri() || narrowHome.matches;

// 2 列から 1 列に戻るたびに、設定を開けるチャットを先に表示する。
narrowHome.addEventListener("change", ({ matches }) => {
  compactChatButton.hidden = !isTauri() || matches;
  if (matches) homeView.dataset.narrow = "chat";
});
compactChatButton.addEventListener("click", async () => {
  compactChatButton.disabled = true;
  try {
    await invoke("compact_chat");
    showNarrow("chat");
  } catch (error) {
    console.error(error);
    status.textContent = "チャットだけの表示に切り替えられませんでした";
  } finally {
    compactChatButton.disabled = false;
  }
});
const showHouseButton = document.querySelector<HTMLButtonElement>("#show-house")!;
const showChatButton = document.querySelector<HTMLButtonElement>("#show-chat")!;
showHouseButton.addEventListener("click", () => {
  showNarrow("house");
  showChatButton.focus();
});
showChatButton.addEventListener("click", () => {
  showNarrow("chat");
  showHouseButton.focus();
});
// ネムを押すと、ネムに話しかける（チャットの入力欄へ）
const house = setupHouse(document.querySelector<HTMLElement>("#house")!, {
  onNemuClick: () => showNarrow("chat"),
  chatPlaceButton: document.querySelector<HTMLButtonElement>("#chat-place")!,
  // ネムの部屋ならネムを、ネルカの部屋ならネルカを呼ぶ。グループは家が決める（出ているほう、いなければネム）
  chatPlaceWho: () => {
    const room = currentRoom();
    return room === "group" ? null : room;
  },
});
house.catch(console.error);
// ショートカットキー（Ctrl+Alt+N、#430。src-tauri/src/shortcut.rs）で開いたら、設定や家を見ていてもチャットの入力欄へ
if (isTauri()) {
  void listen("show-chat", () => {
    showView("chat");
    showNarrow("chat");
  });
}

// ---- リアクションのエフェクト（デバッグ用）：家のネムとデスクトップの NEMU. の両方に出す ----
for (const kind of EFFECT_KINDS) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "action";
  button.textContent = EFFECT_LABELS[kind];
  button.addEventListener("click", () => {
    void house.then((h) => h.play("nemu", kind));
    if (isTauri()) void invoke("show_effect", { kind }).catch(console.error);
  });
  document.querySelector("#effects")!.append(button);
}

// ---- 欄を、UI の一覧（ui.json）の種別で、使う人向けのタブとデバッグのタブに分ける ----
// 使う人向け（user）は settings.html に書いたタブ、デバッグ用（debug）は「デバッグ」のタブ。一覧にない欄は、使う人に見せないようにデバッグに置く。
// 欄を足すときは、<section> に data-ui="<id>" を付けて、ui.json の settings に種別と一緒に足す（docs/ui.md）。
// 足し忘れると、Rust のテスト（src-tauri/src/ui.rs）で CI が落ちる
const SETTINGS_KIND = new Map(UI_LIST.settings.map((e) => [e.id, e.kind]));
for (const section of document.querySelectorAll<HTMLElement>("section[data-ui]")) {
  const kind = SETTINGS_KIND.get(section.dataset.ui ?? "");
  if (!kind) console.error(`設定画面の欄 ${section.dataset.ui} が app/src/ui.json にない`);
  const inDebug = debugPanel.contains(section);
  if (kind === "user" && inDebug) panels[0].append(section);
  if (kind !== "user" && !inDebug) debugPanel.append(section);
}
// 欄を移し終えてから、見出しで畳めるようにする
setupCardFolds(panels);
for (const id of ["dances", "dance-songs", "routines", "routine-tries"]) foldList(document.querySelector<HTMLElement>(`#${id}`)!, id);
onDelete(document.querySelector<HTMLButtonElement>("#clear-chat")!, async () => {
  try {
    await clearChat();
    status.textContent = "チャットの記録と NEMU. の記憶を消しました";
  } catch (error) {
    status.textContent = String(error);
  }
});

// 動きのボタンの一覧は motions.json に 1 か所だけ書く。タスクトレイの「動きを見る」（src-tauri/src/tray.rs）も同じファイルを読む。
// 足し方は docs/motions.md の「動きを足すとき」
type Motion = { id: string; group: string; label: string; symbol: string; ani?: string; set?: string };
const MOTIONS: Motion[] = MOTION_LIST;
/** 設定の画面の欄（settings.html の id）と、そこに並べる動きの group（set があれば、そちら） */
const MOTION_PANELS = [
  ["#motions", "motion"],
  ["#music-motions", "music"],
  ["#dance-motions", "dance"],
  ["#pointer-actions", "pointer"],
  ["#state-actions", "state"],
  ["#idle-actions", "idle"],
] as const;

const status = document.querySelector<HTMLElement>("#motion-status")!;
/** デバッグ用の画面の知らせ */
const debugStatus = document.querySelector<HTMLElement>("#debug-status")!;
const desktop = isTauri();
setupToast(status);
setupToast(debugStatus);

// ---- 色のテーマ（theme.ts）。ほかのウィンドウで変えたときも合わせる ----
const themeChoices = [...document.querySelectorAll<HTMLInputElement>("#theme input")];
const showThemeChoice = () => themeChoices.forEach((radio) => (radio.checked = radio.value === readTheme()));
showThemeChoice();
window.addEventListener("storage", showThemeChoice);
for (const radio of themeChoices) radio.addEventListener("change", () => setTheme(radio.value as ThemeChoice));

function showActions(container: HTMLElement, actions: Motion[]) {
  // 知らせは、ボタンがある画面の下に出す
  const say = (text: string) => ((container.closest("#debug") ? debugStatus : status).textContent = text);
  for (const action of actions) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "action";
    const symbol = document.createElement("span");
    symbol.className = "action-symbol";
    symbol.setAttribute("aria-hidden", "true");
    symbol.textContent = action.symbol;
    const label = document.createElement("span");
    label.textContent = action.label;
    button.append(symbol, label);
    button.disabled = !desktop;
    button.addEventListener("click", async () => {
      try {
        await invoke("play_motion", { motion: action.id });
        say(`「${action.label}」を送信しました`);
      } catch (error) {
        console.error(error);
        say("動きを再生できませんでした");
      }
    });
    container.append(button);
  }
}

// ---- 動きのなめらかさ。選んだ値は localStorage に残し、NEMU. のウィンドウが storage のイベントで受け取る（smoothness.ts） ----
const smoothnessChoices = [...document.querySelectorAll<HTMLInputElement>('input[name="smoothness"]')];
function showSmoothness() {
  const now = smoothness();
  for (const input of smoothnessChoices) input.checked = input.value === now;
}
showSmoothness();
for (const input of smoothnessChoices) {
  input.addEventListener("change", () => {
    if (!input.checked) return;
    localStorage.setItem(SMOOTHNESS_KEY, smoothness(input.value));
    status.textContent = "動きのなめらかさを変えました";
  });
}

// ---- 3D モデル。選んだ値は localStorage に残し、NEMU. のウィンドウが storage のイベントで受け取って、体を読みなおす（cloth-choice.ts） ----
const clothChoices = [...document.querySelectorAll<HTMLInputElement>('input[name="cloth"]')];
for (const input of clothChoices) {
  input.checked = input.value === clothChoice();
  input.addEventListener("change", () => {
    if (!input.checked) return;
    localStorage.setItem(CLOTH_KEY, clothChoice(input.value));
    status.textContent = "3D モデルを変えました。ネムを読みなおすので、少し待ってください";
  });
}

// 「作り直し中」は、下書きのモデルを手元に置いた PC でだけ出す。開発中のサーバーは、ないファイルにも画面の HTML を返すので、種類も見る
void fetch(import.meta.env.BASE_URL + REBUILT_FILE, { method: "HEAD" })
  .then((response) => {
    const found = response.ok && !(response.headers.get("content-type") ?? "").includes("text/html");
    const label = document.getElementById("cloth-rebuilt");
    if (label) label.hidden = !found;
  })
  .catch(() => undefined);

// ---- 関節の動き。3D モデルと同じ運び方（joint-choice.ts） ----
for (const input of document.querySelectorAll<HTMLInputElement>('input[name="joints"]')) {
  input.checked = input.value === jointChoice();
  input.addEventListener("change", () => {
    if (!input.checked) return;
    localStorage.setItem(JOINT_KEY, jointChoice(input.value));
    status.textContent = "関節の動きを変えました。ネムを読みなおすので、少し待ってください";
  });
}

// ---- 影をつける・消す。いまの状態は、NEMU. のウィンドウが localStorage に残したもの（main.ts の SHADOW_KEY） ----
const SHADOW_KEY = "nemu.shadow";
const shadowSwitch = document.querySelector<HTMLInputElement>("#shadow")!;
function showShadow() {
  shadowSwitch.checked = localStorage.getItem(SHADOW_KEY) !== "off";
}
showShadow();
// タスクトレイのメニューで切り替えたときも合わせる
window.addEventListener("storage", (event) => {
  if (event.key === SHADOW_KEY) showShadow();
});
window.addEventListener("focus", showShadow);
shadowSwitch.disabled = !desktop;
shadowSwitch.addEventListener("change", async () => {
  const on = shadowSwitch.checked;
  try {
    await invoke("set_shadow", { on });
    status.textContent = on ? "影をつけました" : "影を消しました";
  } catch (error) {
    console.error(error);
    shadowSwitch.checked = !on;
    status.textContent = "影を切り替えられませんでした";
  }
});

// ---- NEMU. の大きさ（%）。NEMU. のウィンドウと同じ localStorage を書きかえると、NEMU. が storage のイベントで合わせる（main.ts の SIZE_KEY） ----
const SIZE_KEY = "nemu.size";
const sizeSlider = document.querySelector<HTMLInputElement>("#nemu-size")!;
const sizeValue = document.querySelector<HTMLOutputElement>("#nemu-size-value")!;
function showSize() {
  const saved = Number(localStorage.getItem(SIZE_KEY));
  if (saved) sizeSlider.value = String(saved);
  sizeValue.textContent = `${sizeSlider.value}%`;
  syncSlider(sizeSlider);
}
showSize();
window.addEventListener("storage", (event) => {
  if (event.key === SIZE_KEY) showSize();
});
sizeSlider.addEventListener("input", () => {
  sizeValue.textContent = `${sizeSlider.value}%`;
  localStorage.setItem(SIZE_KEY, sizeSlider.value);
});

// ---- グラフィック（#346）：アンチエイリアス。NEMU. のウィンドウと同じ localStorage を書きかえ、NEMU. は次に起動したときに読む（graphics.ts） ----
const antialiasSwitch = document.querySelector<HTMLInputElement>("#antialias")!;
const showAntialias = () => (antialiasSwitch.checked = readAntialias());
showAntialias();
window.addEventListener("storage", (event) => {
  if (event.key === ANTIALIAS_KEY || event.key === null) showAntialias();
});
antialiasSwitch.addEventListener("change", () => localStorage.setItem(ANTIALIAS_KEY, antialiasSwitch.checked ? "on" : "off"));

const desktopStatusSwitch = document.querySelector<HTMLInputElement>("#desktop-status")!;
watchDesktopStatus((on) => {
  desktopStatusSwitch.checked = on;
});
desktopStatusSwitch.addEventListener("change", () => {
  const on = desktopStatusSwitch.checked;
  saveDesktopStatus(on);
  debugStatus.textContent = on ? "クリック判定と fps を表示しました" : "クリック判定と fps を非表示にしました";
});

// ---- 動きの名前の札（#241）。NEMU. のウィンドウと同じ localStorage を書きかえると、NEMU. が storage のイベントで合わせる ----
const MOTION_LABEL_KEY = "nemu.motionLabel";
const motionLabelSwitch = document.querySelector<HTMLInputElement>("#motion-label")!;
const showMotionLabel = () => (motionLabelSwitch.checked = localStorage.getItem(MOTION_LABEL_KEY) === "on");
showMotionLabel();
window.addEventListener("storage", (event) => {
  if (event.key === MOTION_LABEL_KEY) showMotionLabel();
});
window.addEventListener("focus", showMotionLabel);
motionLabelSwitch.addEventListener("change", () => {
  const on = motionLabelSwitch.checked;
  localStorage.setItem(MOTION_LABEL_KEY, on ? "on" : "off");
  debugStatus.textContent = on ? "動きの名前を出しました" : "動きの名前を消しました";
});

// ---- 声の段階の札（#595）。動きの名前の札と同じく、NEMU. が storage のイベントで合わせる ----
const VOICE_LABEL_KEY = "nemu.voiceLabel";
const voiceLabelSwitch = document.querySelector<HTMLInputElement>("#voice-label")!;
const showVoiceLabel = () => (voiceLabelSwitch.checked = localStorage.getItem(VOICE_LABEL_KEY) === "on");
showVoiceLabel();
window.addEventListener("storage", (event) => {
  if (event.key === VOICE_LABEL_KEY || event.key === null) showVoiceLabel();
});
voiceLabelSwitch.addEventListener("change", () => {
  const on = voiceLabelSwitch.checked;
  localStorage.setItem(VOICE_LABEL_KEY, on ? "on" : "off");
  debugStatus.textContent = on ? "声の段階を出しました" : "声の段階を消しました";
});

const dynamicIdleSwitch = document.querySelector<HTMLInputElement>("#dynamic-idle")!;
const showDynamicIdle = () => (dynamicIdleSwitch.checked = readDynamicIdle());
showDynamicIdle();
window.addEventListener("storage", (event) => {
  if (event.key === DYNAMIC_IDLE_KEY || event.key === null) showDynamicIdle();
});
dynamicIdleSwitch.addEventListener("change", () => {
  localStorage.setItem(DYNAMIC_IDLE_KEY, dynamicIdleSwitch.checked ? "on" : "off");
});

// ---- デバッグ用：待機の動きの頻度（倍率）。つまみは対数で並べ、左の端が ×1（ふだん）。NEMU. のウィンドウが storage のイベントで合わせる（main.ts） ----
const idleFrequencySlider = document.querySelector<HTMLInputElement>("#idle-frequency")!;
const idleFrequencyValue = document.querySelector<HTMLOutputElement>("#idle-frequency-value")!;
const idleFrequencyReset = document.querySelector<HTMLButtonElement>("#idle-frequency-reset")!;
const LOG_MIN = Math.log(IDLE_FREQUENCY.min);
const LOG_SPAN = Math.log(IDLE_FREQUENCY.max) - LOG_MIN;
const frequencyAt = (position: number) => Math.exp(LOG_MIN + (position / 100) * LOG_SPAN);
const positionOf = (frequency: number) => Math.round(((Math.log(frequency) - LOG_MIN) / LOG_SPAN) * 100);
/** つまみの位置で、×1 にいちばん近いところは、ちょうど ×1 として扱う（ふだんに戻しやすいように） */
const NORMAL_POSITION = positionOf(IDLE_FREQUENCY.normal);
const frequencyOf = (position: number) => (position === NORMAL_POSITION ? IDLE_FREQUENCY.normal : frequencyAt(position));
const formatFrequency = (frequency: number) => `×${frequency.toFixed(1).replace(/\.0$/, "")}`;
function showIdleFrequency() {
  const frequency = readIdleFrequency();
  idleFrequencySlider.value = String(positionOf(frequency));
  idleFrequencyValue.textContent = formatFrequency(frequency);
  syncSlider(idleFrequencySlider);
}
showIdleFrequency();
window.addEventListener("storage", (event) => {
  if (event.key === IDLE_FREQUENCY_KEY || event.key === null) showIdleFrequency();
});
idleFrequencySlider.addEventListener("input", () => {
  const frequency = frequencyOf(Number(idleFrequencySlider.value));
  idleFrequencyValue.textContent = formatFrequency(frequency);
  localStorage.setItem(IDLE_FREQUENCY_KEY, String(frequency));
});
idleFrequencyReset.addEventListener("click", () => {
  localStorage.removeItem(IDLE_FREQUENCY_KEY);
  showIdleFrequency();
  debugStatus.textContent = "待機の動きの頻度をふだんに戻しました";
});

void setupVoiceSettings();
void setupNotifySettings();
void setupPcCare();
void setupSee();
void setupDialSettings();
void setupDanceSettings();
void setupDanceFind();
void setupSongFeel();
void setupScreenSettings();
setupConsent();

// ---- 散歩。NEMU. のウィンドウ（main.ts の StrollDirector）が storage のイベントで合わせる ----
const strollSelect = document.querySelector<HTMLSelectElement>("#stroll-level")!;
const showStroll = () => (strollSelect.value = readStrollLevel(localStorage.getItem(STROLL_KEY)));
showStroll();
window.addEventListener("storage", (event) => {
  if (event.key === STROLL_KEY || event.key === null) showStroll();
});
strollSelect.addEventListener("change", () => localStorage.setItem(STROLL_KEY, strollSelect.value));

// ---- 地面認識モード（#332）。NEMU. のウィンドウと同じ localStorage を書きかえると、NEMU. が storage のイベントで合わせる（main.ts の GROUND_MODE_KEY） ----
const GROUND_MODE_KEY = "nemu.groundMode";
const GROUND_VIEW_KEY = "nemu.groundView";
const groundModeSwitch = document.querySelector<HTMLInputElement>("#ground-mode")!;
const groundViewSwitch = document.querySelector<HTMLInputElement>("#ground-view")!;
const showGround = () => {
  groundModeSwitch.checked = localStorage.getItem(GROUND_MODE_KEY) === "on";
  groundViewSwitch.checked = localStorage.getItem(GROUND_VIEW_KEY) === "on";
  // 地面の表示は、地面認識モードの中の設定
  groundViewSwitch.disabled = !groundModeSwitch.checked;
};
showGround();
window.addEventListener("storage", (event) => {
  if (event.key === GROUND_MODE_KEY || event.key === GROUND_VIEW_KEY) showGround();
});
window.addEventListener("focus", showGround);
groundModeSwitch.addEventListener("change", () => {
  localStorage.setItem(GROUND_MODE_KEY, groundModeSwitch.checked ? "on" : "off");
  showGround();
});
groundViewSwitch.addEventListener("change", () => {
  localStorage.setItem(GROUND_VIEW_KEY, groundViewSwitch.checked ? "on" : "off");
});

// ---- AI に任せる（#164）：フルアクセスモード。オンなら、取り消せない操作の前にも聞かない ----
const fullAccess = document.querySelector<HTMLInputElement>("#full-access")!;
fullAccess.disabled = !desktop;
if (desktop) {
  void invoke<{ fullAccess: boolean }>("ai_settings")
    .then((s) => (fullAccess.checked = s.fullAccess))
    .catch(console.error);
}
fullAccess.addEventListener("change", async () => {
  const on = fullAccess.checked;
  try {
    await invoke("set_full_access", { on });
    status.textContent = on ? "全部任せる（確認しない）にしました" : "取り消せない操作の前に確認するようにしました";
  } catch (error) {
    fullAccess.checked = !on;
    status.textContent = String(error);
  }
});

// ---- 声の会話は、速い頭脳で答える（決定 094） ----
const quickVoice = document.querySelector<HTMLInputElement>("#quick-voice")!;
quickVoice.disabled = !desktop;
if (desktop) {
  void invoke<{ quickVoice: boolean }>("ai_settings")
    .then((s) => (quickVoice.checked = s.quickVoice))
    .catch(console.error);
}
quickVoice.addEventListener("change", async () => {
  const on = quickVoice.checked;
  try {
    await invoke("set_quick_voice", { on });
    status.textContent = on ? "声の会話は、速い頭脳で答えます" : "声の会話も、チャットと同じ頭脳で答えます";
  } catch (error) {
    quickVoice.checked = !on;
    status.textContent = String(error);
  }
});

// ---- 終わった話と外してほしい条件を、頭脳に伝える ----
const talkState = document.querySelector<HTMLInputElement>("#talk-state")!;
talkState.disabled = !desktop;
if (desktop) {
  void invoke<{ talkState: boolean }>("ai_settings")
    .then((s) => (talkState.checked = s.talkState))
    .catch(console.error);
}
talkState.addEventListener("change", async () => {
  const on = talkState.checked;
  try {
    await invoke("set_talk_state", { on });
    status.textContent = on ? "終わった話と条件を、頭脳に伝えます" : "終わった話と条件は、まとめて伝えません";
  } catch (error) {
    talkState.checked = !on;
    status.textContent = String(error);
  }
});

// ---- 止めたとき、どこまで話したかを頭脳に伝える ----
const tellCut = document.querySelector<HTMLInputElement>("#tell-cut")!;
tellCut.disabled = !desktop;
if (desktop) {
  void invoke<{ tellCut: boolean }>("ai_settings")
    .then((s) => (tellCut.checked = s.tellCut))
    .catch(console.error);
}
tellCut.addEventListener("change", async () => {
  const on = tellCut.checked;
  try {
    await invoke("set_tell_cut", { on });
    status.textContent = on ? "どこまで話したかを、頭脳に伝えます" : "どこまで話したかは、伝えません";
  } catch (error) {
    tellCut.checked = !on;
    status.textContent = String(error);
  }
});

// ---- 裏操作モード（#187）。タスクトレイのメニューで変えたときも合わせる ----
const backgroundMode = document.querySelector<HTMLInputElement>("#background-mode")!;
backgroundMode.disabled = !desktop;
const loadBackground = () =>
  invoke<{ background: boolean }>("ai_settings")
    .then((s) => (backgroundMode.checked = s.background))
    .catch(console.error);
if (desktop) {
  void loadBackground();
  void listen("ai-settings", () => void loadBackground());
} else {
  backgroundMode.checked = true;
}
backgroundMode.addEventListener("change", async () => {
  const on = backgroundMode.checked;
  try {
    await invoke("set_background", { on });
    status.textContent = on ? "裏で操作するようにしました" : "NEMU. が全身で動いて操作するようにしました";
  } catch (error) {
    backgroundMode.checked = !on;
    status.textContent = String(error);
  }
});

// ---- 触らせないアプリ（#187）。1行に1つ、実行ファイルの名前。打ち終わって少ししたら残す ----
// ---- NEMU. 専用フォルダ（ドキュメント\NEMU）をエクスプローラーで開く ----
const openNemuFolder = document.querySelector<HTMLButtonElement>("#open-nemu-folder")!;
openNemuFolder.disabled = !desktop;
openNemuFolder.addEventListener("click", async () => {
  try {
    const path = await invoke<string>("open_nemu_folder");
    status.textContent = `${path} を開きました`;
  } catch (error) {
    status.textContent = String(error);
  }
});

const blockedApps = document.querySelector<HTMLTextAreaElement>("#blocked-apps")!;
blockedApps.disabled = !desktop;
if (desktop) {
  void invoke<{ blockedApps: string[] }>("ai_settings")
    .then((s) => (blockedApps.value = s.blockedApps.join("\n")))
    .catch(console.error);
}
let blockedTimer = 0;
blockedApps.addEventListener("input", () => {
  window.clearTimeout(blockedTimer);
  blockedTimer = window.setTimeout(async () => {
    const apps = blockedApps.value.split("\n").map((a) => a.trim()).filter(Boolean);
    try {
      await invoke("set_blocked_apps", { apps });
      status.textContent = apps.length ? `触らせないアプリ：${apps.join("、")}` : "どのアプリも触れるようにしました";
    } catch (error) {
      status.textContent = String(error);
    }
  }, 600);
});

// ---- アプリのアイコン（#135）。選べるものと絵は app_icon.rs の CHOICES と public/app-icons/ にそろえる ----
const appIcons = [
  { id: "a", label: "紫シルエット" },
  { id: "b", label: "白シルエット" },
  { id: "c", label: "フードの顔" },
  { id: "d", label: "ターミナル" },
];
async function showAppIcons() {
  const container = document.querySelector<HTMLElement>("#app-icons")!;
  const current = desktop ? await invoke<string>("app_icon").catch(() => "a") : "a";
  for (const icon of appIcons) {
    const label = document.createElement("label");
    label.className = "choice";
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "app-icon";
    radio.value = icon.id;
    radio.checked = icon.id === current;
    radio.disabled = !desktop;
    radio.addEventListener("change", async () => {
      try {
        await invoke("set_app_icon", { id: icon.id });
        status.textContent = `アイコンを「${icon.label}」にしました`;
      } catch (error) {
        console.error(error);
        status.textContent = "アイコンを変えられませんでした";
      }
    });
    const image = document.createElement("img");
    image.src = `${import.meta.env.BASE_URL}app-icons/${icon.id}.png`;
    image.alt = "";
    const name = document.createElement("span");
    name.textContent = icon.label;
    label.append(radio, image, name);
    container.append(label);
  }
}

void showAppIcons();
setupImprovementsView(debugStatus);
setupSettingsSearch(panels);
void setupChat();
void setupRoutines(status, chosenBrainId, debugStatus);
void setupMemoryView(status);
setupGuessView(status);
void setupPersonaView(status);
setupWillView();
setupLessonView();
void setupCloudView(status);
// クリックを試す（デバッグ用）：始めると、デスクトップで押した場所を NEMU. が押しに行く（src-tauri/src/ai/mod.rs の start_manual）
for (const [selector, command, done] of [
  ["#manual-start", "ai_manual_start", "始めました。デスクトップの押してほしい場所をクリックしてください（右クリックで終わる）"],
  ["#manual-stop", "ai_manual_stop", "終えました"],
] as const) {
  const button = document.querySelector<HTMLButtonElement>(selector)!;
  button.disabled = !desktop;
  button.addEventListener("click", async () => {
    try {
      await invoke(command);
      debugStatus.textContent = done;
    } catch (error) {
      debugStatus.textContent = String(error);
    }
  });
}
// 小さな脳を試す（デバッグ用）：作り話で確かめた結果を ○× で並べる（src-tauri/src/smallbrain/trial.rs）
{
  const button = document.querySelector<HTMLButtonElement>("#small-brain-run")!;
  const list = document.querySelector<HTMLUListElement>("#small-brain-result")!;
  button.disabled = !desktop;
  button.addEventListener("click", async () => {
    button.disabled = true;
    list.replaceChildren();
    debugStatus.textContent = "小さな脳を確かめています…";
    try {
      const checks = await invoke<{ name: string; ok: boolean; detail: string }[]>("smallbrain_trial");
      for (const check of checks) {
        const item = document.createElement("li");
        item.textContent = `${check.ok ? "○" : "×"} ${check.name}：${check.detail}`;
        list.append(item);
      }
      const failed = checks.filter((c) => !c.ok).length;
      debugStatus.textContent = failed ? `×が ${failed} 個あります` : "全部 ○ です";
    } catch (error) {
      debugStatus.textContent = String(error);
    } finally {
      button.disabled = false;
    }
  });
}

for (const [selector, group] of MOTION_PANELS) {
  showActions(document.querySelector<HTMLElement>(selector)!, MOTIONS.filter((m) => (m.set ?? m.group) === group));
}
setupSliders();
