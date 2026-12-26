// 設定の「ネムの踊り」：動画・動きの記録・MMD のモーションから踊りを覚えさせ、どの曲で踊るか、自分からどのくらい覚えるかを選ぶ。
// 覚えるのは、この画面の中（dance/learn-file.ts）。残すのはバックエンド（src-tauri/src/dances.rs）。
// ブラウザで開いたとき（npm run dev）は、画面を閉じるまで覚えているだけ。
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { allDances, type Dance, type DancePart, type DanceSong, readStarts, writeStarts } from "./dance/dance";
import { builtInDances } from "./dance/built-in";
import { asDance, learnFile } from "./dance/learn-file";

const FIRST = new Set(builtInDances.map((d) => d.id));
let mock: Dance[] = [];

async function save(dance: Dance): Promise<unknown[]> {
  if (isTauri()) return invoke<unknown[]>("dance_save", { dance });
  const others = mock.filter((d) => d.id !== dance.id).map((d) => ({ ...d, songs: d.songs.filter((s) => !dance.songs.some((x) => same(x, s))) }));
  return (mock = [...others, dance]);
}
async function remove(id: string): Promise<unknown[]> {
  if (isTauri()) return invoke<unknown[]>("dance_remove", { id });
  return (mock = mock.filter((d) => d.id !== id));
}

/** 踊るところの呼び名 */
const PARTS: [DancePart, string][] = [["full", "フルで踊る"], ["hype", "サビだけ"], ["some", "一部だけ"]];

