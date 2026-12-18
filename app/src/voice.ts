// NEMU. の声（#343）。読み上げるのはバックエンド（src-tauri/src/voice.rs）。ここは、頼むところと設定の欄。docs/voice.md
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Emotion } from "./messages";
import { syncSlider } from "./ui";
import { copilotSeenNote, copilotWindowsNote, type CopilotState } from "./consent";

/** 声を出すか（"off" なら出さない）。NEMU. のウィンドウと設定の画面で同じものを使う */
export const VOICE_ON_KEY = "nemu.voice.on";
/** セリフの音量（0〜100 の %）。NEMU. のウィンドウと設定の画面で同じものを使う（#347） */
export const VOICE_VOLUME_KEY = "nemu.voice.volume";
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

type VoiceRequest =
  | { type: "configure"; enabled: boolean; volume: number }
  | { type: "bubble"; text: string; style: VoiceStyle };

async function request(request: VoiceRequest) {
  if (isTauri()) await invoke("voice_request", { request }).catch(console.error);
}

export function voiceOn(): boolean {
  return localStorage.getItem(VOICE_ON_KEY) !== "off";
}

/** セリフの音量（0〜1）。保存していなければ 1 */
export function voiceVolume(): number {
  const percent = Number(localStorage.getItem(VOICE_VOLUME_KEY) ?? 100);
  return Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) / 100 : 1;
}

/** 保存してある声のオン・オフと音量を、バックエンドに渡す */
export function configureVoice() {
  return request({ type: "configure", enabled: voiceOn(), volume: voiceVolume() });
}

/** 吹き出しのセリフを読み上げる */
export async function speakText(text: string, emotion: Emotion = "neutral") {
  if (voiceOn() && text.trim()) await request({ type: "bubble", text, style: STYLES[emotion] });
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
  tryButton.addEventListener("click", () => void speakText(TRY_LINE));
  const available = isTauri() && (await invoke<boolean>("voice_available").catch(() => false));
  on.disabled = !available;
  tryButton.disabled = volume.disabled = !available || !on.checked;
  setupCloudSettings(available);
  setupHearSettings();
  if (!available) document.querySelector("#voice-note")!.textContent = "この PC には、声を作るための Irodori-TTS が入っていません（入れ方は docs/voice.md）。";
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
function setupCloudSettings(available: boolean) {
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
  for (const element of [key, voice, nelka, clear, form.querySelector("button[type=submit]")!] as HTMLInputElement[]) {
    element.disabled = !available;
  }
  if (!available) return;
  void invoke<CloudVoice>("voice_cloud_get").then(show).catch(console.error);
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
