// 設定の「踊りを探す」：聞いた曲を選んで押すと、踊りのモーションの配布情報（題名・配布先・利用条件）を並べる（決定 056）。
// 探すのも、ページを開くのもバックエンド（src-tauri/src/dances/find.rs）。ダウンロードはしない。
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { DanceSong } from "./dance/dance";

interface Link {
  place: string;
  url: string;
}
interface Found {
  title: string;
  url: string;
  links: Link[];
  terms: string[];
}
interface Answer {
  found: Found[];
  pages: Link[];
  people: Link[];
  /** 途中でやめた理由 */
  stopped: string | null;
}

const SAMPLE: Answer = {
  found: [{ title: "【MMD】見本の曲【モーション配布】", url: "https://www.nicovideo.jp/watch/sm9", links: [{ place: "BowlRoll", url: "https://bowlroll.net/file/1" }], terms: ["改変は自由です。商用利用は禁止です"] }],
  pages: [{ place: "BowlRoll", url: "https://bowlroll.net/" }, { place: "BOOTH", url: "https://booth.pm/ja" }],
  people: [{ place: "YouTube", url: "https://www.youtube.com/" }, { place: "ニコニコ動画", url: "https://www.nicovideo.jp/" }],
  stopped: null,
};

export function setupDanceFind() {
  const select = document.querySelector<HTMLSelectElement>("#dance-find-song")!;
  const name = document.querySelector<HTMLInputElement>("#dance-find-name")!;
  const go = document.querySelector<HTMLButtonElement>("#dance-find-go")!;
  const status = document.querySelector<HTMLElement>("#dance-find-status")!;
  const list = document.querySelector<HTMLElement>("#dance-find-list")!;
  let songs: DanceSong[] = [];
  let busy = false;

  const ready = () => (go.disabled = busy || !name.value.trim());
  /** 選んだ曲から、探す曲名の案を欄に入れる（送るのは「探す」を押したとき） */
  const fill = async () => {
    const song = songs[Number(select.value)];
    if (song) name.value = isTauri() ? await invoke<string>("dance_find_name", { title: song.title, artist: song.artist }) : song.title;
    ready();
  };
  const load = async () => {
    try {
      const before = songs[Number(select.value)];
      songs = isTauri() ? await invoke<DanceSong[]>("dance_songs") : [{ title: "見本の曲", artist: "見本" }];
      select.replaceChildren(...songs.map((s, i) => new Option(s.artist ? `${s.title}（${s.artist}）` : s.title, String(i))));
      if (songs.length === 0) select.add(new Option("聞いた曲がまだありません", ""));
      const again = songs.findIndex((s) => s.title === before?.title && s.artist === before?.artist);
      if (again >= 0) select.value = String(again);
      select.disabled = songs.length === 0;
      if (!name.value) await fill();
    } catch (error) {
      console.error(error);
      status.textContent = "聞いた曲を読めませんでした";
    }
  };

  const open = (text: string, label: string, url: string) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "button is-text";
    b.textContent = text;
    b.setAttribute("aria-label", label);
    b.addEventListener("click", () => {
      if (!isTauri()) return;
      void invoke("dance_find_open", { url }).catch((error) => {
        console.error(error);
        status.textContent = "ページを開けませんでした";
      });
    });
    return b;
  };
  const row = (title: string, notes: string[], buttons: HTMLElement[]) => {
    const box = document.createElement("div");
    box.className = "row";
    const words = document.createElement("span");
    words.className = "row-text";
    const head = document.createElement("span");
    head.className = "row-title";
    head.textContent = title;
    words.append(head);
    for (const text of notes) {
      const note = document.createElement("span");
      note.className = "row-note";
      note.textContent = text;
      words.append(note);
    }
    const acts = document.createElement("span");
    acts.className = "button-row";
    acts.append(...buttons);
    box.append(words, acts);
    return box;
  };
  const show = ({ found, pages, people }: Answer) => {
    list.replaceChildren(
      ...found.map((f) =>
        row(f.title, f.terms.length > 0 ? f.terms : ["利用条件は、説明文から見つけられませんでした。ページで確かめてください"], [
          open("動画のページ", `「${f.title}」の動画のページを開く`, f.url),
          ...f.links.map((l) => open(l.place, `「${f.title}」の ${l.place} を開く`, l.url)),
        ]),
      ),
      row(
        "人が踊っている動画を探す",
        ["「踊ってみた」の検索のページを、ふだんのブラウザで開きます。踊りを覚えられるのは、手元にある動画ファイルです。動画サイトの動画を保存してよいかは、そのサイトと作った人の決まりを確かめてください"],
        people.map((p) => open(p.place, `${p.place} で「踊ってみた」を探すページを開く`, p.url)),
      ),
      row("ほかの場所でも探す", ["検索のページを、ふだんのブラウザで開きます"], pages.map((p) => open(p.place, `${p.place} の検索のページを開く`, p.url))),
    );
  };

  go.addEventListener("click", async () => {
    const words = name.value.trim();
    if (!words || busy) return;
    busy = go.disabled = true;
    list.replaceChildren();
    status.textContent = "探しています…（ニコニコ動画が混んでいると、1〜2 分かかることがあります）";
    try {
      const answer = isTauri() ? await invoke<Answer>("dance_find", { name: words }) : SAMPLE;
      show(answer);
      const count = answer.found.length > 0 ? `${answer.found.length} 件見つかりました` : "";
      status.textContent = [count, answer.stopped ?? (count ? "" : "ニコニコ動画では見つかりませんでした")].filter(Boolean).join("。");
    } catch (error) {
      console.error(error);
      status.textContent = typeof error === "string" ? error : "探せませんでした";
    } finally {
      busy = false;
      ready();
    }
  });
  name.addEventListener("input", ready);
  select.addEventListener("change", () => void fill().catch(console.error));
  // 聞いた曲は、開いているあいだにも増える
  select.addEventListener("pointerenter", () => {
    if (document.activeElement !== select) void load();
  });
  return load();
}
