import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { asDance, learnFile } from "./learn-file";

// 使う人が PC を使っていないあいだに、練習のフォルダのファイルから踊りを覚える（いつ・どれを読むかは src-tauri/src/dances/practice.rs が決める）

export async function practiceDances() {
  if (!isTauri()) return;
  let working: AbortController | null = null;
  // 使う人が戻ってきたら、途中でもやめる
  await listen("dance-practice-stop", () => working?.abort());
  await listen<string>("dance-practice", async ({ payload: name }) => {
    if (working) return;
    const mine = (working = new AbortController());
    let dance = null;
    let unsure = false;
    try {
      const file = new File([await invoke<ArrayBuffer>("dance_practice_read", { name })], name);
      const found = await learnFile(file, undefined, () => {}, mine.signal);
      unsure = found.unsure;
      // テンポがはっきり読めなかったものは、どの曲でも踊ることにはしない（曲を選べば踊る）
      dance = { ...asDance(name, found.learned), any: !unsure };
    } catch (error) {
      if (!mine.signal.aborted) console.error("踊りを覚えられなかった", error);
    } finally {
      working = null;
    }
    await invoke("dance_practice_done", { name, dance, stopped: dance === null && mine.signal.aborted, unsure }).catch(console.error);
  });
}
