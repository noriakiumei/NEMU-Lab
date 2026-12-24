// 設定の「ネムの踊り」：動画か動きの記録から踊りを覚えさせ、どの曲で踊るかを選ぶ。
// 覚えるのは、この画面の中（dance/learn.ts・dance/video-frame.ts）。残すのはバックエンド（src-tauri/src/dances.rs）。
// ブラウザで開いたとき（npm run dev）は、画面を閉じるまで覚えているだけ。
import { invoke, isTauri } from "@tauri-apps/api/core";
import { allDances, type Dance, type DanceSong } from "./dance/dance";
import firstDances from "./dance/first-dances.json";
import { beatOfMotion, beatOfSound, learnDance, type Learned, type Skeleton } from "./dance/learn";

const FIRST = new Set(firstDances.map((d) => d.id));
let mock: Dance[] = [];

async function save(dance: Dance): Promise<unknown[]> {
  if (isTauri()) return invoke<unknown[]>("dance_save", { dance });
  return (mock = [...mock.filter((d) => d.id !== dance.id), dance]);
}
async function remove(id: string): Promise<unknown[]> {
  if (isTauri()) return invoke<unknown[]>("dance_remove", { id });
  return (mock = mock.filter((d) => d.id !== id));
}

/** 音から拍が読めたとみなす、はっきりさ */
const SOUND_SURE = 0.1;
/** 動きだけから読んだテンポを、そのまま信じてよいはっきりさ。合っていた区間は 0.3 以上、違ったときは 0.1 くらいだった（決定 052） */
const MOTION_SURE = 0.25;

/** ファイルから踊りを覚える。bpm は、使う人が入れたテンポ（なければ、音か動きから推定する） */
export async function learnFile(file: File, bpm: number | undefined, progress: (done: number) => void, signal: AbortSignal): Promise<{ learned: Learned; unsure: boolean }> {
  const byMotion = (skeleton: Skeleton) => {
    const beat = beatOfMotion(skeleton, bpm);
    return { learned: learnDance(skeleton, beat), unsure: bpm === undefined && beat.sure < MOTION_SURE };
  };
  if (/\.bvh$/i.test(file.name)) {
    const { readBvh } = await import("./dance/bvh");
    const skeleton = readBvh(await file.text());
    signal.throwIfAborted();
    return byMotion(skeleton);
  }
  const [{ readVideoAlone }, { readSound }] = await Promise.all([import("./dance/video-frame"), import("./dance/video")]);
  const skeleton = await readVideoAlone(file, progress, signal);
  const sound = await readSound(file);
  signal.throwIfAborted();
  const beat = sound && beatOfSound(sound.samples, sound.rate, bpm);
  return beat && beat.sure >= SOUND_SURE ? { learned: learnDance(skeleton, beat), unsure: false } : byMotion(skeleton);
}

const songName = (song: DanceSong) => (song.artist ? `${song.title}（${song.artist}）` : song.title);
const same = (a: DanceSong, b: DanceSong) => a.title === b.title && a.artist === b.artist;

