// 設定の「見せるもの」：ネムが見聞きしたことを、種類ごとに AI に見せるか決める（決定 095）。チャットの上の「見ている」の印も、ここ。
// スイッチ・記録・見分けは、バックエンド（src-tauri/src/see/）がする。
// ブラウザで開いたとき（npm run dev）は、見本を出すだけ。URL に ?see=ready を付けると、全部オンにできる見本になる。
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { DOUBLE_MS, onDelete } from "./ask-twice";
import { setupFaceWatch } from "./face-watch";
import { foldList } from "./fold";
import { AGREE, CONTENTS, SIGNS, callersText, canCamera, canShow, lookText, mark, sentText, stateText, type Caller, type Kind, type Seen, type View } from "./see-view";

/** 見分けを試すとき、ウィンドウを替えるのを待つ秒数 */
const TRY_SECONDS = 5;

const allReady = !isTauri() && new URLSearchParams(location.search).get("see") === "ready";
const sample: View = {
  on: allReady ? ["pc"] : [],
  ready: allReady ? [...CONTENTS, ...SIGNS].map(([kind]) => kind) : [],
  pausedUntil: null,
  apps: [],
  unknown: ["some-game.exe", "drawing-tool.exe"],
  brain: null,
  listening: false,
  sent: allReady ? [{ at: Date.now() / 1000 - 300, kind: "pc", why: "talked" }] : [],
};
/** ブラウザで開いたときの見本 */
const MOCK: Record<string, (args: Record<string, unknown>) => unknown> = {
  see_view: () => sample,
  see_switch: ({ kind, on }) => Object.assign(sample, { on: [...sample.on.filter((k) => k !== kind), ...(on ? [kind as Kind] : [])] }),
  see_callers: () => [{ key: "discord.exe", name: "Discord" }, { key: "tab:1", name: "Chrome の meet.google.com" }] satisfies Caller[],
  see_others: () => Object.assign(sample, { on: [...sample.on, "others"] }),
  see_pause: ({ on }) => Object.assign(sample, { pausedUntil: on ? Date.now() / 1000 + 3600 : null }),
  see_app: ({ name, show }) =>
    Object.assign(sample, {
      apps: [...sample.apps.filter((a) => a !== name), ...(show ? [name as string] : [])],
      unknown: show ? sample.unknown.filter((a) => a !== name) : [...sample.unknown, name as string],
    }),
  see_clear: () => Object.assign(sample, { sent: [] }),
  see_look: () => ({ app: "some-game.exe", seen: { seen: "hidden", why: "unknownApp" } }),
};

async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  return isTauri() ? invoke<T>(name, args) : (structuredClone(MOCK[name](args)) as T);
}

const $ = <T extends HTMLElement>(id: string) => document.querySelector<T>(`#see-${id}`)!;

function span(className: string, text: string): HTMLSpanElement {
  const element = document.createElement("span");
  element.className = className;
  element.textContent = text;
  return element;
}

