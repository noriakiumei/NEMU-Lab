// 設定の「ネムのテンション」：話すテンションを 5 段階（-2〜2、0 がふだん）のつまみで選ぶ。
// 設定はバックエンド（src-tauri/src/tension.rs）が tension.json に残し、チャットの返事と声の話し方に使う。
// ブラウザで開いたとき（npm run dev）は、localStorage に置くだけ（返事は変わらない）。
import { invoke, isTauri } from "@tauri-apps/api/core";

const MOCK_KEY = "nemu.tension.mock";
export const TENSION_MIN = -2;
export const TENSION_MAX = 2;

/** つまみの段階の名前と説明（tension.rs の request と合わせる） */
const STEPS: Record<number, { name: string; note: string }> = {
  [-2]: { name: "かなり低め", note: "ふだんよりずっと静かに、ぼそっと短く返します。" },
  [-1]: { name: "少し低め", note: "ふだんより落ち着いて、口数が少し減ります。" },
  0: { name: "ふだん", note: "キャラ設定のままのテンションです。" },
  1: { name: "少し高め", note: "ふだんより少し明るく、乗り気で返します。" },
  2: { name: "かなり高め", note: "ふだんよりずっと元気に返し、自分からも話を広げます。" },
};
const COMMON = "次の返事から変わります。変わるのはテンションだけで、一人称や口調はそのままです。声の眠そうな話し方も、少し変わります。";

/** どんな値も、-2〜2 の整数にする（読めない値はふだん） */
export function tensionStep(value: unknown): number {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(TENSION_MAX, Math.max(TENSION_MIN, n)) : 0;
}

export function tensionName(step: number): string {
  return STEPS[tensionStep(step)].name;
}

async function readStep(): Promise<number> {
  if (!isTauri()) return tensionStep(localStorage.getItem(MOCK_KEY) ?? 0);
  return tensionStep(await invoke<number>("tension_level").catch(() => 0));
}

export async function setupTensionSettings() {
  const slider = document.querySelector<HTMLInputElement>("#tension")!;
  const value = document.querySelector<HTMLOutputElement>("#tension-value")!;
  const note = document.querySelector<HTMLElement>("#tension-note")!;
  const status = document.querySelector<HTMLElement>("#tension-status")!;

  const show = (step: number) => {
    slider.value = String(step);
    slider.setAttribute("aria-valuetext", STEPS[step].name);
    value.textContent = STEPS[step].name;
    note.textContent = `${STEPS[step].note}${COMMON}`;
  };
  let current = await readStep();
  show(current);

  // 動かしているあいだは表示だけ変え、離したときに残す
  slider.addEventListener("input", () => show(tensionStep(slider.value)));
  slider.addEventListener("change", async () => {
    const next = tensionStep(slider.value);
    status.textContent = "";
    try {
      if (isTauri()) await invoke("set_tension_level", { level: next });
      else localStorage.setItem(MOCK_KEY, String(next));
      current = next;
    } catch (error) {
      console.error(error);
      status.textContent = "テンションの設定を変えられませんでした";
    }
    show(current);
  });
}
