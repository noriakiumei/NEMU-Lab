// Claude Code のログインが切れたときに、チャットに出すカード（src-tauri/src/login.rs）。
// 「ログインし直す」を押すと、CLI がブラウザを開く。承認すると自動でつながり、答えられなかった文を送り直す（chat.ts）。
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** ログインが切れたときに、返事の代わりに届く文（login.rs の EXPIRED と同じ） */
export const EXPIRED = "Claude Code のログインが切れちゃった。「ログインし直す」を押すと、つなぎ直せるよ";

export type LoginState = {
  phase: "idle" | "needed" | "waiting" | "done";
  /** 前のログインがうまくいかなかった理由 */
  error: string | null;
  /** ログインのページを、NEMU. からも開ける */
  canOpen: boolean;
};

/** カードに出すもの。null なら出さない。manual は、ブラウザが開かなかったので、コードを貼ってもらっているところか */
export function loginCard(state: LoginState, manual: boolean) {
  if (state.phase === "needed") {
    return { text: state.error ?? "Claude Code のログインが切れています", note: "ブラウザが開くので、いつものアカウントで承認してください。", start: true, open: false, cancel: false, code: false };
  }
  if (state.phase === "waiting") {
    return {
      text: "ブラウザでログインを承認してください",
      note: manual ? "承認のあとに出るコードを、ここに貼ってください。" : "承認すると、自動でつながります。",
      start: false,
      open: state.canOpen && !manual,
      cancel: true,
      code: manual,
    };
  }
  return null;
}

/** ログインし直せたあと、答えられなかった最後の文をどうするか。考え中・ファイルを渡している途中なら、終わるのを待つ。
 * ほかの失敗は、道具を使ったあとかもしれないので、自分で頼み直してもらう */
export function afterLogin(busy: boolean, failedText: string | undefined): "wait" | "send" | "drop" {
  if (busy) return "wait";
  return failedText === EXPIRED ? "send" : "drop";
}

/** 使えるようになったら、答えられなかった文を送り直すために `connected` を呼ぶ */
export async function setupLogin(connected: () => void) {
  const find = <T extends HTMLElement>(id: string) => document.querySelector<T>(`#login${id}`)!;
  const card = find("");
  const text = find("-text");
  const note = find("-note");
  const start = find<HTMLButtonElement>("-start");
  const open = find<HTMLButtonElement>("-open");
  const cancel = find<HTMLButtonElement>("-cancel");
  const form = find<HTMLFormElement>("-form");
  const code = find<HTMLInputElement>("-code");
  let manual = false;
  let phase: LoginState["phase"] = "idle";

  const show = (state: LoginState) => {
    const was = phase;
    phase = state.phase;
    if (phase !== "waiting") {
      manual = false;
      code.value = "";
    }
    const view = loginCard(state, manual);
    card.hidden = !view;
    if (view) {
      text.textContent = view.text;
      note.textContent = view.note;
      start.hidden = !view.start;
      open.hidden = !view.open;
      cancel.hidden = !view.cancel;
      form.hidden = !view.code;
    }
    if (phase === "done" && was !== "done") connected();
  };
  const failed = (error: unknown) => {
    note.textContent = String(error);
  };

  start.addEventListener("click", async () => {
    start.disabled = true;
    try {
      show(await invoke<LoginState>("login_start"));
    } catch (error) {
      failed(error);
    } finally {
      start.disabled = false;
    }
  });
  open.addEventListener("click", async () => {
    try {
      await invoke("login_open");
      manual = true;
      show(await invoke<LoginState>("login_status"));
      code.focus();
    } catch (error) {
      failed(error);
    }
  });
  cancel.addEventListener("click", () => void invoke<LoginState>("login_cancel").then(show, failed));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void invoke("login_code", { code: code.value }).then(() => {
      code.value = "";
      note.textContent = "確かめています…";
    }, failed);
  });

  if (!isTauri()) return;
  await listen<LoginState>("login", (event) => show(event.payload));
  show(await invoke<LoginState>("login_status"));
}