export async function setupSee() {
  const status = $("status");
  const markButton = $<HTMLButtonElement>("mark");
  const pauseButton = $<HTMLButtonElement>("pause");
  const switches = new Map<Kind, { box: HTMLInputElement; waiting: HTMLElement }>();
  let paused = false;
  let listening = false;
  /** 止めた印に替わったとき */
  let pausedAt = -Infinity;
  /** 通話を聞くのを止めた印に替わったとき */
  let endedAt = -Infinity;
  /** いまの様子（カメラの開け閉めで、印を描き直す） */
  let current: View | null = null;
  /** 顔を読むためのカメラが開いているか */
  let camera = false;
  const drawMark = () => {
    const shown = current && mark(current, camera);
    markButton.hidden = !shown;
    if (shown) {
      markButton.textContent = shown.text;
      markButton.title = shown.title;
    }
  };
  /** 顔の向きの試しの数（改善 face-address がオンか、記録があるときだけ出す。決定 111） */
  const showFaceAddress = async () => {
    const s = await call<{ heard: number; unknown: number; dropped: number; nemu: number; other: number }>("face_address_summary").catch(() => null);
    $("face-address").hidden = !s || s.heard === 0;
    if (s) $("face-address").textContent = `向きの試し（流さず記録だけ）：聞いたことば ${s.heard} 件、顔が読めない ${s.unknown} 件。向きでは流すのに返事をしたもの ${s.dropped} 件（ネム宛て ${s.nemu}・違う ${s.other}・答えなし ${s.dropped - s.nemu - s.other}）`;
  };
  const watchFace = setupFaceWatch({
    status: (text) => ($("face-status").textContent = text),
    open: (open) => {
      camera = open;
      drawMark();
    },
  });
  const show = (view: View) => {
    current = view;
    if (!paused && view.pausedUntil !== null) pausedAt = performance.now();
    paused = view.pausedUntil !== null;
    if (listening && !view.listening) endedAt = performance.now();
    listening = view.listening;
    for (const [kind, { box, waiting }] of switches) {
      const ready = view.ready.includes(kind);
      box.checked = view.on.includes(kind);
      box.disabled = !ready;
      waiting.hidden = ready;
    }
    $("state").textContent = stateText(view);
    pauseButton.textContent = view.pausedUntil === null ? "ちょっと見ないで（1 時間）" : "また見せる";
    drawMark();
    if (isTauri()) watchFace(view.pausedUntil === null && view.on.includes("face"));
    if (isTauri()) void showFaceAddress();
    $<HTMLButtonElement>("now").hidden = !canShow(view);
    // カメラのボタンと映りは camera.ts。オフ・「ちょっと見ないで」になったら、そこで閉じる
    document.dispatchEvent(new CustomEvent("see-camera", { detail: canCamera(view) }));
    $("brain").hidden = view.brain === null;
    $("brain").textContent = view.brain === null ? "" : `いまの頭脳：${view.brain}`;
    $("sent").replaceChildren(...view.sent.map((sent) => Object.assign(document.createElement("li"), { className: "row-note", textContent: sentText(sent) })));
    $("sent-none").hidden = view.sent.length > 0;
    $<HTMLButtonElement>("clear").disabled = view.sent.length === 0;
    $("apps").replaceChildren(...view.apps.map((name) => appRow(name, false)), ...view.unknown.map((name) => appRow(name, true)));
    $("apps-none").hidden = view.apps.length + view.unknown.length > 0;
  };
  /** 変えて、変わったあとの様子を出す。できなければ、わけを出して、本当の様子に戻す */
  const act = async (name: string, args: Record<string, unknown> = {}) => {
    status.textContent = "";
    try {
      show(await call<View>(name, args));
    } catch (error) {
      status.textContent = String(error);
      show(await call<View>("see_view"));
    }
  };
  function appRow(name: string, unknown: boolean): HTMLLIElement {
    const item = document.createElement("li");
    item.className = "row";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button is-text is-small";
    button.textContent = unknown ? "見せてよい" : "見せない";
    button.setAttribute("aria-label", `${name} を${button.textContent}ことにする`);
    button.addEventListener("click", () => void act("see_app", { name, show: unknown }));
    const text = span("row-text", "");
    text.append(span("row-title", name), span("row-note", unknown ? "種類を知らないので、見せていません。ブラウザや、人と話すアプリなら、このままにしてください" : "見せてよいと決めたアプリ"));
    item.append(text, button);
    return item;
  }

  /** 断りの文と、いま通話していそうなところ。了解を取った 1 つを押すと、その通話だけを聞く */
  function agreeRow(): { row: HTMLElement; open: () => Promise<void>; close: () => void } {
    const row = document.createElement("div");
    row.className = "row see-agree";
    row.hidden = true;
    row.setAttribute("role", "alert");
    const text = span("row-text", "");
    const note = span("row-note", "");
    text.append(span("row-title", AGREE), note);
    const choices = span("see-callers", "");
    const close = () => void (row.hidden = true);
    const button = (label: string, className: string, press: () => void) => {
      const element = Object.assign(document.createElement("button"), { type: "button", className: `button ${className} is-small`, textContent: label });
      element.addEventListener("click", press);
      return element;
    };
    const open = async () => {
      row.hidden = false;
      note.textContent = "通話を探しています";
      const cancel = button("やめる", "is-text", close);
      choices.replaceChildren(cancel);
      const callers = await call<Caller[]>("see_callers").catch(() => []);
      note.textContent = callersText(callers);
      choices.replaceChildren(
        cancel,
        ...callers.map(({ key, name }) =>
          button(`${name} の相手に了解を取った`, "is-tonal", () => {
            close();
            void act("see_others", { agreed: true, caller: key });
          }),
        ),
        ...(callers.length === 0 ? [button("もう一度探す", "is-tonal", () => void open())] : []),
      );
    };
    row.append(text, choices);
    return { row, open, close };
  }

  for (const [list, kinds] of [["contents", CONTENTS], ["signs", SIGNS]] as const) {
    for (const [kind, { label, note, leaks }] of kinds) {
      const row = document.createElement("label");
      row.className = "row";
      const text = span("row-text", "");
      const waiting = span("row-note", "まだ作っている途中なので、オンにできません。");
      text.append(span("row-title", label), span("row-note", note));
      if (leaks) text.append(span("row-note", `防ぎきれないもの：${leaks}`));
      text.append(waiting);
      const box = document.createElement("input");
      box.type = "checkbox";
      box.className = "switch";
      box.setAttribute("role", "switch");
      // ほかの人の声は、断りの文を読んでから、別のボタンでオンにする
      const agree = kind === "others" ? agreeRow() : null;
      box.addEventListener("change", () => {
        if (agree && box.checked) {
          box.checked = false;
          void agree.open();
          return;
        }
        agree?.close();
        void act("see_switch", { kind, on: box.checked });
      });
      switches.set(kind, { box, waiting });
      row.append(text, box);
      $(list).append(row);
      if (agree) $(list).append(agree.row);
    }
  }
  foldList($("sent"), "see-sent");
  /** 止めるつもりの 2 回押しで、また見せないように、止めた直後は「また見せる」を受け付けない */
  const togglePause = () => {
    if (paused && performance.now() - pausedAt < DOUBLE_MS) return;
    void act("see_pause", { on: !paused });
  };
  // 通話の相手の声を聞いているあいだは、それだけを 1 回で止める
  markButton.addEventListener("click", () => {
    if (listening) void act("see_switch", { kind: "others", on: false });
    else if (performance.now() - endedAt >= DOUBLE_MS) togglePause();
  });
  pauseButton.addEventListener("click", togglePause);
  onDelete($<HTMLButtonElement>("clear"), () => void act("see_clear"));

  const tryButton = $<HTMLButtonElement>("try");
  const result = $("try-result");
  tryButton.addEventListener("click", async () => {
    tryButton.disabled = true;
    try {
      for (let left = TRY_SECONDS; left > 0; left--) {
        result.textContent = `${left} 秒のうちに、試したいウィンドウを前に出してください。`;
        await new Promise((done) => window.setTimeout(done, 1000));
      }
      result.textContent = lookText(await call<{ app: string; seen: Seen }>("see_look"));
      show(await call<View>("see_view"));
    } catch (error) {
      result.textContent = String(error);
    } finally {
      tryButton.disabled = false;
    }
  });

  const reload = async () => show(await call<View>("see_view"));
  if (isTauri()) void listen("see", () => void reload());
  await reload();
}
