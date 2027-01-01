// ブラウザだけで開いたとき（npm run dev）の、チャットのダミーの返事。
// 画面の見た目と流れを、AI の CLI なしで確かめるためのもの。本物は src-tauri/src/chat/。
import type { BrainInfo, ModelInfo } from "./chat";

const replies = {
  nemu: [
    "そうなんだ！もっと聞かせて〜",
    "なるほどね〜。ネムもそう思うよ",
    "えへへ、話しかけてくれてうれしいな〜",
    "ふむふむ…それって、けっこう大事なことかも！",
  ],
  nelka: [
    "そっか。教えてくれてありがとう",
    "ネムがまた夜ふかししてたら、こっそり教えてね",
    "うん、いいと思うよ。無理はしないでね",
    "ごはんはちゃんと食べた？",
  ],
};

/** 「黒板」「図」「グラフ」「解説」をふくむことばへの返事（黒板の見た目を確かめる） */
const lesson = `おけ、黒板で説明する。$y = x^2 - 4x + 3$ の頂点を探すよ。

\`\`\`board
title 二次関数の頂点をさがす
axes -1 5 -2 6
step まず、グラフの形を見る
plot x^2 - 4x + 3 yellow "y=x^2-4x+3"
step $x$ 軸と交わるのは、$(x-1)(x-3)=0$ のところ
point 1 0 pink
point 3 0 pink
step 軸はそのまん中だから $x = \\dfrac{1+3}{2} = 2$
line 2 -2 2 6 blue dashed "x=2"
step $x=2$ を入れると $4-8+3=-1$
point 2 -1 green "頂点 (2, −1)"
\`\`\`

つまり頂点は $(2, -1)$。2 つの交点のまん中を見るのがコツ。`;

export function mockBrains(): BrainInfo[] {
  return [
    { id: "claude", label: "Claude Code", installed: true, defaultSetup: { model: "opus", effort: "high" } },
    { id: "codex", label: "Codex", installed: false, defaultSetup: { model: "gpt-6.2-sol", effort: "high" } },
    { id: "antigravity", label: "Antigravity", installed: false, defaultSetup: { model: "gemini-4-neon", effort: "high" } },
  ];
}

/** 本物は CLI から取る。初めては少し待たせる */
export async function mockModels(brain: string): Promise<ModelInfo[]> {
  await new Promise((resolve) => setTimeout(resolve, 600));
  const efforts = ["low", "medium", "high", "xhigh", "max"];
  if (brain === "codex") {
    return [
      { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", description: "ふだん使い", efforts, defaultEffort: "low", isDefault: true },
      { id: "gpt-b", label: "GPT-B", description: "むずかしいこと向け", efforts, defaultEffort: "medium", isDefault: false },
    ];
  }
  const model = (id: string, label: string, description: string): ModelInfo => ({
    id,
    label,
    description,
    efforts,
    defaultEffort: null,
    isDefault: id === "opus",
  });
  return [
    model("opus", "Opus", "ふだん使い・むずかしいこと"),
    model("sonnet", "Sonnet", "いつもの作業"),
    model("haiku", "Haiku", "いちばん速い"),
  ];
}

let stopped = false;

export function mockStop() {
  stopped = true;
}

/** 本物と同じく、返事を少しずつ onDelta に流す。「エラー」をふくめると失敗する */
export async function mockReply(text: string, onDelta: (delta: string) => void, speaker: "nemu" | "nelka" = "nemu") {
  stopped = false;
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  await wait(800);
  if (text.includes("エラー")) throw new Error("（ブラウザのダミー）うまく答えられなかった");
  const lines = replies[speaker];
  const board = /黒板|図|グラフ|解説/.test(text);
  const answer = board ? lesson : lines[Math.floor(Math.random() * lines.length)];
  let sent = "";
  for (const char of answer) {
    if (stopped) return { text: sent, stopped: true };
    sent += char;
    onDelta(char);
    await wait(board ? 15 : 80);
  }
  return { text: answer, stopped: false };
}
