// AI との接続の同意（src-tauri/src/consent.rs）と、Copilot キーの置き換え（src-tauri/src/hear.rs）。
// 同意はアプリを起動する前に、インストーラーで確かめる（hooks.nsh）。アプリを起動したときには、セットアップを出さない。
// そこで決めなかった人は、設定の「頭脳」の「AI との接続」から、設定のウィンドウの上にセットアップを重ねて出して同意する。
// 同意して接続するまで、バックエンドは AI の CLI を起こさない。設定の「頭脳」の「AI との接続」から、取り消し・同意し直しができる
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** Copilot キーの置き換えの状態 */
export type CopilotState = {
  available: boolean;
  seen: boolean;
  replace: boolean;
  /** Windows の設定を書きかえられなかった理由（そのときも、NEMU. が動いているあいだはキーを受け取る） */
  windowsError: string | null;
};
export type ConsentState = {
  ai: boolean;
  /** 同意した・取り消した時刻（UNIX 秒。0 はまだ） */
  at: number;
  copilot: CopilotState;
  /** AI への最後の接続の失敗 */
  lastError: { service: string; reason: string } | null;
};

/** Copilot キーがあるかは Windows から分からないので、押されたのを見たかを添える */
export function copilotSeenNote(state: CopilotState): string {
  return state.seen ? "" : "（この PC ではまだ Copilot キーが一度も押されていません。Copilot キーのない PC ではオンにしても何も変わらないので、設定の「声」でオフにしてください）";
}

/** Windows の設定を書きかえられなかったときの説明 */
export function copilotWindowsNote(state: CopilotState): string {
  return state.replace && state.windowsError
    ? `Windows の設定は書きかえられなかったので、NEMU. が動いているあいだだけ置き換えています（${state.windowsError}）。`
    : "";
}

/** セットアップで、同意して接続できるか。言質を取るのは、送るデータと料金の 2 つだけ（#664）。
 * Copilot キーの置き換えは、その欄を選んだこと自体が答えなので、別の確認は聞かない */
export function readyToAgree(checks: { read: boolean; cost: boolean }): boolean {
  return checks.read && checks.cost;
}

/** 設定の欄に出す、いまの同意の状態 */
export function consentText(state: Pick<ConsentState, "ai" | "at">): string {
  if (!state.ai) return "まだ同意していないので、AI にはつないでいません。チャットの返事・ルーティン・AI に任せる作業は使えません。";
  const when = state.at ? new Date(state.at * 1000).toLocaleString("ja-JP", { dateStyle: "medium", timeStyle: "short" }) : "";
  return `${when ? `${when} に` : ""}同意しました。選んだ頭脳にだけつなぎます。`;
}

export function setupConsent() {
  const backdrop = document.querySelector<HTMLElement>("#setup")!;
  const agree = document.querySelector<HTMLButtonElement>("#setup-agree")!;
  const later = document.querySelector<HTMLButtonElement>("#setup-later")!;
  const status = document.querySelector<HTMLElement>("#setup-status")!;
  const copilotRow = document.querySelector<HTMLElement>("#setup-copilot-row")!;
  const copilot = document.querySelector<HTMLInputElement>("#setup-copilot")!;
  const copilotNote = document.querySelector<HTMLElement>("#setup-copilot-note")!;
  const check = (id: string) => document.querySelector<HTMLInputElement>(`#setup-check-${id}`)!;
  const all = check("all");
  const checks = { read: check("read"), cost: check("cost") };
  const stateText = document.querySelector<HTMLElement>("#ai-consent-state")!;
  const errorText = document.querySelector<HTMLElement>("#ai-consent-error")!;
  const open = document.querySelector<HTMLButtonElement>("#ai-consent-open")!;
  const revoke = document.querySelector<HTMLButtonElement>("#ai-consent-revoke")!;
  const firstCopilotNote = copilotNote.textContent ?? "";

  const refresh = () => {
    const ready = readyToAgree({ read: checks.read.checked, cost: checks.cost.checked });
    // 「すべてに同意する」は、2 つとも付いているときだけ付く（1 つ外したら外れる）
    all.checked = ready;
    agree.disabled = !ready;
  };
  for (const input of Object.values(checks)) input.addEventListener("change", refresh);
  all.addEventListener("change", () => {
    for (const input of Object.values(checks)) input.checked = all.checked;
    refresh();
  });

  const showSetup = (state: ConsentState) => {
    // Copilot キーの置き換えは Windows だけ。初期値は、いまの設定（はじめてならオフ）
    copilotRow.hidden = !state.copilot.available;
    copilot.checked = state.copilot.available && state.copilot.replace;
    copilotNote.textContent = firstCopilotNote + copilotSeenNote(state.copilot);
    for (const input of Object.values(checks)) input.checked = false;
    status.textContent = "";
    refresh();
    backdrop.hidden = false;
    all.focus();
  };
  const show = (state: ConsentState) => {
    stateText.textContent = consentText(state);
    errorText.hidden = !state.lastError;
    errorText.textContent = state.lastError ? `${state.lastError.service} につなげませんでした：${state.lastError.reason}` : "";
    open.hidden = state.ai;
    revoke.hidden = !state.ai;
  };

  if (!isTauri()) {
    // ブラウザだけで開いたとき（npm run dev）は、バックエンドがないので出さない
    stateText.textContent = "アプリで開いたときに使えます。";
    open.disabled = revoke.disabled = true;
    return;
  }
  let current: ConsentState | null = null;
  const take = (state: ConsentState) => {
    current = state;
    show(state);
  };
  void invoke<ConsentState>("consent_get")
    .then(take)
    .catch(console.error);
  void listen<ConsentState>("consent", (event) => take(event.payload));

  const decide = async (ai: boolean) => {
    agree.disabled = later.disabled = true;
    try {
      // Copilot キーは、置き換える欄を選んだときだけ置き換える（「今は接続しない」でも選べる）
      const copilotOn = current?.copilot.available ? copilot.checked : undefined;
      take(await invoke<ConsentState>("consent_set", { ai, copilot: copilotOn }));
      backdrop.hidden = true;
    } catch (error) {
      status.textContent = String(error);
    } finally {
      later.disabled = false;
      refresh();
    }
  };
  agree.addEventListener("click", () => void decide(true));
  later.addEventListener("click", () => void decide(false));
  open.addEventListener("click", () => current && showSetup(current));
  revoke.addEventListener("click", async () => {
    try {
      take(await invoke<ConsentState>("consent_set", { ai: false }));
    } catch (error) {
      stateText.textContent = String(error);
    }
  });
}
