import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { readPartners, savePartner } from "./cue-partners";
import type { CueConfig, CuePartner, CueSnapshot } from "./cue-session";
import { makeCueTopics } from "./cue-topics";

export async function setupCueSettings(desktop: boolean) {
  if (!desktop) return;
  const stop = document.querySelector<HTMLButtonElement>("#cue-stop")!;
  const start = document.querySelector<HTMLButtonElement>("#cue-start")!;
  const form = document.querySelector<HTMLFormElement>("#cue-form")!;
  const savedLabel = document.querySelector<HTMLLabelElement>("#cue-saved-label")!;
  const saved = document.querySelector<HTMLSelectElement>("#cue-saved")!;
  const name = document.querySelector<HTMLInputElement>("#cue-name")!;
  const features = document.querySelector<HTMLTextAreaElement>("#cue-features")!;
  const save = document.querySelector<HTMLInputElement>("#cue-save")!;
  const info = document.querySelector<HTMLElement>("#cue-status")!;

  let snapshot: CueSnapshot | undefined;
  let busy = false;
  let partners: CuePartner[] = [];

  function showStatus(next: CueSnapshot) {
    if (snapshot && next.revision <= snapshot.revision) return;
    // 沈黙の通知が届いても、編集中の入力や案内はそのままにする。
    const before = snapshot;
    snapshot = next;
    if (before && Boolean(before.config) === Boolean(next.config) && before.unavailable === next.unavailable) return;
    if (!before && next.config) {
      name.value = next.config.name;
      features.value = next.config.features;
      save.checked = next.config.save;
    }
    stop.hidden = !next.config;
    start.textContent = next.config ? "変更を反映" : "カンペを始める";
    const controls = "「！」をクリックするとカンペが出るよ。カンペをクリックすると次のお題に変わるよ。";
    const trigger = next.unavailable
      ? "音量を取得できません。NEMU. をクリックすると「！」が出ます。"
      : "NEMU. をクリックしても「！」を出せます。";
    info.textContent = next.config ? `${controls} ${trigger}` : "";
  }

  function refreshPartners() {
    partners = readPartners();
    saved.replaceChildren(
      new Option("選択してください", ""),
      ...partners.map((p, index) => new Option(p.name || p.features.split("\n")[0], String(index))),
    );
    savedLabel.hidden = partners.length === 0;
  }

  async function configure(config: CueConfig | null) {
    if (busy) return false;
    busy = true;
    stop.disabled = start.disabled = true;
    try {
      await invoke("configure_cue", { config });
      return true;
    } catch {
      info.textContent = "カンペの設定を変更できませんでした。";
      return false;
    } finally {
      busy = false;
      stop.disabled = start.disabled = false;
    }
  }

  stop.addEventListener("click", async () => {
    if (await configure(null)) form.reset();
  });

  saved.addEventListener("change", () => {
    const partner = saved.value === "" ? undefined : partners[Number(saved.value)];
    name.value = partner?.name ?? "";
    features.value = partner?.features ?? "";
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (start.disabled || busy) return;
    const partner = { name: name.value.trim(), features: features.value.trim() };
    const keep = save.checked && Boolean(partner.name || partner.features);
    const topics = makeCueTopics(partner.features);
    const previous = saved.value !== "" ? partners[Number(saved.value)] : snapshot?.config;
    if (await configure({ ...partner, topics, save: keep }) && keep) {
      try {
        savePartner(partners, partner, previous);
        refreshPartners();
      } catch {
        info.textContent = "相手の情報を保存できませんでした。今回のカンペでは使えます。";
      }
    }
  });

  try {
    refreshPartners();
    await listen<CueSnapshot>("cue-session", ({ payload }) => showStatus(payload));
    showStatus(await invoke<CueSnapshot>("cue_status"));
    start.disabled = false;
  } catch {
    info.textContent = "カンペの状態を取得できませんでした。";
  }
}
