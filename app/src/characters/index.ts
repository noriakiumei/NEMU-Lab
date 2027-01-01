import type { CharacterDef, PatLines } from "../character";
import { createPlaceholderBody } from "./placeholder";
import { createSlimeBody } from "./slime";
import type { ArmFit } from "./arm-fit";
import { loadVrmBody } from "./vrm";
import { clothChoice, REBUILT_FILE } from "../cloth-choice";
import { jointChoice } from "../joint-choice";
import LIST from "./list.json";
import { MOCAP_JUMP } from "./mocap-jump";

/** 専用のセリフがないキャラや、ドラッグ＆ドロップで読み込んだ VRM 用 */
export const GENERIC_SAMPLE_LINES = ["こんにちは。", "聞こえますか？", "準備できました。"] as const;
export const GENERIC_FAREWELL_LINES = ["またね〜", "おつかれさま！", "また会おうね。"] as const;
export const GENERIC_PAT_LINES: PatLines = {
  tickled: ["わわっ、くすぐったい！"],
  sleepy: ["なんだか、眠くなってきた……"],
  more: ["もう、おわり……？"],
  shy: ["えへへ。", "ありがとう。"],
};

/**
 * ネルカの腕の合わせ。ネムと同じ角度（T ポーズから 1.2）で下ろすと、体が細いぶん腕が浮いて見えるので、そでが体にふれるところまで寄せる。
 * 腰かけたときは、腕が長いぶん、手をふちに置くのにひじを張らなくていい
 */
export const NELKA_ARM_FIT: ArmFit = {
  tuck: 0.2,
  limit: 1.45,
  seatHands: { back: 0.22, open: 0.13, elbow: 0.06, wrist: 0.4 },
};

// キャラの一覧（id と名前）は list.json に 1 か所だけ書く。タスクトレイのメニュー（src-tauri/src/tray.rs）も同じファイルを読む。
// list.json に足して、ここの BODIES に同じ id でセリフと体を足すと、切り替えのメニュー（ブラウザのボタンとタスクトレイ）に出る。
// 足し方は app/README.md の「キャラを足す」。

const loadNemu = () => {
  const now = () => loadVrmBody(`${import.meta.env.BASE_URL}models/nemu.vrm`);
  const choice = clothChoice();
  if (choice === "now") return now();
  // 作り直している下書きは、関節を足した骨格で作ってあるので、関節の動きはいつも入れる。ファイルがなければ、いままでのモデル
  const next = choice === "rebuilt"
    ? loadVrmBody(`${import.meta.env.BASE_URL}${REBUILT_FILE}`, undefined, true, true)
    : loadVrmBody(`${import.meta.env.BASE_URL}models/nemu-next.vrm`, undefined, true, jointChoice() === "joints");
  return next.catch((error) => {
    console.error("新しいモデルを読めなかった", error);
    return now();
  });
};

type Body = Omit<CharacterDef, "id" | "name">;