export async function setupDanceSettings() {
  const list = document.querySelector<HTMLElement>("#dances")!;
  const file = document.querySelector<HTMLInputElement>("#dance-file")!;
  const learn = document.querySelector<HTMLButtonElement>("#dance-learn")!;
  const stop = document.querySelector<HTMLButtonElement>("#dance-stop")!;
  const tempo = document.querySelector<HTMLInputElement>("#dance-bpm")!;
  const from = document.querySelector<HTMLInputElement>("#dance-from")!;
  const status = document.querySelector<HTMLElement>("#dance-status")!;
  let songs: DanceSong[] = [];
  let working: AbortController | null = null;

  const change = async (work: Promise<unknown[]>, failed: string) => {
    try {
      show(await work);
      status.textContent = "";
    } catch (error) {
      console.error(error);
      status.textContent = failed;
    }
  };

  const button = (text: string, label: string, run: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "button is-text";
    b.textContent = text;
    b.setAttribute("aria-label", label);
    b.addEventListener("click", run);
    return b;
  };

  function item(dance: Dance): HTMLElement {
    const box = document.createElement("div");
    box.className = "dance";
    const keep = (part: Partial<Dance>) => void change(save({ ...dance, ...part }), "踊りの設定を変えられませんでした");

    const head = document.createElement("div");
    head.className = "row";
    const words = document.createElement("span");
    words.className = "row-text";
    const title = document.createElement("span");
    title.className = "row-title";
    title.textContent = dance.name;
    const note = document.createElement("span");
    note.className = "row-note";
    note.textContent = `${Math.round(dance.bpm)} BPM・${dance.beats} 拍${FIRST.has(dance.id) ? "・はじめから入っている踊り" : `・${dance.source}`}`;
    if (FIRST.has(dance.id)) note.title = dance.source;
    words.append(title, note);
    const acts = document.createElement("span");
    acts.className = "button-row";
    if (isTauri()) acts.append(button("踊ってみる", `「${dance.name}」を踊ってみる`, () => void invoke("dance_try", { id: dance.id }).catch(console.error)));
    if (!FIRST.has(dance.id)) {
      acts.append(button("忘れる", `「${dance.name}」を忘れる`, () => {
        if (window.confirm(`「${dance.name}」を忘れますか？もう一度踊るには、覚え直しが要ります。`)) void change(remove(dance.id), "踊りを忘れられませんでした");
      }));
    }
    head.append(words, acts);

    const any = document.createElement("label");
    any.className = "row";
    const anyTitle = document.createElement("span");
    anyTitle.className = "row-title";
    anyTitle.textContent = "どの曲でも、ときどき踊る";
    const check = document.createElement("input");
    check.type = "checkbox";
    check.className = "switch";
    check.setAttribute("role", "switch");
    check.checked = dance.any;
    check.addEventListener("change", () => keep({ any: check.checked }));
    any.append(anyTitle, check);

    const chosen = document.createElement("div");
    chosen.className = "dance-songs";
    for (const song of dance.songs) {
      const line = document.createElement("span");
      line.className = "dance-song";
      const name = document.createElement("span");
      name.textContent = songName(song);
      line.append(name, button("外す", `「${songName(song)}」では踊らないようにする`, () => keep({ songs: dance.songs.filter((s) => !same(s, song)) })));
      chosen.append(line);
    }
    const rest = songs.filter((song) => !dance.songs.some((s) => same(s, song)));
    const select = document.createElement("select");
    select.className = "select is-small";
    select.setAttribute("aria-label", `「${dance.name}」を必ず踊る曲を足す`);
    select.add(new Option(rest.length > 0 ? "必ず踊る曲を足す…" : "聞いた曲がまだありません", ""));
    rest.forEach((song, i) => select.add(new Option(songName(song), String(i))));
    select.disabled = rest.length === 0;
    select.addEventListener("change", () => {
      const song = rest[Number(select.value)];
      if (select.value && song) keep({ songs: [...dance.songs, song] });
    });
    chosen.append(select);
    box.append(head, any, chosen);
    return box;
  }

  function show(saved: unknown[]) {
    list.replaceChildren(...allDances(saved, firstDances).map(item));
  }

  const load = async () => {
    try {
      songs = isTauri() ? await invoke<DanceSong[]>("dance_songs") : [{ title: "見本の曲", artist: "見本" }];
      show(isTauri() ? await invoke<unknown[]>("dances_list") : mock);
    } catch (error) {
      console.error(error);
      status.textContent = "踊りを読めませんでした";
    }
  };

  learn.addEventListener("click", () => file.click());
  stop.addEventListener("click", () => working?.abort());
  file.addEventListener("change", async () => {
    const picked = file.files?.[0];
    file.value = "";
    if (!picked || working) return;
    working = new AbortController();
    learn.disabled = true;
    stop.hidden = false;
    status.textContent = "踊りを見ています…";
    try {
      const bpm = tempo.value ? Number(tempo.value) : undefined;
      if (bpm !== undefined && !(bpm >= 40 && bpm <= 240)) throw new Error("テンポは 40〜240 で入れてください");
      const { learned, unsure } = await learnFile(picked, bpm, (done) => (status.textContent = `踊りを見ています…（${Math.round(done * 100)}%）`), working.signal);
      // 計算のあいだに押された「やめる」が届くのを待ってから、残す
      await new Promise((done) => setTimeout(done));
      working.signal.throwIfAborted();
      const name = picked.name.replace(/\.[^.]*$/, "").slice(0, 60) || "踊り";
      const dance: Dance = { version: 1, id: `dance-${Date.now().toString(36)}`, name, any: true, songs: [], source: [picked.name.slice(0, 120), from.value.trim().slice(0, 160)].filter(Boolean).join("・"), ...learned };
      show(await save(dance));
      tempo.value = "";
      from.value = "";
      status.textContent = `「${name}」を覚えました（${Math.round(learned.bpm)} BPM・${learned.beats} 拍）。${unsure ? "テンポがはっきり読めませんでした。拍に合わないときは" : "テンポが違うときは"}、忘れてから、テンポを入れて覚え直してください。`;
    } catch (error) {
      const stopped = working.signal.aborted;
      if (!stopped) console.error(error);
      status.textContent = stopped ? "覚えるのをやめました" : error instanceof Error || typeof (error as Error)?.message === "string" ? (error as Error).message : "踊りを覚えられませんでした";
    } finally {
      working = null;
      learn.disabled = false;
      stop.hidden = true;
    }
  });
  // 曲の候補は、開いているあいだにも増えるので、選ぶ前に読み直す
  list.addEventListener("pointerenter", () => {
    if (!list.contains(document.activeElement)) void load();
  });
  await load();
}
