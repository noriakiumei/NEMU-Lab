// 設定の「曲の雰囲気」：貼られたコメントから雰囲気を読ませ、曲のテンポをネットで調べるかを選ぶ（決定 053）。
// 読むのも残すのもバックエンド（src-tauri/src/music/about.rs）。ブラウザで開いたとき（npm run dev）は、見本を見せるだけ。
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { SongFeel } from "./backend";

interface Note {
  at: number | null;
  feel: SongFeel;
  count: number;
}
interface Song {
  title: string;
  artist: string;
  bpm: number | null;
  notes: Note[];
  /** 音から読んだ雰囲気（はっきり分けられなければ 2 つ） */
  sound?: SongFeel[];
  /** 覚えている、サビの始まり（秒）。区切りを覚えていなければ null */
  choruses?: number[] | null;
}

const FEELS: Record<SongFeel, string> = { bouncy: "はねる", gentle: "ゆったり", sad: "しっとり", intense: "激しい", cool: "かっこいい" };
const SAMPLE: { lookUp: boolean; songs: Song[] } = {
  lookUp: false,
  songs: [{ title: "見本の曲", artist: "見本", bpm: 120, notes: [{ at: null, feel: "gentle", count: 2 }, { at: 72, feel: "bouncy", count: 3 }], choruses: [48, 112, 171.5] }],
};

const clock = (at: number) => `${Math.floor(at / 60)}:${String(at % 60).padStart(2, "0")}`;
const describe = (song: Song) => {
  const notes = song.notes.map((n) => `${n.at === null ? "曲全体" : clock(n.at)} ${FEELS[n.feel]}（${n.count}）`);
  return [song.bpm ? `調べたテンポ：${Math.round(song.bpm)} BPM` : "", song.sound?.length ? `音から読んだ雰囲気：${song.sound.map((f) => FEELS[f]).join("・")}` : "", notes.length > 0 ? `コメントから読んだ雰囲気：${notes.join("、")}` : song.sound?.length ? "" : "雰囲気はまだ読んでいません", song.choruses ? `覚えたサビ：${song.choruses.map((at) => clock(Math.round(at))).join("・")}` : ""].filter(Boolean).join("。");
};

export async function setupSongFeel() {
  const select = document.querySelector<HTMLSelectElement>("#song-feel-song")!;
  const text = document.querySelector<HTMLTextAreaElement>("#song-feel-text")!;
  const add = document.querySelector<HTMLButtonElement>("#song-feel-add")!;
  const clear = document.querySelector<HTMLButtonElement>("#song-feel-clear")!;
  const forget = document.querySelector<HTMLButtonElement>("#song-plan-clear")!;
  const now = document.querySelector<HTMLElement>("#song-feel-now")!;
  const status = document.querySelector<HTMLElement>("#song-feel-status")!;
  const lookUp = document.querySelector<HTMLInputElement>("#song-look-up")!;
  let songs: Song[] = [];
  const chosen = () => songs[Number(select.value)];

  const show = () => {
    const song = chosen();
    now.textContent = song ? describe(song) : "45 秒以上聞いた曲が、ここに出ます";
    add.disabled = !song;
    clear.disabled = !song || song.notes.length === 0;
    forget.disabled = !song?.choruses;
  };
  const load = async () => {
    try {
      const before = chosen();
      const view = isTauri() ? await invoke<typeof SAMPLE>("song_feels") : SAMPLE;
      songs = view.songs;
      lookUp.checked = view.lookUp;
      select.replaceChildren(...songs.map((s, i) => new Option(s.artist ? `${s.title}（${s.artist}）` : s.title, String(i))));
      if (songs.length === 0) select.add(new Option("聞いた曲がまだありません", ""));
      select.disabled = songs.length === 0;
      const again = songs.findIndex((s) => s.title === before?.title && s.artist === before?.artist);
      if (again >= 0) select.value = String(again);
      show();
    } catch (error) {
      console.error(error);
      status.textContent = "曲の雰囲気を読めませんでした";
    }
  };
  const run = async (work: () => Promise<string>, failed: string) => {
    try {
      status.textContent = await work();
    } catch (error) {
      console.error(error);
      status.textContent = failed;
    }
    await load();
  };

  select.addEventListener("change", () => {
    status.textContent = "";
    show();
  });
  add.addEventListener("click", () => {
    const song = chosen();
    if (!song || !text.value.trim() || !isTauri()) return;
    void run(async () => {
      const found = await invoke<number>("song_feel_add", { title: song.title, artist: song.artist, text: text.value });
      if (found === 0) return "雰囲気のことばを見つけられませんでした。「リズムが好き」「しっとり」「激しい」のようなことばがある行を貼ってください";
      text.value = "";
      return `${found} 件読みました`;
    }, "雰囲気を残せませんでした");
  });
  clear.addEventListener("click", () => {
    const song = chosen();
    if (song && isTauri()) void run(async () => (await invoke("song_feel_clear", { title: song.title, artist: song.artist }), "消しました"), "雰囲気を消せませんでした");
  });
  forget.addEventListener("click", () => {
    const song = chosen();
    if (song && isTauri()) void run(async () => (await invoke("song_plan_clear", { title: song.title, artist: song.artist }), "区切りを忘れました。次に通して聞くと、また覚えます"), "区切りを忘れられませんでした");
  });
  lookUp.addEventListener("change", () => {
    const on = lookUp.checked;
    if (isTauri()) void run(async () => (await invoke("song_look_up", { on }), on ? "次に聞いた曲から調べます" : "調べるのをやめました"), "設定を変えられませんでした");
  });
  // 聞いた曲は、開いているあいだにも増える
  select.addEventListener("pointerenter", () => {
    if (document.activeElement !== select) void load();
  });
  await load();
}
