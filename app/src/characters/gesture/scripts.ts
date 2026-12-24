import type { IdleAct } from "../../character";
import type { GestureScript } from "./script";

const deg = Math.PI / 180;

/** 台本のある待機の動き。いまはこの 4 つだけ */
export const SCRIPTS: Partial<Record<IdleAct, GestureScript>> = {
  scratch: {
    touch: { side: 98 * deg, up: 22 * deg, spread: 0.022 },
    time: { lead: [0.05, 0.16], raise: [0.8, 1.1], before: [0.04, 0.16], after: [0.05, 0.3], lower: [0.85, 1.15] },
    rub: { count: [2, 5], beat: [0.24, 0.36], reach: [0.02, 0.036], angle: [-0.7, 0.7] },
    path: { out: [0.15, 0.26], front: [0.05, 0.14] },
    elbow: [1.1, 1.5],
    body: { tilt: [0.07, 0.17], nod: [0.02, 0.1], turn: [-0.05, 0.08], lean: [0, 0.035], weight: [-0.5, 0.5] },
  },
  // 息を吸いながら口が開き、少し遅れて手が口もとをおおう。吐き終わるころに離す
  yawn: {
    touch: { side: 6 * deg, up: -46 * deg, spread: 0.012, gap: 0.062 },
    mouth: [0.014, 0.008, 0.06],
    hand: { part: "MiddleIntermediate", fingers: [-0.72, 0.64, 0.25], back: [0.55, 0.65, 0.5] },
    time: { lead: [0.2, 0.55], raise: [1.15, 1.5], before: [0, 0], after: [0, 0], lower: [0.9, 1.3] },
    extra: { open: [1.7, 2.5], stay: [0.7, 1.4], out: [0.55, 0.85], depth: [0.75, 1.1], shake: [0.008, 0.018], fist: [0, 1] },
    until: ({ extra }) => extra.open! + extra.stay! + extra.out! * 0.6,
    end: ({ extra }) => extra.open! + extra.stay! + extra.out! + 0.6,
    path: { out: [0.02, 0.07], front: [0.1, 0.18] },
    elbow: [0.35, 0.7],
    body: { tilt: [-0.06, 0.1], nod: [0, 0], turn: [-0.08, 0.12], lean: [-0.02, 0.03], weight: [-0.4, 0.4] },
  },
  // 手で口もとをおおってから、1〜3 回せきこみ、息を整えて手を下ろす
  cough: {
    touch: { side: 6 * deg, up: -43 * deg, spread: 0.012, gap: 0.055 },
    mouth: [0.014, 0.018, 0.056],
    hand: { part: "MiddleIntermediate", fingers: [-0.72, 0.64, 0.25], back: [0.55, 0.65, 0.5] },
    time: { lead: [0.02, 0.1], raise: [0.8, 1], before: [0, 0], after: [0, 0], lower: [0.8, 1.15] },
    hits: { wait: [0.05, 0.3], count: [1, 3], gap: [0.4, 0.75], fade: [0.5, 0.95] },
    extra: { calm: [0.6, 1.1] },
    until: ({ hits, extra }) => hits.at(-1)!.at + 0.3 + extra.calm! * 0.6,
    path: { out: [0.02, 0.07], front: [0.1, 0.18] },
    elbow: [0.35, 0.75],
    body: { tilt: [-0.05, 0.08], nod: [0.03, 0.1], turn: [-0.12, 0.12], lean: [-0.02, 0.03], weight: [-0.4, 0.4] },
  },
  // 片側を見て、反対側を見て、戻る。最初に見る側では、その側の手をおでこにかざす回と、かざさない回がある
  look: {
    touch: { side: 14 * deg, up: 2 * deg, spread: 0.012, gap: 0.045 },
    hand: { part: "MiddleDistal", fingers: [-0.9, 0.35, 0.2], back: [0.2, 0.85, 0.45] },
    other: true,
    chance: 0.6,
    time: { lead: [0.1, 0.3], raise: [0.85, 1.05], before: [0, 0], after: [0, 0], lower: [0.8, 1.1] },
    extra: {
      go: [0.5, 0.75], stay: [0.6, 1.4], cross: [0.65, 0.95], stay2: [0.5, 1.4], home: [0.6, 0.9],
      first: [0.75, 1.1], second: [0.6, 1], lag: [0.06, 0.2], up: [-0.14, 0.02], up2: [-0.08, 0.1],
    },
    until: ({ lead, extra }) => lead + extra.go! + extra.stay! + 0.05,
    end: ({ lead, extra }) => lead + extra.go! + extra.stay! + extra.cross! + extra.stay2! + extra.home! + 0.2,
    path: { out: [0.1, 0.2], front: [0.08, 0.16] },
    elbow: [0.95, 1.3],
    body: { tilt: [0, 0], nod: [0, 0], turn: [0, 0], lean: [0, 0], weight: [0, 0] },
  },
};