/** 「自分から覚える」の度合いの呼び名（src-tauri/src/dances/practice.rs の PLAYS・PER_DAY と同じ並び） */
const LEVELS = [
  "自分からは覚えません。",
  "8 回聞いた曲から。1 日に 1 曲まで。",
  "5 回聞いた曲から。1 日に 2 曲まで。",
  "3 回聞いた曲から。1 日に 4 曲まで。",
  "2 回聞いた曲から。1 日に 8 曲まで。",
];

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
  /** 「曲に合わせて踊る」を開いたところの、曲ごとの一覧 */
  const book = document.querySelector<HTMLElement>("#dance-songs")!;
  const bookStatus = document.querySelector<HTMLElement>("#dance-songs-status")!;
  let songs: DanceSong[] = [];
  let working: AbortController | null = null;

  const change = async (work: Promise<unknown[]>, failed: string) => {
    try {
      show(await work);
      status.textContent = bookStatus.textContent = "";
    } catch (error) {
      console.error(error);
      // 選んだ欄が、変わったように見えたままにならないように戻す
      await load();
      status.textContent = bookStatus.textContent = failed;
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

  /** 踊るところ（フル・サビだけ・一部だけ）を選ぶ。サビだけなら、サビの始まりも書ける */
  function partFields(dance: Dance, song: DanceSong): HTMLElement[] {
    const select = document.createElement("select");
    select.className = "select is-small";
    select.setAttribute("aria-label", `「${songName(song)}」の踊るところ`);
    for (const [part, name] of PARTS) select.add(new Option(name, part, false, part === (song.part ?? "full")));
    select.addEventListener("change", () => {
      const { part: _, ...rest } = song;
      const next: DanceSong = select.value === "full" ? rest : { ...rest, part: select.value as "hype" | "some" };
      void change(save({ ...dance, songs: dance.songs.map((s) => (same(s, song) ? next : s)) }), "踊るところを変えられませんでした");
    });
    if (song.part !== "hype") return [select];
    const at = document.createElement("input");
    at.className = "input is-small dance-starts";
    at.placeholder = "サビの始まり（例 1:02、2:45）";
    at.title = "曲の何分何秒でサビが始まるか。書くと、サビの頭から踊ります。動画から覚えた踊りは、空でも、音を聞き分けて踊り、分かった時刻をここに書き足します。ほかは、音の大きさでサビを見分けます";
    at.setAttribute("aria-label", `「${songName(song)}」のサビの始まり`);
    at.value = at.defaultValue = writeStarts(song.at ?? []);
    at.addEventListener("change", () => {
      const starts = readStarts(at.value);
      at.setAttribute("aria-invalid", String(starts === null));
      if (!starts) {
        status.textContent = bookStatus.textContent = "サビの始まりは「1:02、2:45」のように書いてください";
        return;
      }
      const { at: _, ...rest } = song;
      const next: DanceSong = starts.length > 0 ? { ...rest, at: starts } : rest;
      void change(save({ ...dance, songs: dance.songs.map((s) => (same(s, song) ? next : s)) }), "サビの始まりを変えられませんでした");
    });
    return [select, at];
  }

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

    const chosen = document.createElement("div");
    chosen.className = "dance-songs";
    for (const song of dance.songs) {
      const line = document.createElement("span");
      line.className = "dance-song";
      const name = document.createElement("span");
      name.textContent = songName(song) + (song.own ? "・ネムが選んだ" : "");
      line.append(name, ...partFields(dance, song), button("外す", `「${songName(song)}」では踊らないようにする`, () => keep({ songs: dance.songs.filter((s) => !same(s, song)) })));
      chosen.append(line);
    }
    const rest = songs.filter((song) => !dance.songs.some((s) => same(s, song)));
    const select = document.createElement("select");
    select.className = "select is-small";
    select.setAttribute("aria-label", `「${dance.name}」を踊る曲を足す`);
    select.add(new Option(rest.length > 0 ? "踊る曲を足す…" : "聞いた曲がまだありません", ""));
    rest.forEach((song, i) => select.add(new Option(songName(song), String(i))));
    select.disabled = rest.length === 0;
    select.addEventListener("change", () => {
      const song = rest[Number(select.value)];
      if (select.value && song) keep({ songs: [...dance.songs, song] });
    });
    chosen.append(select);
    box.append(head, chosen);
    return box;
  }

  /** 曲ごとの一覧の 1 行：どの踊りを、どこで踊るか */
  function songItem(dance: Dance, song: DanceSong, dances: Dance[]): HTMLElement {
    const box = document.createElement("div");
    box.className = "row";
    const words = document.createElement("span");
    words.className = "row-text";
    const title = document.createElement("span");
    title.className = "row-title";
    title.textContent = songName(song);
    const note = document.createElement("span");
    note.className = "row-note";
    note.textContent = song.own ? "ネムが選んだ" : "自分で選んだ";
    words.append(title, note);
    const acts = document.createElement("span");
    acts.className = "button-row";
    const which = document.createElement("select");
    which.className = "select is-small";
    which.setAttribute("aria-label", `「${songName(song)}」で踊る踊り`);
    for (const d of dances) which.add(new Option(d.name, d.id, false, d.id === dance.id));
    which.addEventListener("change", () => {
      const next = dances.find((d) => d.id === which.value);
      // ほかの踊りからは、保存するときに外れる（1 つの曲で踊るのは 1 つだけ）
      const { own: _, ...chosen } = song;
      if (next) void change(save({ ...next, songs: [...next.songs.filter((s) => !same(s, song)), chosen] }), "踊りを変えられませんでした");
    });
    acts.append(which, ...partFields(dance, song));
    if (isTauri()) acts.append(button("踊ってみる", `「${songName(song)}」の踊りを踊ってみる`, () => void invoke("dance_try", { id: dance.id }).catch(console.error)));
    acts.append(button("外す", `「${songName(song)}」では踊らないようにする`, () => void change(save({ ...dance, songs: dance.songs.filter((s) => !same(s, song)) }), "曲を外せませんでした")));
    box.append(words, acts);
    return box;
  }

  function show(saved: unknown[]) {
    const dances = allDances(saved, builtInDances);
    list.replaceChildren(...dances.map(item));
    const rows = dances.flatMap((dance) => dance.songs.map((song) => songItem(dance, song, dances)));
    if (rows.length === 0) {
      const empty = document.createElement("p");
      empty.className = "row-note";
      empty.textContent = "踊れる曲は、まだありません。「記憶」の「ネムの踊り」で踊る曲を選ぶか、「自分から覚える」を「しない」のほかにすると増えます。";
      rows.push(empty);
    }
    book.replaceChildren(...rows);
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

  const level = document.querySelector<HTMLSelectElement>("#dance-level")!;
  const levelNote = document.querySelector<HTMLElement>("#dance-level-note")!;
  const last = document.querySelector<HTMLElement>("#dance-last")!;
  const showLevel = () => (levelNote.textContent = LEVELS[Number(level.value)] ?? "");
  const loadLevel = async () => {
    if (isTauri()) {
      const now = await invoke<{ level: number; last: string }>("dance_learning");
      level.value = String(now.level);
      last.textContent = now.last && `さいごに：${now.last}`;
    }
    showLevel();
  };
  level.addEventListener("change", async () => {
    showLevel();
    try {
      if (isTauri()) await invoke("dance_learning_set", { level: Number(level.value) });
    } catch (error) {
      console.error(error);
      status.textContent = "度合いを変えられませんでした";
      await loadLevel().catch(console.error);
    }
  });
  const watch = document.querySelector<HTMLInputElement>("#dance-watch")!;
  const loadWatch = async () => {
    if (isTauri()) watch.checked = await invoke<boolean>("dance_watching");
  };
  watch.addEventListener("change", async () => {
    try {
      if (isTauri()) await invoke("dance_watching_set", { on: watch.checked });
    } catch (error) {
      console.error(error);
      status.textContent = "「見て覚える」を変えられませんでした";
      await loadWatch().catch(console.error);
    }
  });
  const hear = document.querySelector<HTMLInputElement>("#dance-hear")!;
  const loadHear = async () => {
    if (isTauri()) hear.checked = await invoke<boolean>("dance_hearing");
  };
  hear.addEventListener("change", async () => {
    try {
      if (isTauri()) await invoke("dance_hearing_set", { on: hear.checked });
    } catch (error) {
      console.error(error);
      status.textContent = "「音で曲を聞き分ける」を変えられませんでした";
      await loadHear().catch(console.error);
    }
  });
  document.querySelector("#dance-folder")!.addEventListener("click", () => {
    if (isTauri()) void invoke("dance_practice_open").catch((error) => {
      console.error(error);
      status.textContent = "練習のフォルダを開けませんでした";
    });
  });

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
      const found = await learnFile(picked, bpm, (done) => (status.textContent = `踊りを見ています…（${Math.round(done * 100)}%）`), working.signal);
      // 計算のあいだに押された「やめる」が届くのを待ってから、残す
      await new Promise((done) => setTimeout(done));
      working.signal.throwIfAborted();
      const { learned, unsure } = found;
      const dance = asDance(picked.name, found, from.value);
      show(await save(dance));
      tempo.value = "";
      from.value = "";
      status.textContent = `「${dance.name}」を覚えました（${Math.round(learned.bpm)} BPM・${learned.beats} 拍）。下で踊る曲を選ぶと、その曲で踊ります。${unsure ? "テンポがはっきり読めませんでした。拍に合わないときは" : "テンポが違うときは"}、忘れてから、テンポを入れて覚え直してください。`;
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
  // NEMU. が自分から覚えたとき・「忘れて」と言われたときも、古い一覧のまま直して上書きしないように、読み直す
  if (isTauri()) {
    // 欄に書いている途中なら、書きかけを消さないように、欄を離れてから読み直す（サビを聞き分けたときにも届くので、曲を聞きながら書いていることがある）
    // 待つのは、サビの始まりの欄（踊りの一覧と、曲ごとの一覧の両方にある）に、描いたときと違う文字が入っているあいだだけ
    let waiting = false;
    const writing = () => {
      const at = document.activeElement;
      return at instanceof HTMLInputElement && at.classList.contains("dance-starts") && at.value !== at.defaultValue;
    };
    const reload = () => {
      waiting = writing();
      if (!waiting) void load();
    };
    for (const part of [list, book]) part.addEventListener("focusout", () => setTimeout(() => waiting && reload()));
    await listen("dances-changed", () => {
      reload();
      void loadLevel().catch(console.error);
    });
  }
  await Promise.all([load(), loadLevel().catch(console.error), loadWatch().catch(console.error), loadHear().catch(console.error)]);
}
