// 設定の「声」のタブの「文字にするモデル」（NEMU-Lab #107）。モデルの名前・大きさ・説明は、バックエンド（hear/model.rs）から来る
import { invoke } from "@tauri-apps/api/core";
import { formatSize } from "./pc-care-view";

export type HearModel = { id: string; name: string; note: string; license: string; source: string; size: number; ready: boolean; got: number };
export type HearModels = { active: string; models: HearModel[]; running: string | null; loading: boolean; error: string | null };

/** 進み具合を見に行く間隔（ミリ秒） */
const POLL = 700;

/** 選んでいるモデル（picked）についての文：説明と、進み具合・失敗 */
export function modelNote(state: HearModels, picked: string): string {
  const model = state.models.find((m) => m.id === picked);
  if (!model) return "";
  if (state.running !== null) {
    if (state.loading) return `${model.name} を読み込んでいます…`;
    if (model.got >= model.size) return `${model.name} の中身を確かめています…`;
    return `取っています… ${formatSize(model.got)} / ${formatSize(model.size)}。終わるまでは、いまのモデルで聞き取ります。`;
  }
  const error = state.error ? `替えられませんでした。（${state.error}）` : "";
  const from = model.ready ? "" : `まだ入っていません。ライセンス：${model.license}・配布元：${model.source}`;
  return [error, model.note, from].filter(Boolean).join(" ");
}

export async function setupHearModel() {
  const field = document.querySelector<HTMLElement>("#hear-model-field")!;
  const select = document.querySelector<HTMLSelectElement>("#hear-model")!;
  const note = document.querySelector<HTMLElement>("#hear-model-note")!;
  const bar = document.querySelector<HTMLElement>("#hear-model-bar")!;
  const start = document.querySelector<HTMLButtonElement>("#hear-model-start")!;
  const stop = document.querySelector<HTMLButtonElement>("#hear-model-stop")!;
  let state: HearModels | null = null;
  let timer = 0;
  const show = () => {
    field.hidden = !state;
    if (!state) return;
    const picked = state.models.find((m) => m.id === select.value);
    const running = state.running !== null;
    select.disabled = running;
    note.textContent = modelNote(state, select.value);
    bar.hidden = !running;
    bar.style.setProperty("--share", `${picked && picked.size ? (picked.got / picked.size) * 100 : 0}%`);
    // 取り終えたあとで失敗したときは、選び直さなくても、もう一度できるように出す
    const again = Boolean(picked?.ready && state.error && picked.id !== state.active);
    start.hidden = running || !picked || (picked.ready && !again);
    start.textContent = again ? "もう一度替える" : `入れて使う（${formatSize(picked?.size ?? 0)} を取る）`;
    stop.hidden = !running || state.loading;
    if (!running) stop.disabled = false;
  };
  const look = async () => {
    window.clearTimeout(timer);
    const was = state?.running ?? null;
    state = await invoke<HearModels | null>("hear_models").catch(() => null);
    if (state && !select.options.length) select.replaceChildren(...state.models.map((m) => new Option(m.name, m.id)));
    // 替え終わったら・やめたら、使っているモデルを選んだ形に戻す。失敗したときは、理由を見せるためそのまま
    if (state && (state.running !== null || !select.value || !was || !state.error)) select.value = state.running ?? state.active;
    show();
    if (state && state.running !== null) timer = window.setTimeout(() => void look(), POLL);
  };
  const use = async () => {
    let trouble = "";
    await invoke("hear_model_set", { id: select.value }).catch((error) => (trouble = String(error)));
    await look();
    if (trouble) note.textContent = trouble;
  };
  select.addEventListener("change", () => {
    if (state) state.error = null;
    const picked = state?.models.find((m) => m.id === select.value);
    // 入っているものは、選んだらすぐ替える。大きいものを取るのは、ボタンを押したときだけ
    if (picked?.ready && picked.id !== state?.active) void use();
    else show();
  });
  start.addEventListener("click", () => void use());
  stop.addEventListener("click", () => {
    stop.disabled = true;
    void invoke("hear_model_stop");
  });
  await look();
}
