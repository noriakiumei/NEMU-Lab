import type { IdleAct } from "../../character";
import type { GestureScript } from "./script";

const deg = Math.PI / 180;

/** 台本のある待機の動き。いまは試作で、頭かきだけ */
export const SCRIPTS: Partial<Record<IdleAct, GestureScript>> = {
  scratch: {
    touch: { side: 98 * deg, up: 22 * deg, spread: 0.022 },
    time: { lead: [0.05, 0.16], raise: [0.8, 1.1], before: [0.04, 0.16], after: [0.05, 0.3], lower: [0.85, 1.15] },
    rub: { count: [2, 5], beat: [0.24, 0.36], reach: [0.02, 0.036], angle: [-0.7, 0.7] },
    path: { out: [0.15, 0.26], front: [0.05, 0.14] },
    elbow: [1.1, 1.5],
    body: { tilt: [0.07, 0.17], nod: [0.02, 0.1], turn: [-0.05, 0.08], lean: [0, 0.035], weight: [-0.5, 0.5] },
  },
};
