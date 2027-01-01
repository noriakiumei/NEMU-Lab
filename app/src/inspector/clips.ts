import { Actor } from "../actor";
import { MIXES_BPM, MIXES_SECONDS } from "../actor/groove";
import type { IdleAct } from "../character";
import { allDances } from "../dance/dance";
import { builtInDances } from "../dance/built-in";
import catalog from "../motions.json";
import { PX_PER_METER } from "../stage";
import type { Scene } from "three";
import { Vector3 } from "three";
import type { CharacterBody } from "../character";

type Clip = { seconds: number; start(actor: Actor): void };
const clip = (seconds: number, start: Clip["start"]): Clip => ({ seconds, start });
/** 外すところの見本：すぐ着けた状態にしてから外す */
const setHeadphonesOff = (a: Actor) => a.wearHeadphones();
const samples: Record<string, Clip> = {
  "motion-walk": clip(3, a => a.walkTo(a.x - 320, undefined, "instructed")),
  "motion-jump": clip(2, a => a.jump()),
  "motion-crouch": clip(4, a => a.crouch()),
  "motion-hop": clip(1, a => a.hop()),
  "motion-tap": clip(2, a => a.tapInFront()),
  "motion-scroll": clip(3, a => a.scroll(true, 2)),
  "motion-type": clip(4, a => a.typeText("NEMU.")),
  "motion-panel": clip(4, a => a.panel(true)),
  "motion-pocket": clip(4, a => a.pocket(null, "NEMU.")),
  "motion-fold": clip(5, a => a.pocket(null, "NEMU.", undefined, "fold")),
  "headphones-on": clip(6, a => a.headphones("on")),
  "headphones-press": clip(10, a => a.headphones("press")),
  "headphones-off": clip(9, setHeadphonesOff),
  "headphones-full": clip(10, a => a.headphones("press")),
  "groove-twist": clip(16, a => a.sampleGroove("twist", 150)),
  "groove-swing": clip(16, a => a.sampleGroove("swing", 108)),
  "groove-dance": clip(16, a => a.sampleDance(allDances([], builtInDances)[0]!)),
  "groove-dance-hype": clip(42, a => a.sampleDancePart(allDances([], builtInDances)[0]!, "hype")),
  "groove-dance-some": clip(42, a => a.sampleDancePart(allDances([], builtInDances)[0]!, "some")),
  "groove-march": clip(16, a => a.sampleGroove("march", 120)),
  "groove-clap": clip(34, a => a.sampleGroove("clap", 110, 32)),
  "groove-jump": clip(16, a => a.sampleGroove("jump", 128)),
  "groove-rock": clip(16, a => a.sampleGroove("rock", 116)),
  "groove-lull": clip(20, a => a.sampleGroove("lull", 76, 18)),
  "groove-snap": clip(26, a => a.sampleGroove("snap", 104, 24)),
  "groove-akimbo": clip(16, a => a.sampleGroove("akimbo", 96)),
  "groove-heart": clip(20, a => a.sampleGroove("heart", 80, 18)),
  "groove-mixes": clip(MIXES_SECONDS + 2, a => a.sampleGroove("mixes", MIXES_BPM, MIXES_SECONDS)),
  "motion-sit": clip(4, a => a.sit(true)),
};
for (const style of ["stretch", "leap"] as const) {
  samples["motion-" + style] = clip(5, a => {
    const p = a.samplePress(style);
    a.pressAt(p.x, p.y, () => a.release(), undefined, style);
  });
}
for (const how of ["squat", "prone", "drop"] as const) {
  samples["motion-" + how + "-press"] = clip(6, a => {
    const press = () => {
      const p = a.sampleLow(how);
      a.pressAt(p.x, p.y, () => a.release());
    };
    const start = a.sampleLowStart(how);
    if (start) a.moveTo(start.x, start.y, press, undefined, true);
    else press();
  });
}
for (const state of ["thinking", "working", "waiting", "done", "trouble"] as const) {
  samples["state-" + state] = clip(5, a => a.setState(state));
}
const idleActs: IdleAct[] = [
  "look", "shift", "yawn", "stretch", "neck", "toeTap", "scratch", "phone", "doze", "startle", "swing",
  "reachFront", "sigh", "deepBreath", "heelTap", "cough", "fingerPlay", "palmWait", "findLine", "wallLean", "handsBack", "kneeHug", "compare", "footTest", "nodOff", "sitSwingBack",
  "claspBehind", "gazeUp", "peekDown", "lookUpHigh", "crossLookUp",
];
/** 長い動きは、終わって戻るところまで入るように長めに撮る（nodOff は先に腰かける時間も入れる） */
const IDLE_SECONDS: Partial<Record<IdleAct, number>> = { phone: 11, nodOff: 16, wallLean: 13, handsBack: 12, kneeHug: 12, sitSwingBack: 16, claspBehind: 9.5, gazeUp: 11.5, lookUpHigh: 12, crossLookUp: 11.5 };
for (const act of idleActs) {
  samples["idle-" + act] = clip(IDLE_SECONDS[act] ?? 7, a => a.playIdle(act));
}

export const clips = catalog.filter(entry => samples[entry.id]).map(entry => ({ ...entry, ...samples[entry.id] }));

/** 検証画面の床の高さ（メートル。previewActor の height・floorY と合わせる） */
export const previewFloorY = (800 - 760) / PX_PER_METER;

/** OS のウィンドウやカーソルに左右されず、同じ開始位置から本体の Actor を動かす。 */
export function previewActor(scene: Scene, body: CharacterBody, random: () => number) {
  const height = 800;
  return new Actor({
    scene, width: 1280, height, floorY: 760,
    toWorld: (x, y) => new Vector3(x / PX_PER_METER, (height - y) / PX_PER_METER, 0),
    clipInside() {}, // 検証画面には体を隠す足場がない
  }, body, random);
}
