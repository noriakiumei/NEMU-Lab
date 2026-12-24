// 設定の「ネムの性格」：話し方の度合いを、項目ごとに 5 段階（-2〜2、0 がふだん）のつまみで選ぶ。
// 設定はバックエンド（src-tauri/src/dials.rs）が dials.json に残し、チャットの返事（テンションは声の話し方にも）に使う。
// ブラウザで開いたとき（npm run dev）は、localStorage に置くだけ（返事は変わらない）。
import { invoke, isTauri } from "@tauri-apps/api/core";
import { syncSlider } from "./ui";

const MOCK_KEY = "nemu.dials.mock";
export const DIAL_MIN = -2;
export const DIAL_MAX = 2;

export type Dial = { id: string; name: string; low: string; high: string; note: string };

/** つまみの並び。id は dials.rs の DIALS と同じにする（dial-settings.test.mjs が見る） */
export const DIALS: readonly Dial[] = [
  { id: "tension", name: "テンション", low: "低い", high: "高い", note: "元気さとリアクションの大きさ。声の眠そうな話し方も、少し変わります。" },
  { id: "talk", name: "口数", low: "少ない", high: "多い", note: "返事の長さと、自分から話を広げるか。" },
  { id: "sharp", name: "毒舌", low: "言わない", high: "よく言う", note: "つっこみや皮肉の多さ。" },
  { id: "sweet", name: "甘え", low: "そっけない", high: "よく甘える", note: "なつき方と、かまってほしそうにするか。" },
  { id: "joke", name: "冗談", low: "言わない", high: "よく言う", note: "冗談やボケの多さ。" },
  { id: "care", name: "気づかい", low: "しない", high: "よくする", note: "体調や無理を気にかけることばの多さ。" },
  { id: "ask", name: "質問", low: "しない", high: "よく聞く", note: "あなたのことを聞き返す多さ。" },
  { id: "open", name: "素直さ", low: "照れ隠し", high: "すなお", note: "うれしい・ありがとうを、そのまま言うか。" },
];

const STEP_NAMES: Record<number, string> = { [-2]: "かなり控えめ", [-1]: "少し控えめ", 0: "ふだん", 1: "少し強め", 2: "かなり強め" };

/** どんな値も、-2〜2 の整数にする（読めない値はふだん） */
export function dialStep(value: unknown): number {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(DIAL_MAX, Math.max(DIAL_MIN, n)) : 0;
}

export function dialStepName(step: number): string {
  return STEP_NAMES[dialStep(step)];
}

/** 保存された値（id → 段階）を、いまのつまみの並びに合わせる。知らない id は捨て、ない id はふだん */
export function dialLevels(saved: unknown): Record<string, number> {
  const from = saved && typeof saved === "object" ? (saved as Record<string, unknown>) : {};
  return Object.fromEntries(DIALS.map((dial) => [dial.id, dialStep(from[dial.id] ?? 0)]));
}

async function readLevels(): Promise<Record<string, number>> {
  if (isTauri()) return dialLevels(await invoke("dials_get").catch(() => ({})));
  try {
    return dialLevels(JSON.parse(localStorage.getItem(MOCK_KEY) ?? "{}"));
  } catch {
    return dialLevels({});
  }
}

/** つまみ `id` を `level` にして残す。残せなかったら、前の段階に戻して投げる */
async function saveLevel(levels: Record<string, number>, id: string, level: number) {
  const before = levels[id];
  levels[id] = level;
  try {
    if (isTauri()) await invoke("dial_set", { id, level });
    else localStorage.setItem(MOCK_KEY, JSON.stringify(levels));
  } catch (error) {
    if (levels[id] === level) levels[id] = before;
    throw error;
  }
}

export async function setupDialSettings() {
  const list = document.querySelector<HTMLElement>("#dials")!;
  const reset = document.querySelector<HTMLButtonElement>("#dials-reset")!;
  const status = document.querySelector<HTMLElement>("#dials-status")!;
  const levels = await readLevels();
  const shows = new Map<string, (step: number) => void>();

  for (const dial of DIALS) {
    const item = document.createElement("div");
    item.className = "dial";
    const head = document.createElement("div");
    head.className = "slider-head";
    const label = document.createElement("label");
    label.className = "row-title";
    label.htmlFor = `dial-${dial.id}`;
    label.textContent = dial.name;
    const value = document.createElement("output");
    value.className = "slider-value";
    value.htmlFor.add(`dial-${dial.id}`);
    head.append(label, value);
    const slider = document.createElement("input");
    slider.id = `dial-${dial.id}`;
    slider.className = "slider";
    slider.type = "range";
    slider.min = String(DIAL_MIN);
    slider.max = String(DIAL_MAX);
    slider.step = "1";
    const scale = document.createElement("div");
    scale.className = "slider-scale";
    scale.setAttribute("aria-hidden", "true");
    for (const text of [dial.low, dial.high]) {
      const end = document.createElement("span");
      end.textContent = text;
      scale.append(end);
    }
    const note = document.createElement("p");
    note.className = "row-note";
    note.textContent = dial.note;
    item.append(head, slider, scale, note);
    list.append(item);

    const show = (step: number) => {
      slider.value = String(step);
      syncSlider(slider);
      slider.setAttribute("aria-valuetext", STEP_NAMES[step]);
      value.textContent = STEP_NAMES[step];
    };
    shows.set(dial.id, show);
    show(levels[dial.id]);

    // 動かしているあいだは表示だけ変え、離したときに残す
    slider.addEventListener("input", () => show(dialStep(slider.value)));
    slider.addEventListener("change", async () => {
      const next = dialStep(slider.value);
      status.textContent = "";
      try {
        await saveLevel(levels, dial.id, next);
      } catch (error) {
        console.error(error);
        status.textContent = `${dial.name}の設定を変えられませんでした`;
      }
      show(levels[dial.id]);
    });
  }

  reset.addEventListener("click", async () => {
    status.textContent = "";
    for (const dial of DIALS) {
      if (levels[dial.id] === 0) continue;
      try {
        await saveLevel(levels, dial.id, 0);
      } catch (error) {
        console.error(error);
        status.textContent = `${dial.name}の設定を変えられませんでした`;
      }
      shows.get(dial.id)?.(levels[dial.id]);
    }
  });
}