const BODIES: Record<string, Body> = {
  nemu: {
    sampleLines: [
      "おはよ……って、もう夜！？",
      "んー……ちょっと考えてる。",
      "あっ、ここだ！",
      "できた！ ……もう寝ていい？",
      "探してたページ、見つけたよ。あとで見返せるように、そのまま開いておくね。",
      "どうしたの？",
    ],
    farewellLines: ["またね〜", "おつかれさま！", "じゃあ、またあとでね。", "おやすみ〜", "消さないで〜"],
    patLines: {
      tickled: ["わ、わしゃわしゃしないで〜！", "くすぐったいってば〜！", "かみ、ぐしゃぐしゃになる〜！"],
      sleepy: ["ふぁ……ねむくなってきた……", "とろける……", "このまま、ねちゃいそう……"],
      more: ["もう、おわり……？", "あ……もうちょっとだけ……", "……もっと。"],
      shy: ["えへへ……", "……わるくない、かも。", "な、なに？ ……えへへ。", "ん、もっと撫でてもいいよ？"],
    },
    // public/models/nemu.vrm を読む。読めなければ（Git LFS から取っていないなど）仮の体。
    // BASE_URL は、NEMU. 図鑑（GitHub Pages の /pre-06/play/）に置くときのため。アプリと npm run dev では "/"
    // 設定の「3D モデル」で「新しいモデル」を選んでいれば、布の骨が入ったモデルを読む。それが読めなければ、いままでのモデル
    create: () => loadNemu().then((body) => {
      body.mocapJump = MOCAP_JUMP;
      body.useMocapSwing = true;
      return body;
    }).catch(() => createPlaceholderBody()),
  },
  // ネムの兄。中性的な見た目の優等生寄りで家事もこなすが、ネムには弱い。口調は src-tauri/src/chat/mod.rs の PERSONA_NELKA と合わせる。
  // デスクトップに出られるのはネムかネルカのどちらか一方だけ（src-tauri/src/place.rs）
  nelka: {
    sampleLines: [
      "ネムは？ ……また寝てるのか。",
      "ちょっと休憩。レポートが終わらなくてさ。",
      "あ、ここだね。",
      "できたよ。ほかにやることある？",
      "探してたページ、見つけたよ。開いたままにしておくね。",
      "どうしたの？",
    ],
    farewellLines: ["またね。", "おつかれさま。", "ごはん作ってくるね。", "おやすみ。", "ネムのこと、よろしくね。"],
    patLines: {
      tickled: ["ちょ、くすぐったいって。", "もう、ネムみたいなことしないでよ。"],
      sleepy: ["……ねむくなってきた。", "このまま寝たら、ネムに笑われるな……"],
      more: ["……もう終わり？", "べつに、もうちょっとでもいいけど。"],
      shy: ["……ありがと。", "なでられるのは、ネムのほうだと思ってた。", "ふふ、悪くないね。"],
    },
    // public/models/nelka.vrm を読む。ファイルを置きかえれば、モデルを差し替えられる。読めなければ仮の体
    // 動きはネムの体（幅のある上着）に合わせてあるので、細いネルカは、下ろした腕と腰かけたときの手を体に寄せる（arm-fit.ts）
    create: () => loadVrmBody(`${import.meta.env.BASE_URL}models/nelka.vrm`, NELKA_ARM_FIT).then((body) => {
      body.mocapJump = MOCAP_JUMP;
      body.useMocapSwing = true;
      body.ownWalk = "nelka";
      return body;
    }).catch(() => createPlaceholderBody()),
  },
  dummy: {
    sampleLines: ["テスト中です。", "ここにいます。", "準備できました。"],
    farewellLines: ["テスト終了です。", "またお会いしましょう。", "おつかれさまでした。"],
    create: async () => createPlaceholderBody(),
  },
  slime: {
    sampleLines: ["ぷるぷる。", "ぷにっ！", "ぷる？ なあに？"],
    farewellLines: ["ぷるっ、またね〜", "ぷに……おやすみ。", "またぷるぷるしようね。"],
    patLines: {
      tickled: ["ぷるるるるっ！", "ぷにゃ〜！"],
      sleepy: ["ぷ……にゅ……", "とろ〜ん……"],
      more: ["ぷる……？ もっと……", "ぷに……おわり？"],
      shy: ["ぷにゅ〜♪", "ぷるぷる♪"],
    },
    create: async () => createSlimeBody(),
  },
};

export const CHARACTERS: CharacterDef[] = LIST.map(({ id, name }) => {
  const body = BODIES[id];
  // list.json にあるのに体がないと、切り替えたときに何も出ないので、起動したときに気づけるようにする
  if (!body) throw new Error(`キャラ「${id}」の体が characters/index.ts の BODIES にない`);
  return { id, name, ...body };
});

/** 最初に出すキャラ */
export const DEFAULT_CHARACTER = "nemu";

export function findCharacter(id: string): CharacterDef | undefined {
  return CHARACTERS.find((c) => c.id === id);
}
