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
  const answer = lines[Math.floor(Math.random() * lines.length)];
  let sent = "";
  for (const char of answer) {
    if (stopped) return { text: sent, stopped: true };
    sent += char;
    onDelta(char);
    await wait(80);
  }
  return { text: answer, stopped: false };
}
