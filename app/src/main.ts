import { SMOOTHNESS, SMOOTHNESS_KEY, smoothness } from "./smoothness";
import "./fonts";
import { BODY_SMOKE_SECONDS, Effects, drawBodySmoke } from "./effects";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Actor } from "./actor";
import { JUMP_AIR, JUMP_CROUCH, JUMP_LAND, SPIN_PER_PX } from "./actor/timing";
import { connectBackend } from "./backend";
import { readAntialias } from "./graphics";
import { CLOTH_KEY, clothChoice } from "./cloth-choice";
import { JOINT_KEY, jointChoice } from "./joint-choice";
import { DYNAMIC_IDLE_KEY, IDLE_FREQUENCY_KEY, readDynamicIdle, readIdleFrequency } from "./idle";
import { StateMark } from "./agent-state";
import { TaskChip } from "./task-chip";
import { bubbleMs, Bubble, Notice, Typed } from "./bubble";
import type { CharacterBody, CharacterDef, PatLines } from "./character";
import {
  CHARACTERS,
  DEFAULT_CHARACTER,
  findCharacter,
  GENERIC_FAREWELL_LINES,
  GENERIC_PAT_LINES,
  GENERIC_SAMPLE_LINES,
} from "./characters";
import { createPlaceholderBody } from "./characters/placeholder";
import { loadVrmBody } from "./characters/vrm";
import { improved, improvementsOn, readStartPlace, watchImprovements } from "./improvements";
import { ClickThrough } from "./click-through";
import { watchDesktopStatus } from "./desktop-status";
import { interruptForCommand } from "./command-interruptions";
import { CueView } from "./cue-view";
import { shuffleTopics } from "./cue-topics";
import { allDances } from "./dance/dance";
import { builtInDances } from "./dance/built-in";
import { practiceDances } from "./dance/practice";
import { resolveDances, watchDances } from "./dance/watch";
import { DanceChoice } from "./dance-choice";
import { Hum, HUM_KEY, humNight, readHumOn } from "./hum";
import type { BodyCommand, Emotion, SampleMotion } from "./messages";
import { asFeeling } from "./characters/feelings";
import { setupMotionDemo } from "./motion-demo";
import { Panel } from "./panel";
import { PocketView } from "./pocket-view";
import { MIXES_BPM, MIXES_SECONDS } from "./actor/groove";
import type { Ledge } from "./actor/sit";
import { newcomer } from "./actor/links";
import { type BodySpan, type Box, clearWay, StepAside, WorkPlace } from "./keep-clear";
import { deskWindows, setDesk, type DeskWindow } from "./desk";
import { GroundView } from "./ground-view";
import { Shadow } from "./shadow";
import { PX_PER_METER, SIZE, SIZE_DEFAULT, Stage } from "./stage";
import { checkHumVoice, configureVoice, isNight, sayBubble, speakText, VOICE_KEYS, voiceOn, type BubbleQueue } from "./voice";
import { lipSpeakerFits, type LipReport } from "./lip-sync";
import { placeVoiceLabel, setupVoiceLabel, voiceLabelBottom } from "./voice-label";
import { setupFaceAsk } from "./face-ask";
import { placeHeardWords, watchHeardWords } from "./heard-words";
import { GoingHome } from "./going-home";
import { readStrollLevel, STROLL_KEY, StrollDirector } from "./stroll";
import { HEED_MUSIC_KEY, HEED_SOUND_KEY, HEED_TOUCH_KEY, HEED_WORK_KEY, HEED_LEARN_KEY, learns, HeedEars, Heeder, HeedWork, heeds, mockHeed, type HeedAnswer, type HeedSeen, type HeedSound } from "./heed";
import { Touch } from "./touch";
import { CHAT_TYPING_KEY, mockWillMind, readWillLevel, WILL_KEY, WILL_TRY_KEY, WillRunner, type Senses, type Will } from "./will";
import { READ_AFTER, UserWork } from "./user-work";

declare global {
  interface Window {
    /** 開発者ツールのコンソールから、体に指示を送って試す。例：nemu.send({ type: "say", text: "やあ" }) */
    nemu: { send(command: BodyCommand): void; previewCue?(raised?: boolean): void };
  }
}

const canvas = document.querySelector<HTMLCanvasElement>("#stage")!;
const viewport = document.querySelector<HTMLDivElement>("#stage-viewport")!;
const statusEl = document.querySelector<HTMLDivElement>("#status")!;

const backend = await connectBackend();
document.body.classList.toggle("in-browser", backend.name === "browser");

const stage = new Stage(canvas, readAntialias());
// キャラを読むまでは仮の体
const nemu = new Actor(stage, createPlaceholderBody());
const shadow = new Shadow(stage);
const bubbleElement = document.querySelector<HTMLDivElement>("#bubble")!;
const bubble = new Bubble(
  bubbleElement,
  // 読んでいるあいだは残す（改善の切り替え）。終わるとき・AI が操作しているとき（カーソルを動かすのは AI）は、いつもどおり消す
  () => improved("bubble-hold") && !quitting && stateMark.current !== "working" && clickThrough.hit,
);
const stateMark = new StateMark(document.querySelector<HTMLDivElement>("#agent-state")!, () => {
  nemu.setState("idle");
  if (!bubble.shown) nemu.setEmotion("neutral");
});
const noticeButton = document.querySelector<HTMLButtonElement>("#notice")!;
const notice = new Notice(noticeButton);
// 「！」そのものを押しても、NEMU. を押したときと同じく知らせを話す（#418。本能的に押したくなるのは「！」のほう）
noticeButton.addEventListener("click", () => {
  if (quitting) return;
  stopScript();
  nemu.hop();
  void backend.send({ type: "clicked" });
});
const keyboard = new Typed(document.querySelector<HTMLDivElement>("#typed")!);
const pocketView = new PocketView(document.body);
const panel = new Panel(document.querySelector<HTMLDivElement>("#panel")!);
// AI に任せた作業のそばの「いまやっていること」と「止める」（#434）。止めるのはタスクトレイの「AI を止める」と同じ
const taskChip = new TaskChip(document.querySelector<HTMLDivElement>("#task-chip")!, () => void backend.send({ type: "stopTask" }));
/** 押しに行っている場所（pressAt）。札をここに重ねない。押し終わったら null */
let pressTarget: { x: number; y: number } | null = null;
const clickThrough = new ClickThrough(stage, nemu, backend);
// 指示がない時間の散歩と観察（指示書 D）。頻度は設定の画面（localStorage の STROLL_KEY）
let strollLevel = readStrollLevel(localStorage.getItem(STROLL_KEY));
window.addEventListener("storage", (event) => {
  if (event.key === STROLL_KEY) strollLevel = readStrollLevel(event.newValue);
});
// 使う人がほかのアプリで文字を打っているか。打っているあいだは描く回数を減らし、ウィンドウの中も読まない（user-work.ts）
const work = new UserWork();
if (backend.name === "tauri") void listen<boolean>("typing", (event) => {
  work.setTyping(event.payload, performance.now());
  working.type(event.payload, seconds());
  workPlace.typed(performance.now()); // 打ち始めと打ち終わり
});
// 使う人が作業している場所。自分から歩くときは避け、打っているところに立っていたらよける（keep-clear.ts）
const workPlace = new WorkPlace();
const stepAside = new StepAside();
if (backend.name === "tauri") void listen<Box>("caret", (event) => workPlace.setCaret(event.payload));
function bodySpan(): BodySpan {
  const { left, right } = nemu.room();
  return { half: 0.3 * PX_PER_METER, top: nemu.headY, bottom: nemu.feetY, lo: left, hi: right };
}
function workZones() {
  const now = performance.now();
  if (work.typing) workPlace.typed(now);
  return workPlace.zones(now, bodySpan(), SIZE);
}
nemu.clearWay = (x) => {
  const body = bodySpan();
  return clearWay(nemu.x, Math.min(Math.max(x, body.lo), body.hi), body.half, workZones());
};
function keepClear(dt: number) {
  if (work.typing) nemu.userActive();
  const working = work.typing || workPlace.clickedNear(performance.now(), nemu.x, bodySpan(), SIZE);
  const may = working && !inRoom && !clickThrough.hit && !bubble.shown && script === null && nemu.onFloor && nemu.canStepAside;
  const to = stepAside.tick(dt, may, nemu.x, bodySpan(), workZones);
  if (to === null) return;
  stroll.cancel("作業の場所からよける");
  nemu.walkTo(to, undefined, "free");
}
const mayRead = () => !work.typedWithin(READ_AFTER, performance.now());
const stroll = new StrollDirector(
  nemu,
  // 眺めている途中で打ち始めたら、何も見つからなかったことにする（眺めるのをやめて離れる）
  async () => (mayRead() ? backend.findFrames() : []),
  () => stage.width,
  () => SIZE,
  // 意思で動くあいだは、歩くかどうかも意思が決める
  () => (mayRead() && !willDecides() ? strollLevel : "off"),
  Math.random,
  {
    // 使う人がとなりの画面で作業しているとき（カーソルか、いちばん前のウィンドウがこの画面にない）は、そこへ行かない
    neighbors: async () => (workPlace.elsewhere(performance.now(), stage.width) ? [false, false] : backend.neighbors()),
    async over(dir) {
      const resized = nextResize();
      if (!(await backend.walkOver(dir))) return false;
      await resized;
      await syncStage();
      nemu.placeAt(dir > 0 ? 0 : stage.width);
      return true;
    },
  },
);
// ---- ネムの意思（will.ts、決定 073）。頻度は設定の画面（localStorage の WILL_KEY） ----
let willLevel = readWillLevel(localStorage.getItem(WILL_KEY));
/** 意思で動くのは、ネムだけ（ネルカ・仮の体は、前と同じに散歩する） */
const isNemu = () => activeCharacter?.id === "nemu";
const willDecides = () => backend.name === "tauri" && isNemu() && willLevel !== "off";
/** チャットで打っている・話しかけて返事を待っているあいだは、意思で動かない。これを過ぎるまで（performance.now） */
let hushedUntil = 0;
const HUSH_TYPING = 20_000;
/** 返事を待つのは、長くてここまで（返事が来なかったときに、止まり続けないように） */
const HUSH_ASKED = 180_000;
function hush(ms: number) {
  hushedUntil = performance.now() + ms;
  will.stop();
}
/** 短い鼻歌（決定 094） */
let humOn = readHumOn(localStorage.getItem(HUM_KEY));
window.addEventListener("storage", (event) => {
  if (event.key === HUM_KEY || event.key === null) humOn = readHumOn(localStorage.getItem(HUM_KEY));
});
let pcQuiet = true;
if (backend.name === "tauri") void listen<boolean>("pc-quiet", (event) => (pcQuiet = event.payload));
const hum = new Hum({
  get quiet() {
    return pcQuiet;
  },
  get on() {
    return humOn;
  },
  get music() {
    return nemu.hearsMusic;
  },
  get sounding() {
    return nemu.lipSync.active;
  },
  show: (text, seconds) => bubble.show(text, undefined, Math.max(0, seconds * 1000 - bubbleMs(text))),
  hide: (text) => bubble.cut(text),
});
/** 会話の中で決めた踊り・曲の乗り方・鼻歌（決定 093・094） */
let voicing = false;
if (backend.name === "tauri") void listen<boolean>("voice-voicing", (event) => (voicing = event.payload));
// 口ずさんでいるあいだに、使う人が曲や動画を流し始めた（Rust の music/mod.rs）
if (backend.name === "tauri") void listen("hum-yield", () => hum.stop());
const danceChoice = new DanceChoice({
  get music() {
    return nemu.hearsMusic;
  },
  get round() {
    return nemu.songRound;
  },
  get songDance() {
    return nemu.knowsSongDance;
  },
  get dances() {
    return dances.length;
  },
  get song() {
    return nemu.chosenSong;
  },
  chooseSong: (what) => nemu.chooseSong(what),
  get doing() {
    if (nemu.holding) return "held";
    if (nemu.sampling) return "danceAlone";
    if (hum.active) return "hum";
    const move = nemu.musicMove;
    if (move) return move;
    if (stroll.phase !== "off") return "walk";
    const act = nemu.idleMotion?.act;
    return act === "doze" ? "nap" : act === "phone" ? "phone" : nemu.seated ? "sit" : "stand";
  },
  get talking() {
    return nemu.talking || nemu.lipSync.active || voicing;
  },
  alone: () => {
    if (quitting || inRoom || nemu.holding || nemu.patted || script !== null || dances.length === 0) return false;
    // 自分で座ったところなら、先に立つ。使う人が座らせたところでは、座ったまま上半身で踊る
    if (nemu.mayStandUp) {
      nemu.seatSelf(false);
      return false;
    }
    if (stroll.phase !== "off") stroll.cancel("踊ると決めた");
    nemu.wake();
    nemu.sampleDance(dances[Math.floor(Math.random() * dances.length)]!);
    return true;
  },
  get dancingAlone() {
    return nemu.sampling;
  },
  endAlone: () => nemu.leaveSample(),
  get humWhy() {
    return hum.why;
  },
  get humming() {
    return hum.active;
  },
  get humEnough() {
    return hum.enough;
  },
  hum: (own) => !quitting && !inRoom && !nemu.holding && script === null && !(own && humNight()) && hum.start(own),
  endHum: () => hum.stop(),
});
/** 体の様子を、変わったときだけ Rust に知らせる（頭脳が「いま何してる？」に本当のことを答えるため） */
const BODY_EVERY = 0.5;
let bodyWait = 0;
let bodySent = "";
function tellBody(dt: number) {
  bodyWait -= dt;
  if (backend.name !== "tauri" || bodyWait > 0) return;
  bodyWait = BODY_EVERY;
  const body = danceChoice.now();
  const text = JSON.stringify(body);
  if (text === bodySent) return;
  bodySent = text;
  void invoke("body_now", { body }).catch(console.error);
}
const will = new WillRunner(
  backend.name === "tauri"
    ? {
        think: (senses, kind) => invoke<Will | null>("will_think", { senses, kind }),
        finished: (id, how) => void invoke("will_finished", { id, how }).catch(console.error),
        cared: (much, talk) => void invoke("will_cared", { much, talk }).catch(console.error),
      }
    : mockWillMind(),
  {
    get free() {
      return this.ready && !inRoom && !entering() && script === null && !bubble.shown && !notice.shown && isNemu() && stroll.phase === "off" && nemu.canChoose;
    },
    get ready() {
      return !quitting && mayRead() && performance.now() >= hushedUntil && !nemu.inMusic;
    },
    get blocked() {
      return quitting || inRoom || nemu.holding || nemu.patted || (work.typing && (nemu.sampling || stroll.phase !== "off"));
    },
    get senses() {
      return { scene: nemu.scene, sitting: nemu.seated, canSit: nemu.canSitHere, standUp: nemu.mayStandUp, walk: strollLevel !== "off" && !nemu.seated, dance: dances.length > 0 && !nemu.hearsMusic && danceChoice.mayDance, hum: hum.mayStart && !work.typing && danceChoice.mayDance };
    },
    say: (words) => bubble.show(words),
    idle: (act) => nemu.chooseIdle(act),
    get idling() {
      return nemu.idleMotion?.act ?? null;
    },
    walk: () => stroll.startSelf(),
    get walking() {
      return stroll.phase !== "off";
    },
    get walked() {
      return stroll.completed;
    },
    endWalk: () => stroll.cancel("意思の散歩をやめる"),
    wake: () => nemu.wake(),
    seat: (on) => nemu.seatSelf(on),
    dance: () => nemu.sampleDance(dances[Math.floor(Math.random() * dances.length)]),
    get dancing() {
      return nemu.sampling;
    },
    endDance: () => nemu.leaveSample(),
    hum: () => void hum.start(true),
    get humming() {
      return hum.active;
    },
    endHum: () => hum.stop(),
    get music() {
      return nemu.hearsMusic;
    },
  },
  () => (isNemu() ? willLevel : "off"),
);
window.addEventListener("storage", (event) => {
  if (event.key === WILL_KEY || event.key === null) {
    willLevel = readWillLevel(localStorage.getItem(WILL_KEY));
    if (willLevel === "off") will.stop();
  }
  if (event.key === CHAT_TYPING_KEY) hush(HUSH_TYPING);
  // 「意思を試す」：書いた時刻が付いているので、同じ種類を続けて頼んでも届く
  if (event.key === WILL_TRY_KEY && event.newValue && isNemu() && !inRoom) will.try(event.newValue.split("@")[0]);
});
// ---- 気づいて、反応を選ぶ（heed.ts、決定 098）。「ネムが決める」「前のまま」は設定の画面（localStorage） ----
let heedMusic = heeds(localStorage.getItem(HEED_MUSIC_KEY));
let heedSound = heeds(localStorage.getItem(HEED_SOUND_KEY));
let heedTouch = heeds(localStorage.getItem(HEED_TOUCH_KEY));
let heedWork = heeds(localStorage.getItem(HEED_WORK_KEY));
/** 打ち終えてから、これだけは、新しい反応を始めない（ミリ秒） */
const HEED_AFTER_TYPING = 5000;
/** 通話しているかを見る間隔（秒） */
const CALL_EVERY = 10;
const heedTyping = () => work.typedWithin(HEED_AFTER_TYPING, performance.now());
const heedPresent = () => !quitting && !inRoom && !entering() && isNemu();
const heedFree = () => !notice.shown && stroll.phase === "off" && nemu.canReact;
/** まわりを見ている残り・うとうとしている残り（秒） */
let heedLook = 0;
let heedNap = 0;
const HEED_NAP = 120;
/** `free` は、待機の動き・歩くことを始めてよいか */
const chooseReact = (free: (seen: HeedSeen) => boolean) =>
  backend.name === "tauri"
    ? (seen: HeedSeen) =>
        invoke<HeedAnswer | null>("heed_choose", {
          seen,
          senses: { scene: nemu.scene, sitting: nemu.seated, canSit: nemu.canSitHere, standUp: nemu.mayStandUp, walk: strollLevel !== "off" && !nemu.seated, dance: false, hum: false, pace: willLevel === "off" ? "low" : willLevel } satisfies Senses,
          body: { typing: heedTyping(), busy: stroll.phase !== "off" || nemu.idleMotion !== null || will.active, asleep: nemu.idleMotion?.act === "doze", free: free(seen), learn: learns(localStorage.getItem(HEED_LEARN_KEY)) },
        })
    : mockHeed;
const missedReact = (answer: HeedAnswer) => {
  if (answer.id != null) void invoke("heed_missed", { id: answer.id }).catch(console.error);
};
const heed = new Heeder(
  chooseReact(heedFree),
  {
    get ready() {
      return heedPresent() && nemu.atEase && !heedTyping() && script === null && !bubble.shown && !nemu.talking && !nemu.lipSync.active && !nemu.holding && !nemu.patted && performance.now() >= hushedUntil;
    },
    get free() {
      return this.ready && heedFree();
    },
    get typing() {
      return heedTyping();
    },
    decides: (what) => {
      if (what === "music") return isNemu() && heedMusic;
      if (what === "talk" || what === "other" || what === "call" || what === "voice") return isNemu() && heedSound;
      return heedPresent() && heedWork;
    },
    ride: (how) => nemu.rideMusic(how),
    look: (head, seconds) => {
      // 散歩で眺めている途中なら、そちらに任せる
      if (stroll.phase !== "off") return false;
      const side = Math.random() < 0.5 ? -1 : 1;
      heedLook = seconds;
      nemu.lookAt({ x: nemu.x + side * 420, y: nemu.headSpot.y - 60, weight: head ? 0.8 : 0 });
      return true;
    },
    nod: () => {
      // 曲に乗っている・待機の動きの途中は、うなずきが見えないので、したことにしない
      if (!heedFree() || nemu.musicMove) return false;
      nemu.nodAlong();
      return true;
    },
    act: (act) => {
      will.stop();
      nemu.chooseIdle(act);
      if (act === "doze") heedNap = HEED_NAP;
    },
    face: (emotion) => nemu.setEmotion(emotion),
    say: (words) => bubble.show(words),
    leave: () => {
      if (strollLevel !== "off") nemu.stepAway();
    },
    halt: () => {
      if (heedLook > 0) nemu.lookAt(null);
      heedLook = heedNap = 0;
      stroll.cancel("やめてと言われた");
      nemu.halt();
    },
    missed: missedReact,
  },
);
const ears = new HeedEars(heed);
if (backend.name === "tauri") void listen<HeedSound[]>("notices", (event) => ears.sounds(event.payload));
const working = new HeedWork(heed, () => ears.sounding);
const seconds = () => performance.now() / 1000;
const touch = new Touch(
  // なでられているあいだは動けないので、離れるかは、手が離れたあとに動けそうかで見る
  chooseReact((seen) => (seen.what === "pat" ? !notice.shown && !nemu.seated && nemu.onFloor && !nemu.inMusic : heedFree())),
  {
    get decides() {
      return heedTouch && heedPresent();
    },
    get ready() {
      return heed.stage.ready;
    },
    get free() {
      return heed.stage.free;
    },
    face: (emotion) => nemu.setEmotion(emotion),
    calling: async () => backend.name === "tauri" && invoke<boolean>("heed_call"),
    say: (words, over) => {
      if (!over && bubble.shown) return false;
      speak([words], "neutral", () => {});
      return true;
    },
    missed: missedReact,
    look: (head) => {
      heedLook = 1.6;
      nemu.lookAt({ ...lastDragPoint, weight: head ? 0.8 : 0 });
      return true;
    },
    tilt: () => heed.stage.act("crossLookUp"),
    leave: () => heed.stage.leave(),
    enough: (on) => nemu.patEnough(on),
  },
);
/** 設定・キャラが変わった：ネムが決めない種類は、前のままに戻す */
let heedDecided = true;
function tickHeed(dt: number) {
  if (isNemu() !== heedDecided) {
    heedDecided = isNemu();
    ears.again("music");
    ears.again("call");
    heed.settings();
  }
  if (heedNap > 0 && (heedNap -= dt) <= 0 && nemu.idleMotion?.act === "doze") nemu.wake();
  if (heedLook > 0 && (heedLook -= dt) <= 0 && stroll.phase === "off") nemu.lookAt(null);
  watchCall(dt);
  working.tick(seconds(), new Date().getHours());
  heed.tick(dt);
  touch.tick(dt);
}
let callWait = CALL_EVERY;
function watchCall(dt: number) {
  callWait -= dt;
  if (callWait > 0 || backend.name !== "tauri" || !heedSound || !heedPresent()) return;
  callWait = CALL_EVERY;
  void invoke<boolean>("heed_call").then((on) => {
    if (heedSound && heedPresent()) ears.call(on);
  }).catch(console.error);
}
window.addEventListener("storage", (event) => {
  if (event.key !== HEED_MUSIC_KEY && event.key !== HEED_SOUND_KEY && event.key !== HEED_TOUCH_KEY && event.key !== HEED_WORK_KEY && event.key !== null) return;
  const [music, sound, touched, worked] = [HEED_MUSIC_KEY, HEED_SOUND_KEY, HEED_TOUCH_KEY, HEED_WORK_KEY].map((key) => heeds(localStorage.getItem(key)));
  // 「ネムが決める」に戻したら、いま続いているものから、また気づく
  // 決め方を先に変える（again が、いま鳴っているものに気づき直すので）
  const was = [heedMusic, heedSound, heedTouch];
  [heedMusic, heedSound, heedTouch, heedWork] = [music!, sound!, touched!, worked!];
  if (heedMusic !== was[0]) ears.again("music");
  // 「前のまま」では、曲名はたずねたときだけ渡す（決定 102）
  if (!heedMusic && backend.name === "tauri") void invoke("song_uncared").catch(console.error);
  if (heedSound !== was[1]) ears.again("call");
  if (heedTouch !== was[2]) touch.settings();
  heed.settings();
});
function useDynamicIdle() {
  const enabled = readDynamicIdle();
  if (!enabled) stroll.cancel("動的待機アニメーションをオフにした");
  nemu.setDynamicIdle(enabled);
}
useDynamicIdle();
window.addEventListener("storage", (event) => {
  if (event.key === DYNAMIC_IDLE_KEY || event.key === null) useDynamicIdle();
});
// デバッグ用：待機の動きが出る頻度（設定画面の「待機の動きの頻度」）
const useIdleFrequency = () => nemu.setIdleFrequency(readIdleFrequency());
useIdleFrequency();
window.addEventListener("storage", (event) => {
  if (event.key === IDLE_FREQUENCY_KEY || event.key === null) useIdleFrequency();
});

const cue = new CueView(document.querySelector<HTMLButtonElement>("#cue-mark")!, document.querySelector<HTMLButtonElement>("#cue-card")!);
if (backend.name === "tauri") await cue.connect().catch(console.error);
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
let opening: Animation | undefined;
let quitting = false;

// ---- 描く回数 ----
// モニターのリフレッシュレートのままにしない（決めた理由と実測は docs/decisions/029-draw-only-when-needed.md）：
// 動いているあいだは 1 秒に 75 回まで、ほとんど動いていないあいだ（Actor.calm）は 30 回まで（#461）。
// 家にいるあいだ（体のウィンドウは隠れている）は描かず、動かすものがなければ体も進めない
/** 1 秒に描く回数の上限。動いているとき・ほとんど動いていないとき */
// 上限は、設定の「動きのなめらかさ」で変えられる（smoothness.ts。選んでいなければ 75 回・30 回）
let { busy: busyFps, calm: calmFps } = SMOOTHNESS[smoothness()];
window.addEventListener("storage", (event) => {
  if (event.key === SMOOTHNESS_KEY) ({ busy: busyFps, calm: calmFps } = SMOOTHNESS[smoothness(event.newValue)]);
});
// GPU で声を作っているあいだの回数（#80）。内蔵 GPU を声と分け合うので、75 回描いていると声が出るまでが約 2 倍になる。
// まだ声が出ていないあいだ（口は動いていない）は 10 回、話しながら次の文を作っているあいだは 20 回まで
const VOICE_WAIT_FPS = 10;
const VOICE_SPEAK_FPS = 20;
/** 知らせが来ないまま（ワーカーが落ちたなど）減らし続けない */
const VOICE_MAKING_MAX = 8000;
let voiceMakingUntil = 0;
/** フレームの間隔のゆらぎをこれだけ見こんで、早めに来たフレームも描く（ミリ秒） */
const FRAME_SLACK = 4;
/** 動きが止まってから、ほとんど動いていないときの回数に落とすまで（ミリ秒）。髪や服のゆれが収まるのを待つ */
const BUSY_HOLD = 800;
/** 指示が来てから、動きはじめるのを待つあいだ（ミリ秒） */
const COMMAND_BUSY = 1500;
let busyUntil = 0;
/** しばらく（ms ミリ秒）は、動いているときの回数で描く。指示が来たなど、これから動きそうなときに呼ぶ */
function keepBusy(ms = BUSY_HOLD) {
  busyUntil = Math.max(busyUntil, performance.now() + ms);
}
/** ネムが家の中にいるか（src-tauri/src/place.rs。体のウィンドウは隠れている） */
let inRoom = false;
/** 家に入ってから、前に描いた絵を消したか（消しておかないと、次に出てきたとき、前にいた場所の絵が一瞬見える） */
let cleared = false;

async function fadeOut() {
  cue.stop();
  await canvas.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: reducedMotion.matches ? 0 : 300,
    easing: "ease-in",
    fill: "forwards",
  }).finished;
  await backend.send({ type: "quitFinished" });
}

/** ボフッと消えるとき、体が縮んで消えるまで（ミリ秒）。はじめの半分はけむりがふくらんで体を隠すのを待つ */
const VANISH_BODY_MS = 220;
/** ボフッと消えたあとの体（縮んで透明のまま残す）。また出てくるとき（appear・登場）に取り消す */
let gone: Animation | undefined;

/**
 * ボフッ：体ぜんぶを包むけむりを出し、けむりに隠れたところで体を縮めて消す。けむりが晴れたら終わる
 * （家のウィンドウの × で終えるとき、部屋に戻るとき）
 */
async function puffAway() {
  const quick = reducedMotion.matches;
  // 消えはじめたときの体の場所にけむりを置く（体が縮んでも、けむりは動かさない）
  const x = nemu.x;
  const top = nemu.crownY;
  const bottom = nemu.feetY;
  const smoke = quick ? undefined : playBodySmoke(x, top, bottom);
  // 縮めるのは scale（個別のプロパティ）で。transform を動かすと、stage.ts が transform で付けている
  // 位置（体についていく translate）が消えて、キャンバスがウィンドウの左上へ飛び、別の場所に一瞬ネムが見えていた。
  // scale は transform のあとにかかるので、中心はウィンドウの座標（キャンバスの元の位置はウィンドウの左上）で書く
  canvas.style.transformOrigin = `${x}px ${(top + bottom) / 2}px`;
  gone?.cancel();
  gone = canvas.animate(
    [
      { opacity: 1, scale: "1" },
      { opacity: 1, scale: "1", offset: 0.45 },
      { opacity: 0, scale: "0.3" },
    ],
    { duration: quick ? 0 : VANISH_BODY_MS, easing: "ease-in", fill: "forwards" },
  );
  await gone.finished;
  await smoke;
}

/** 家のウィンドウの × で終えるとき：ボフッと消えてから終える */
async function vanish() {
  cue.stop();
  await puffAway();
  await backend.send({ type: "quitFinished" });
}

/**
 * 体を包むけむり（effects.ts の drawBodySmoke）を、体のまわりだけの canvas に描いて流す。晴れたら canvas を消す。
 * 頭の漫符の canvas（fxCanvas）は頭のまわりだけの大きさなので、別に持つ
 */
function playBodySmoke(x: number, top: number, bottom: number): Promise<void> {
  const h = bottom - top;
  const cy = (top + bottom) / 2;
  // けむりが広がりきったときに入る広さ（体の高さの何倍か）
  const left = Math.round(x - h * 0.9);
  const boxTop = Math.round(cy - h * 1.1);
  const width = Math.round(h * 1.8);
  const height = Math.round(h * 2.1);
  const layer = document.createElement("canvas");
  layer.className = "effects";
  layer.setAttribute("aria-hidden", "true");
  layer.width = Math.round(width * devicePixelRatio);
  layer.height = Math.round(height * devicePixelRatio);
  layer.style.width = `${width}px`;
  layer.style.height = `${height}px`;
  layer.style.transform = `translate(${left}px, ${boxTop}px)`;
  document.body.append(layer);
  const g = layer.getContext("2d")!;
  const start = performance.now();
  return new Promise((done) => {
    const frame = (now: number) => {
      const t = (now - start) / 1000;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, layer.width, layer.height);
      if (t >= BODY_SMOKE_SECONDS) {
        layer.remove();
        done();
        return;
      }
      g.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, -left * devicePixelRatio, -boxTop * devicePixelRatio);
      drawBodySmoke(g, x, top, bottom, t);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
}

// ---- 舞台：床の高さをバックエンドに聞く ----
async function syncStage() {
  stage.setFloor((await backend.stageInfo()).floorY);
  viewport.style.setProperty("--floor-inset", `${stage.height - stage.floorY}px`);
}
window.addEventListener("resize", () => void syncStage());
await syncStage();
// モニターを外して、ウィンドウが残った画面へ移された（#33）。NEMU. は毎フレーム舞台の中に収まるので、床を合わせ直すだけ
void backend.onStageMoved(() => void syncStage());

// ---- 頼まれた作業が終わったら、ふだんいる別の画面へ戻る（設定の「ふだんいる画面」。Rust の screens.rs） ----
const goingHome = new GoingHome();
void backend.onGoHome((go) => (go ? goingHome.ask() : goingHome.cancel()));
async function goHome() {
  // 消えてから「戻れない」と分かると、同じ場所で消えて出るだけになるので、先に確かめる
  if (!(await backend.mayGoHome())) return;
  stroll.cancel("ふだんの画面へ戻る");
  const puffed = puffAway();
  const mine = gone;
  try {
    await puffed;
    const resized = nextResize();
    if (await backend.goHome()) {
      await resized;
      await syncStage();
      nemu.placeAt(stage.width / 2);
    }
  } catch (error) {
    // 消えている途中でまた出されたのは、失敗ではない
    if (!(error instanceof DOMException && error.name === "AbortError")) console.error(error);
  }
  // 途中で失敗しても、見えないままにしない。家に戻った・ほかのキャラに替わるところなら、そちらに任せる
  if (inRoom || quitting || gone !== mine) return;
  mine?.cancel();
  fx.play("puff");
}
function stepGoingHome(dt: number) {
  const free = !quitting && !inRoom && !entering() && script === null && !bubble.shown && !clickThrough.hit && !nemu.spinning;
  // 部屋に戻ったら、次に出てくるときに Rust がふだんの画面へ出す
  if (goingHome.tick(dt, free, nemu.holding || inRoom)) void goHome().catch(console.error);
}

/** ウィンドウの大きさが変わるのを待つ（別のモニターへ移したあと）。変わらなくても ms ミリ秒で進む */
function nextResize(ms = 600): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      window.removeEventListener("resize", done);
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(done, ms);
    window.addEventListener("resize", done);
  });
}

/** 検索欄（#typed）を下にずらす量（CSS ピクセル、大きさ 100% のとき）。指先が欄の上のふちに乗って見えるように、少しだけ重ねる */
const TYPED_TUCK = 6;
/** 検索欄の倍率の下限。小さくしたときも文字が読めるように */
const TYPED_MIN_SCALE = 0.75;

/** 打っているあいだ、検索欄を両手の指先の下（体の手前）に、NEMU. の大きさに合わせて置く */
function placeTyped() {
  if (nemu.typingFinished) keyboard.hold();
  const tips = (["left", "right"] as const).flatMap((side) => {
    const tip = nemu.typingTip(side);
    return tip ? [tip] : [];
  });
  const x = tips.length > 0 ? tips.reduce((sum, t) => sum + t.x, 0) / tips.length : nemu.x;
  const y = tips.length > 0 ? Math.max(...tips.map((t) => t.y)) - TYPED_TUCK * SIZE : nemu.handY;
  keyboard.place(x, y, Math.max(TYPED_MIN_SCALE, SIZE));
}

// ---- 押した場所に出る波紋（ani_クリック など）。クリックは通すので、操作のじゃまはしない ----
function ripple(x: number, y: number, typing = false) {
  const el = document.createElement("div");
  el.className = typing ? "ripple typing-ripple" : "ripple";
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  document.body.append(el);
  el.addEventListener("animationend", () => el.remove());
}

// ---- キャラを替える（characters/index.ts の一覧から選ぶ）。選んだキャラは、次に起動したときも出る ----
const CHARACTER_KEY = "nemu.character";
const FAREWELL_KEY = "nemu.lastFarewell";
let characterLoads = 0;
let activeCharacter: CharacterDef | undefined;
let lastSample: string | undefined;

function applyCharacter(load: number, body: CharacterBody, character?: CharacterDef) {
  // 読んでいるあいだに、別のキャラが選ばれた
  if (load !== characterLoads) {
    body.dispose();
    return false;
  }
  // 出てきたときの向きは、360° のどの向きにもなる（使う人のほうを向いて出てくるとは決めない）
  body.setFacing?.((Math.random() * 2 - 1) * Math.PI);
  nemu.setBody(body);
  stage.releaseImages(body.object);
  activeCharacter = character;
  lastSample = undefined;
  return true;
}

async function useCharacter(id: string) {
  const def = findCharacter(id) ?? findCharacter(DEFAULT_CHARACTER)!;
  const load = ++characterLoads;
  const body = await def.create();
  if (applyCharacter(load, body, def)) {
    localStorage.setItem(CHARACTER_KEY, def.id);
  }
}

/**
 * キャラを読みこんでいるあいだに来た指示。読みこみ終わったら、新しい体で順に動く。
 * ネムとネルカの入れ替え（src-tauri/src/place.rs）では、キャラを替える指示のすぐあとに「出てくる」が来るので、
 * 前の体で出てきてから体が替わらないように待たせる
 */
let waitingForCharacter: BodyCommand[] | null = null;

/** キャラを替える。もう出ているキャラなら、読みなおさない */
function switchCharacter(id: string, again = false) {
  if (!again && !waitingForCharacter && activeCharacter?.id === id) return;
  waitingForCharacter ??= [];
  const load = useCharacter(id).catch(console.error);
  const loadNumber = characterLoads;
  void load.then(() => {
    // 読んでいるあいだに、また別のキャラが選ばれた：そちらを読み終わるまで待つ
    if (loadNumber !== characterLoads) return;
    const waiting = waitingForCharacter ?? [];
    waitingForCharacter = null;
    for (const command of waiting) handle(command);
  });
}

// ---- 3D モデル（cloth-choice.ts）と関節の動き（joint-choice.ts）。設定で選びなおしたら、体を読みなおす。ネムのほかには関係ない ----
window.addEventListener("storage", (event) => {
  const changed =
    (event.key === CLOTH_KEY && clothChoice(event.oldValue) !== clothChoice(event.newValue)) ||
    (event.key === JOINT_KEY && jointChoice(event.oldValue) !== jointChoice(event.newValue));
  if (!changed) return;
  if (activeCharacter?.id === DEFAULT_CHARACTER) switchCharacter(DEFAULT_CHARACTER, true);
});

/** バックエンドからの指示の入り口。キャラを読みこんでいるあいだは、読み終わるまで待たせる */
function receive(command: BodyCommand) {
  if (command.type !== "setCharacter" && waitingForCharacter) {
    waitingForCharacter.push(command);
    return;
  }
  handle(command);
}

function chooseLine(lines: readonly [string, ...string[]], previous: string | null | undefined) {
  const choices = lines.length > 1 ? lines.filter((line) => line !== previous) : lines;
  return choices[Math.floor(Math.random() * choices.length)];
}

// ---- 影をつける・消す。選んだものは、次に起動したときも同じ（はじめはつける） ----
const SHADOW_KEY = "nemu.shadow";
function useShadow(on: boolean) {
  shadow.enabled = on;
  localStorage.setItem(SHADOW_KEY, on ? "on" : "off");
  void backend.send({ type: "shadow", on });
}

// ---- NEMU. の大きさ（%）。設定画面のスライダーが同じ localStorage を書きかえるので、storage のイベントで合わせる ----
const SIZE_KEY = "nemu.size";
function useSize(value: string | null) {
  const percent = Number(value);
  stage.setSize(value !== null && Number.isFinite(percent) ? percent : SIZE_DEFAULT);
}
useSize(localStorage.getItem(SIZE_KEY));
window.addEventListener("storage", (event) => {
  if (event.key === SIZE_KEY) useSize(event.newValue);
});
// ---- 声（#343）。オン・オフと音量（#347）は設定の画面と同じ localStorage。
// チャットの返事はバックエンドが読む。ほかの吹き出しは、出したときにここから頼む（NEMU-Lab #74） ----
void configureVoice();
/** 声があるのはネムだけ（ほかのキャラのセリフを、ネムの声で読まない） */
const hasVoice = () => activeCharacter?.id === DEFAULT_CHARACTER;
function sayAloud(text: string, emotion: Emotion | undefined, queue: BubbleQueue) {
  if (hasVoice()) sayBubble(text, emotion, queue);
}
/** 終わりのあいさつ。声が言い終わる前に消えないように、声を出すときは吹き出しを少し長く出す（足す時間を返す、ミリ秒） */
function sayFarewell(line: string): number {
  if (!hasVoice() || !voiceOn()) return 0;
  void speakText(line, "relaxed");
  return 800;
}
window.addEventListener("storage", (event) => {
  if (event.key === null || VOICE_KEYS.includes(event.key)) {
    void configureVoice();
    void checkHumVoice();
  }
});
// 改善の切り替え：バックエンドで使うものを渡す。夜だけ声を小さくする改善は、時刻をまたいだら渡し直す
let nightVoice = improved("night-voice") && isNight();
function useNightVoice() {
  const next = improved("night-voice") && isNight();
  if (next === nightVoice) return;
  nightVoice = next;
  void configureVoice();
}
watchImprovements(() => {
  useNightVoice();
  if (backend.name === "tauri") void invoke("improvements_set", { ids: improvementsOn() }).catch(console.error);
});
window.setInterval(useNightVoice, 60_000);
void checkHumVoice();
window.setInterval(checkHumVoice, 60_000);

// ---- 声に合わせて口を動かす（リップシンク。lip-sync.ts）----
// 声のワーカーが、鳴らし始めに口の形を、鳴っているあいだは場所を、止めたら null を送ってくる（src-tauri/src/voice.rs）。
// デスクトップにいるキャラの声のときだけ動かす（ネムがいるときに、グループのネルカの返事で口を動かさない）
function onLipReport(report: LipReport) {
  if ("lipAt" in report) {
    nemu.lipSync.sync(report.lipAt);
  } else if (report.lip === null) {
    nemu.lipSync.stop();
  } else if (lipSpeakerFits(report.lip.speaker, activeCharacter?.id ?? DEFAULT_CHARACTER)) {
    nemu.lipSync.start(report.lip);
    keepBusy();
  }
}
if (backend.name === "tauri") {
  void listen<LipReport>("voice-lip", (event) => onLipReport(event.payload));
  void listen("hear-nod", () => {
    nemu.nodAlong();
    keepBusy();
  });
  // 名前を呼ばれた（決定 108）：歩くのや気ままな動きをやめて、こちらを向いて聞く
  void listen("hear-call", () => {
    stroll.cancel("呼ばれた");
    will.stop();
    nemu.attend();
    keepBusy();
  });
  // ネム宛てではないが気になる声（決定 100）。空くのが遅れたら、やめる
  void listen("hear-notice", () => heed.once("voice", 4));
  // ルーティンの時間に、話しかけずに身ぶりだけにした（決定 101）
  void listen("routine-gesture", () => heed.once("routine", 8));
  void listen<boolean>("voice-making", (event) => {
    voiceMakingUntil = event.payload ? performance.now() + VOICE_MAKING_MAX : 0;
  });
} else if (import.meta.env.DEV) {
  // ブラウザ（npm run dev）で口の動きを確かめる：window.nemuLip({ lip: { speaker: "nemu", fps: 50, frames: [...] } })
  Object.assign(window, { nemuLip: onLipReport, nemuActor: nemu });
}

// ---- バックエンドからの指示 ----
/** 続けて話すとき、次の吹き出しを出すまでのあいだ（同じ吹き出しの文字が変わっただけに見えないように） */
const NEXT_LINE_GAP_MS = 300;
/** 話しはじめるたびに増やす。続けて話している途中でほかのセリフが来たら、残りを出さないために使う */
let speech = 0;

/** VRM でないファイルを落とされたとき（改善の切り替えの drop-reply） */
const DROP_LINE = "これは読めないみたい。ファイルを見せるなら、チャットに入れてね。";
/** 曲を聞いている途中で話しかけられたときの、聞き返すひとこと */
const ASK_BACK_LINE = "……ん、何？";

/** セリフを 1 つずつ吹き出しに出す。全部言い終えたら onEnd(false)、途中でほかのセリフに替わったら onEnd(true) */
function speak(lines: string[], emotion: Emotion | undefined, onEnd: (interrupted: boolean) => void, aloud = true) {
  const turn = ++speech;
  // 言うことがあれば、鼻歌はやめる（セリフの声が、鼻歌の終わりを待たないように）
  hum.stop();
  const next = (i: number) => {
    // 前のセリフの終わりの処理（表情を戻す）が先に走るので、表情は show のあとで変える
    bubble.show(lines[i], (interrupted) => {
      if (!interrupted && i + 1 < lines.length) {
        window.setTimeout(() => {
          if (turn === speech) next(i + 1);
        }, NEXT_LINE_GAP_MS);
        return;
      }
      if (!interrupted) {
        nemu.setEmotion("neutral");
        nemu.talking = false;
      }
      onEnd(interrupted);
    });
    nemu.setEmotion(emotion ?? "neutral");
    nemu.talking = true;
    if (aloud) sayAloud(lines[i], emotion, i === 0 ? "next" : "more");
  };
  if (lines.length > 0) next(0);
  else onEnd(false);
}

const commandActivities = { stopScript, nemu, stroll, will };

function handle(command: BodyCommand) {
  if (quitting) return;
  // 指示が来たら、すぐ動けるように描く回数を上げる（家にいて休んでいるあいだも、ここで起きる）
  keepBusy(COMMAND_BUSY);
  interruptForCommand(command, commandActivities);
  // ほかのセリフ・いなくなる指示のあとに、触られたことへの返しを出さない
  if (command.type !== "poked" && command.type !== "task") touch.cancel();
  const id = "id" in command ? command.id : undefined;
  const done = (interrupted: boolean) => {
    if (id != null) void backend.send({ type: "done", id, interrupted });
  };
  switch (command.type) {
    case "walkTo":
      nemu.walkTo(command.x, done, "instructed");
      break;
    case "jump":
      nemu.jump(done);
      break;
    case "crouch":
      nemu.crouch(command.seconds, done);
      break;
    case "tap": {
      const touched = () => {
        const at = nemu.fingertip;
        if (at) ripple(at.x, at.y);
        if (command.id != null) void backend.send({ type: "touched", id: command.id });
      };
      if (command.front) nemu.tapInFront(touched, done);
      else nemu.tap(command.x, command.y, touched, done);
      break;
    }
    case "typeText":
      nemu.typeText(
        command.text,
        command.x,
        (typed) => keyboard.show(typed),
        (interrupted) => {
          keyboard.hide();
          done(interrupted);
        },
      );
      break;
    case "pickPoint":
      setPicking(command.on);
      break;
    case "panel":
      if (command.on && nemu.panelAmount < 0.02) panel.clear();
      nemu.panel(command.on, () => {
        const tip = nemu.fingertip;
        if (tip) panel.poke(tip.x, tip.y, nemu.x, nemu.handY);
      });
      break;
    case "followCursor":
      nemu.setFollow(command.mode === "off" ? null : command.mode);
      break;
    case "scroll":
      nemu.scroll(command.direction !== "up", command.seconds, done);
      break;
    case "pocket": {
      // 閉じたタブが戻った：紙がまだ手もとなら、しまうのをやめる。紙はいまの場所から、元のウィンドウのほうへ戻りながら消える
      if (command.restored) {
        nemu.stopPocket(() => pocketView.giveBack());
        done(false);
        break;
      }
      const { x, y, width, height } = command;
      const from = x != null && y != null ? { x, y, width: width ?? 0, height: height ?? 0 } : null;
      // しまっている途中なら、最初からやり直さず、束に重ねるか、しまい終えてからまとめてしまう
      if (nemu.pocketMore(from, command.title, command.count)) {
        done(false);
        break;
      }
      nemu.pocket(from, command.title, done, command.style, command.count);
      break;
    }
    case "openTab": {
      // 投げる先。大きさを省いたら小さな紙にする（場所を省いたら、actor が頭の上の少し横にする）
      // 紙が画面の外へはみ出さないように寄せる（デモでは、画面のいちばん上の「新しいタブ」のボタンをめがけて投げる）
      const { x, y } = command;
      const width = command.width ?? 220 * SIZE;
      const height = command.height ?? 150 * SIZE;
      const inside = (v: number, size: number, max: number) => Math.min(Math.max(v, size / 2 + 8), Math.max(size / 2 + 8, max - size / 2 - 8));
      const to = x != null && y != null ? { x: inside(x, width, stage.width), y: inside(y, height, stage.height), width, height } : null;
      nemu.pocket(to, command.title || "新しいタブ", done, "out");
      break;
    }
    case "pressAt": {
      const touched = () => {
        ripple(command.x, command.y);
        if (command.id != null) void backend.send({ type: "touched", id: command.id });
      };
      // 押しに行くあいだ、そばの札（#434）を押す場所に重ねない
      const target = { x: command.x, y: command.y };
      pressTarget = target;
      const pressed = (interrupted: boolean) => {
        if (pressTarget === target) pressTarget = null;
        done(interrupted);
      };
      if (command.adaptive) nemu.pressForAction(command.x, command.y, touched, pressed, command.id);
      else nemu.pressAt(command.x, command.y, touched, pressed, command.style, command.id);
      break;
    }
    case "pressSample": {
      const at = nemu.samplePress(command.style);
      nemu.pressAt(at.x, at.y, () => ripple(at.x, at.y), done, command.style);
      break;
    }
    case "pressLowSample": {
      const press = () => {
        const at = nemu.sampleLow(command.how);
        // 押すふりだけなので、手が届いたら、すぐ戻してよいと伝える（クリックを送るバックエンドの代わり）
        nemu.pressAt(
          at.x,
          at.y,
          () => {
            ripple(at.x, at.y);
            nemu.release();
          },
          done,
        );
      };
      const start = nemu.sampleLowStart(command.how);
      if (start) nemu.moveTo(start.x, start.y, (interrupted) => (interrupted ? done(true) : press()), undefined, true);
      else press();
      break;
    }
    case "sample":
      playSample(command.motion);
      break;
    case "tryDance": {
      const dance = dances.find((d) => d.id === command.dance);
      if (dance) nemu.sampleDance(dance);
      break;
    }
    case "release":
      nemu.release(command.id);
      break;
    case "cancelPress":
      nemu.cancelPress(command.id);
      break;
    case "headphones":
      if (command.action === "full") runHeadphones();
      else nemu.headphones(command.action);
      break;
    case "spokenTo":
      danceChoice.spokenTo();
      hum.stop();
      hush(HUSH_ASKED);
      // 曲を聞いている途中で話しかけられたら、ヘッドホンを外しながら聞き返す。返事が来たら、その吹き出しに替わる
      if (nemu.askBack()) speak([ASK_BACK_LINE], undefined, () => {});
      break;
    case "feel":
      nemu.feelAlong(asFeeling(command.mood));
      break;
    case "choose": {
      const answer = danceChoice.choose(command.what, command.own);
      if (command.id != null) void invoke("body_chose", { id: command.id, answer }).catch(console.error);
      break;
    }
    case "settle":
      danceChoice.settle(command.dancing);
      break;
    case "hush":
      heed.stop();
      touch.stop();
      will.stop();
      hum.stop();
      if (command.quiet) danceChoice.choose("stop");
      break;
    case "spokenOver":
      danceChoice.replied();
      nemu.stopListening();
      break;
    case "strollNow":
      stroll.startNow();
      break;
    case "poked":
      void touch.clicked(() => {
        if (nemu.panelAmount > 0.02) panel.step("！");
        speak(["！"], "surprised", done);
      });
      break;
    case "say":
      if (nemu.panelAmount > 0.02) panel.step(command.text);
      speak([command.text], command.emotion, done);
      break;
    case "chatReply":
      danceChoice.replied();
      hushedUntil = 0; // このあとは、待機の場面（together）が止める
      if (isNemu()) will.cared(0.4, true);
      if (nemu.panelAmount > 0.02 && !command.seen) panel.step(command.text);
      speak([command.text], undefined, done, false); // 声は、チャットの側が返事の全文を読む
      nemu.sayReply(command.said, asFeeling(command.mood), bubbleMs(command.text) / 1000, command.felt);
      break;
    case "sayLines":
      speak(command.lines, command.emotion, done);
      break;
    case "status":
      if (nemu.panelAmount > 0.02) {
        if (command.state === "done" || command.state === "trouble") panel.finish(command.state);
        else if (command.text) panel.step(command.text);
      }
      if (command.state === "done") fx.play("sparkle");
      else if (command.state === "trouble") fx.play("sweat");
      else if (command.state === "waiting") fx.play("question");
      stateMark.set(command.state, command.text);
      nemu.setState(command.state);
      // できた・困ったは、吹き出しが出ていなければ表情でも見せる（吹き出しはセリフの表情を優先）
      if (!bubble.shown && (command.state === "done" || command.state === "trouble")) {
        nemu.setEmotion(command.state === "done" ? "happy" : "sad");
      }
      break;
    case "task":
      taskChip.set(command.doing);
      break;
    case "notice":
      // 気づいてほしいので、出すときに小さく跳ねる
      if (command.count > 0 && !notice.shown) {
        void heed.news("task", () => nemu.hop());
        fx.play("exclaim");
      }
      notice.setCount(command.count);
      break;
    case "saySample": {
      lastSample = chooseLine(activeCharacter?.sampleLines ?? GENERIC_SAMPLE_LINES, lastSample);
      handle({ type: "say", text: lastSample });
      break;
    }
    case "setCharacter":
      switchCharacter(command.character);
      break;
    case "setShadow":
      useShadow(command.on);
      break;
    case "motionLabel":
      useMotionLabel(command.on ?? !motionLabelOn);
      break;
    case "idle":
      nemu.playIdle(command.act);
      break;
    case "sit":
      nemu.sit(command.on);
      break;
    case "appear": {
      // 家からドラッグで出てきた：離したところでつかまれていた形にして、その下へ下りる
      if (opening && opening.playState !== "finished") opening.finish();
      canvas.getAnimations().forEach((a) => a.cancel());
      nemu.grab(nemu.x, nemu.groundY);
      nemu.dragTo(command.x, command.y + APPEAR_BELOW_CURSOR);
      nemu.letGo();
      fx.play("puff");
      fx.play("sparkle");
      break;
    }
    case "effect":
      fx.play(command.kind);
      break;
    case "react":
      // うまくいった・うまくいかなかったは、頭の上にも漫符を出す（作業の「できた」「困った」と同じ）
      if (command.kind === "success") fx.play("sparkle");
      else if (command.kind === "failure") fx.play("sweat");
      nemu.react(command.kind);
      break;
    case "quit": {
      // 起動直後に来た指示は、準備完了を知らせたあとにバックエンドからもう一度受け取る。
      if (!opening) break;
      quitting = true;
      opening.finish();
      if (nemu.holding) nemu.letGo();
      if (nemu.spinning) nemu.endSpin();
      nemu.setFollow(null);
      stateMark.set("idle");
      nemu.setState("idle");
      notice.setCount(0);
      taskChip.set(null);
      const line = chooseLine(activeCharacter?.farewellLines ?? GENERIC_FAREWELL_LINES, localStorage.getItem(FAREWELL_KEY));
      localStorage.setItem(FAREWELL_KEY, line);
      nemu.setEmotion("relaxed");
      bubble.show(line, () => void fadeOut().catch(console.error), sayFarewell(line));
      break;
    }
    case "vanish": {
      // 起動直後に来た指示は、準備完了を知らせたあとにバックエンドからもう一度受け取る。
      if (!opening || quitting) break;
      quitting = true;
      opening.finish();
      canvas.getAnimations().forEach((a) => a.cancel());
      if (nemu.holding) nemu.letGo();
      if (nemu.spinning) nemu.endSpin();
      nemu.setFollow(null);
      stateMark.set("idle");
      notice.setCount(0);
      taskChip.set(null);
      bubble.clear();
      fx.clear();
      void vanish().catch(console.error);
      break;
    }
    case "leave": {
      // 部屋に戻る：ボフッと消えて、けむりが晴れたら知らせる（バックエンドが体のウィンドウを隠す）
      if (quitting) break;
      if (opening && opening.playState !== "finished") opening.finish();
      if (nemu.holding) nemu.letGo();
      if (nemu.spinning) nemu.endSpin();
      nemu.setFollow(null);
      bubble.clear();
      // 話している途中で消えると、吹き出しの終わりの処理（表情を戻す）が走らないので、ここで戻す
      nemu.setEmotion("neutral");
      nemu.talking = false;
      fx.clear();
      void puffAway()
        .then(() => backend.send({ type: "left" }))
        .catch((error: unknown) => {
          // 消えている途中でまた出された（appear・登場が縮みを取り消した）ときは、知らせない
          if (!(error instanceof DOMException && error.name === "AbortError")) console.error(error);
        });
      break;
    }
    default:
      command satisfies never;
  }
}
await backend.onCommand(receive);
await backend.onPlace((place) => {
  inRoom = place === "room";
  touch.cancel();
  keepBusy(COMMAND_BUSY);
});
window.nemu = { send: receive };
if (import.meta.env.DEV) window.nemu.previewCue = (raised = false) => cue.preview(shuffleTopics(), raised);
setupMotionDemo(
  document.querySelector<HTMLDivElement>("#motion-demo")!,
  receive,
  () => nemu.x,
  () => shadow.enabled,
  stage,
  CHARACTERS,
);

// ---- 頭を撫でる（pat）：ボタンを押さずに、頭の上でカーソルを往復させる。ハートとセリフを出す ----
// 体の動きと顔は、アプリ（actor/pat.ts）とキャラの体が決める。ここは、体の外に出すものだけ
/** 撫でている途中のセリフ（わしゃわしゃ・眠くなった）は、続けて出さない（ミリ秒） */
const PAT_LINE_GAP = 6000;
let patLineAt = -Infinity;
let lastPatLine: string | undefined;
const patHand = document.querySelector<HTMLDivElement>("#pat-hand")!;
/** 頭をぶつけたときに吹き出しを出してから、次のセリフを出せるまで（ミリ秒） */
const HEAD_BUMP_LINE_GAP = 4000;
const HEAD_BUMP_LINES = ["いたっ！", "きをつけてね…"] as const;
let headBumpLineAt = -Infinity;
let headBumpBubble = false;

function heart(x: number, y: number, kind: "heart" | "spark" = "heart") {
  const el = document.createElement("div");
  el.className = `pat-heart ${kind}`;
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  el.style.setProperty("--size", `${15 + Math.random() * 9}px`);
  el.style.setProperty("--drift", `${(Math.random() * 2 - 1) * 26}px`);
  el.style.setProperty("--turn", `${(Math.random() * 2 - 1) * 22}deg`);
  document.body.append(el);
  el.addEventListener("animationend", () => el.remove());
}

function patLine(kind: keyof PatLines) {
  // ほかのセリフ（チャットの返事など）のじゃまはしない
  if (bubble.shown || quitting || !touch.chatty) return;
  lastPatLine = chooseLine((activeCharacter?.patLines ?? GENERIC_PAT_LINES)[kind], lastPatLine);
  patLineAt = performance.now();
  showReactionLine(lastPatLine);
}

function showReactionLine(line: string, besideHead = false) {
  nemu.talking = true;
  bubble.show(line, (interrupted) => {
    headBumpBubble = false;
    if (!interrupted) nemu.talking = false;
  });
  headBumpBubble = besideHead;
  sayAloud(line, besideHead ? "surprised" : "relaxed", "light");
}

nemu.onHeadBump = () => {
  const now = performance.now();
  if (quitting || bubble.shown || now - headBumpLineAt < HEAD_BUMP_LINE_GAP) return;
  headBumpLineAt = now;
  fx.play("shock");
  showReactionLine(chooseLine(HEAD_BUMP_LINES, undefined), true);
};

nemu.onPat = (event) => {
  switch (event.type) {
    case "start":
      if (isNemu()) will.cared(0.4);
      touch.patBegan(fakeCursor === null);
      break;
    case "stroke":
      if (event.mood === "enough") break;
      heart(event.x + (Math.random() * 2 - 1) * 10, event.y - 8, event.mood === "tickled" ? "spark" : "heart");
      break;
    case "mood":
      if ((event.mood === "tickled" || event.mood === "sleepy") && performance.now() - patLineAt > PAT_LINE_GAP) {
        patLine(event.mood);
      }
      break;
    case "end": {
      touch.patEnded();
      if (!event.after) break;
      patLine(event.after);
      // 照れたときは、頭の上にハートをまとめて出す
      const head = nemu.headSpot;
      const count = event.after === "shy" && touch.chatty ? 3 : 0;
      for (let i = 0; i < count; i++) {
        window.setTimeout(() => heart(head.x + (i - 1) * 22, head.y - head.r * 0.9), i * 110);
      }
      break;
    }
    default:
      event satisfies never;
  }
};

/** カーソルが頭の上にあるあいだ、カーソルを手の形にする（撫でられると分かるように） */
let handCursor = false;
function showHandCursor() {
  // 押す場所を選んでもらっているあいだ（クリックを試す）は、十字のカーソルのままにする
  const hand = !quitting && !clickThrough.picking && (nemu.pattable || nemu.patted);
  if (hand === handCursor) return;
  handCursor = hand;
  canvas.classList.toggle("pat", hand);
}

/** なでられはじめたとき */
let patSince: number | null = null;
/** なでられ終わったら、その長さを知らせる（決定 095） */
function tellPat() {
  // デスクトップにネルカがいるときは、ネムのされたことにしない
  if (!isNemu()) {
    patSince = null;
    return;
  }
  if (nemu.patted === (patSince !== null)) return;
  if (patSince !== null) void backend.send({ type: "handled", how: "pat", ms: Math.round(performance.now() - patSince), side: null });
  patSince = nemu.patted ? performance.now() : null;
}

// ---- リアクションのエフェクト（漫符、effects.ts）。体の canvas の上に重ねた 2D の canvas に、頭のてっぺんを基準に描く ----
// canvas は頭のまわりだけの大きさにして、頭についていかせる。ウィンドウ（＝画面）全体の大きさにすると、
// エフェクトが出ているあいだ、画面全体を毎フレーム合成し直すことになる
const fxCanvas = document.createElement("canvas");
fxCanvas.className = "effects";
fxCanvas.setAttribute("aria-hidden", "true");
document.body.append(fxCanvas);
const fxCtx = fxCanvas.getContext("2d")!;
const fx = new Effects();
let fxDrawn = false;
/** canvas の広さ（エフェクトの大きさ s の何倍か。頭のてっぺんから左右・上・下）。いちばん広がるエフェクト（ぽんっ・ガーン）が入る広さ */
const FX_BOX = { side: 3, up: 3, down: 4.5 };
function drawEffects(dt: number) {
  fx.update(dt);
  if (!fx.active && !fxDrawn) return;
  const head = nemu.headSpot;
  const s = head.r * 0.85;
  const y = nemu.crownY + head.r * 0.35;
  // 大きさは 16 px 刻みで決める（頭の半径が少し変わるたびに canvas を作り直さないように）
  const width = Math.ceil((s * FX_BOX.side * 2) / 16) * 16;
  const height = Math.ceil((s * (FX_BOX.up + FX_BOX.down)) / 16) * 16;
  const w = Math.round(width * devicePixelRatio);
  const h = Math.round(height * devicePixelRatio);
  if (fxCanvas.width !== w || fxCanvas.height !== h) {
    fxCanvas.width = w;
    fxCanvas.height = h;
    fxCanvas.style.width = `${width}px`;
    fxCanvas.style.height = `${height}px`;
  }
  const left = Math.round(head.x - width / 2);
  const top = Math.round(y - s * FX_BOX.up);
  fxCanvas.style.transform = `translate(${left}px, ${top}px)`;
  fxCtx.setTransform(1, 0, 0, 1, 0, 0);
  fxCtx.clearRect(0, 0, w, h);
  fxDrawn = fx.active;
  if (!fx.active) return;
  fxCtx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, -left * devicePixelRatio, -top * devicePixelRatio);
  fx.draw(fxCtx, head.x, y, s);
}

/** 家から出てくるとき、離したカーソルから足もとまで（CSS ピクセル）。つまんだのは胸のあたり */
const APPEAR_BELOW_CURSOR = 70;

// ---- NEMU. をクリック・ドラッグ ----
// 押して動かさずに離したらクリック、動かしたらドラッグ（離した場所に置く）。
// Ctrl を押しながらドラッグすると、3D のソフトでモデルを回すように左右に回す（#170）。Ctrl＋クリックで正面に戻す
/**
 * マウスでつかんでいる・回しているか。「動きを見る」の見本（grab・spin など）がつかんでいるあいだは false。
 * 下の後始末（捕捉を失ったら離すなど）は、マウスでつかんだときだけにする（見本を途中で切らないように）
 */
let pointerDrag = false;
let holdSince = 0;
canvas.addEventListener("pointerdown", (e) => {
  if (quitting || e.button !== 0 || !clickThrough.hit) return;
  // 前のドラッグが残っていたら、ここで静かに終える（すぐ再度つかんだときに、古いずれを使わない）
  dropQuietly();
  // NEMU. の外で押したまま入ってきた押下（範囲選択など）では、つかまない。
  // pressFrom は Rust が見た「押し始めた場所」。NEMU. の上で押していれば pressOnNemu が true になっている
  if (pressFrom && !pressOnNemu && Math.hypot(e.clientX - pressFrom.x, e.clientY - pressFrom.y) >= OUTSIDE_DRAG_START) return;
  stopScript();
  canvas.setPointerCapture(e.pointerId);
  lastDragPoint = { x: e.clientX, y: e.clientY };
  if (e.ctrlKey) nemu.startSpin(e.clientX);
  else nemu.grab(e.clientX, e.clientY);
  pointerDrag = nemu.spinning || nemu.holding;
  holdSince = performance.now();
});
canvas.addEventListener("pointermove", (e) => {
  if (!pointerDrag) return;
  // ボタンを離したのに pointerup が届かなかった（ほかのアプリが押下を横取りした）なら、ここで終える
  if ((e.buttons & 1) === 0) {
    dropQuietly();
    return;
  }
  lastDragPoint = { x: e.clientX, y: e.clientY };
  if (nemu.spinning) nemu.spinTo(e.clientX);
  else nemu.dragTo(e.clientX, e.clientY);
});

// ---- つかんだまま別のモニターへ運ぶ（#33） ----
// NEMU. のウィンドウは1枚のモニターだけを覆う。ウィンドウの外（別のモニター）で離したら、
// ウィンドウごとそのモニターへ移し、離した場所に NEMU. を置く。モニターの判定と移動は Rust（stage.rs の stage_follow_cursor）
/** つかんでいるあいだに最後に見たカーソルの位置（ウィンドウの外に出ると、範囲の外の値になる） */
let lastDragPoint = { x: 0, y: 0 };
const pointOutsideStage = () =>
  lastDragPoint.x < 0 || lastDragPoint.y < 0 || lastDragPoint.x >= window.innerWidth || lastDragPoint.y >= window.innerHeight;
/** ウィンドウの外で離したなら、ウィンドウをそのモニターへ移してから離す。移したら true */
function dropOnOtherMonitor(): boolean {
  if (!nemu.holding || nemu.spinning || !pointOutsideStage()) return false;
  void (async () => {
    try {
      const at = await backend.followCursor();
      if (at) {
        await nextResize();
        await syncStage();
        nemu.dragTo(at.x, at.y);
        lastDragPoint = at;
      }
    } finally {
      if (nemu.holding && nemu.letGo()) touch.moved("carry");
    }
  })();
  return true;
}

const release = (event: PointerEvent) => {
  if (!pointerDrag) return;
  pointerDrag = false;
  if (nemu.spinning) {
    if (nemu.endSpin()) touch.moved("spin");
    return;
  }
  if (!nemu.holding) return;
  if (dropOnOtherMonitor()) return;
  if (!nemu.letGo()) {
    will.stop();
    if (isNemu()) will.cared(0.3);
    if ((!notice.shown || bubble.shown) && cue.request()) return;
    nemu.hop();
    if (isNemu()) void backend.send({ type: "handled", how: "click", ms: 0, side: null });
    void backend.send({ type: "clicked" });
    return;
  }
  touch.moved("carry");
  const side = (["left", "middle", "right"] as const)[Math.max(0, Math.min(2, Math.floor((event.clientX / window.innerWidth) * 3)))];
  if (isNemu()) void backend.send({ type: "handled", how: "hold", ms: Math.round(performance.now() - holdSince), side });
  // 家のウィンドウの上で離したら、家に戻る（バックエンドが決める）
  void backend.send({ type: "dropped", x: event.clientX, y: event.clientY });
};
/**
 * 押下が途中で終わった（捕捉を失った・取り消された・ウィンドウが選ばれなくなった）ときの終わり方。
 * クリック扱い（はねる・clicked を送る）にはしない。動かしていた分だけ、離した場所に置く
 */
function dropQuietly() {
  if (!pointerDrag) return;
  pointerDrag = false;
  if (nemu.spinning) nemu.endSpin();
  if (dropOnOtherMonitor()) return;
  if (nemu.holding) nemu.letGo();
}
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", dropQuietly);
// pointerup のあとにも来るが、そのときはもう離しているので何もしない
canvas.addEventListener("lostpointercapture", dropQuietly);
window.addEventListener("blur", dropQuietly);

// ---- ほかのアプリで何かをドラッグしているか（近づいたら NEMU. がよける） ----
// NEMU. の外でボタンを押して、押したまま少し動かしたらドラッグ中とみなす。
// 押しただけ（クリック）や、NEMU. をつかんでいるときは、ドラッグ中にしない
const OUTSIDE_DRAG_START = 8; // CSS ピクセル
let pressFrom: { x: number; y: number } | null = null;
let pressOnNemu = false;
/** Rust が最後に知らせた、マウスのボタンを押しているか */
let buttonDown = false;
/**
 * ボタンを離したのに、WebView に pointerup も pointermove も届かないことがある（範囲選択の画面が押下を横取りしたときなど）。
 * そのときは Rust が見たボタンの状態で、少し待ってからつかむのを終える。
 * すぐ終えないのは、ふつうのクリックで pointerup より先に Rust の知らせが届いても、クリックとして扱うため
 */
const STUCK_DRAG_WAIT = 250; // ミリ秒
let stuckDragTimer: number | undefined;
function watchOutsideDrag(x: number, y: number, button: boolean) {
  buttonDown = button;
  if (!button) {
    pressFrom = null;
    nemu.setOutsideDrag(false);
    if (pointerDrag && stuckDragTimer === undefined) {
      stuckDragTimer = window.setTimeout(() => {
        stuckDragTimer = undefined;
        if (!buttonDown) dropQuietly();
      }, STUCK_DRAG_WAIT);
    }
    return;
  }
  if (!pressFrom) {
    pressFrom = { x, y };
    pressOnNemu = clickThrough.hit || nemu.holding || nemu.spinning;
  }
  if (pressOnNemu || nemu.holding || nemu.spinning) return;
  if (Math.hypot(x - pressFrom.x, y - pressFrom.y) >= OUTSIDE_DRAG_START) nemu.setOutsideDrag(true);
}

// ---- クリックを試す（デバッグ用）：押す場所を選んでもらっているあいだは、画面のどこでもクリックを受け取る ----
const pickHint = document.querySelector<HTMLDivElement>("#pick-hint")!;
/** 右クリックで選ぶのをやめた直後。続いて来る contextmenu で設定を開かない */
let pickCancelled = false;
function setPicking(on: boolean) {
  clickThrough.picking = on;
  document.body.classList.toggle("picking", on);
  pickHint.hidden = !on;
}
// 吹き出しなどの上を押しても選べるように、ウィンドウ全体で先に受け取る
window.addEventListener("pointerdown", (e) => {
  if (!clickThrough.picking) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (e.button === 0) {
    void backend.send({ type: "picked", x: e.clientX, y: e.clientY });
    ripple(e.clientX, e.clientY);
  } else if (e.button === 2) {
    pickCancelled = true;
    void backend.send({ type: "pickCancelled" });
  } else {
    return;
  }
  // 1回選んだら、すぐクリックを下に通すのに戻す（NEMU. が本当に押すときに、NEMU. のウィンドウが受け取らないように）
  setPicking(false);
}, { capture: true });
window.addEventListener(
  "contextmenu",
  (e) => {
    if (!pickCancelled) return;
    pickCancelled = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  },
  { capture: true },
);

// 右クリックでチャットのウィンドウを開く。開いていれば閉じる（クリックで閉じるのは brain.rs）
if (backend.name === "tauri") {
  canvas.addEventListener("contextmenu", (e) => {
    if (import.meta.env.DEV && e.shiftKey) return;
    if (quitting || !clickThrough.hit || !nemu.isNear(e.clientX, e.clientY)) return;
    e.preventDefault();
    void invoke("toggle_settings").catch(console.error);
  });
}
if (!import.meta.env.DEV) {
  window.addEventListener("contextmenu", (e) => e.preventDefault());
}

// ---- VRM ファイルを NEMU. の上にドラッグ＆ドロップすると差し替える（人型のキャラとして動く） ----
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files[0];
  if (!file) return;
  const load = ++characterLoads;
  loadVrmBody(file)
    .then((body) => applyCharacter(load, body))
    .catch((error) => {
      console.error(error);
      if (improved("drop-reply")) speak([DROP_LINE], "sad", () => {}, false);
    });
});

// ---- デバッグ設定でオンにしたときだけ、クリック判定と fps を表示する（#677） ----
let desktopStatusOn = false;
let frames = 0;
let fps = 0;
let fpsSince = 0;
watchDesktopStatus((on) => {
  desktopStatusOn = on;
  if (!on) {
    statusEl.textContent = "";
    return;
  }
  // 非表示だった時間を fps の計測に含めない。
  frames = 0;
  fps = 0;
  fpsSince = performance.now();
});

function renderStatus(now: number) {
  frames++;
  if (now - fpsSince >= 1000) {
    fps = Math.round((frames * 1000) / (now - fpsSince));
    frames = 0;
    fpsSince = now;
  }
  const text =
    `${backend.name === "tauri" ? "Tauri" : "ブラウザで表示中（クリックを下に通すのは Tauri のときだけ）"}\n` +
    `${clickThrough.hit ? "NEMU. の上：クリックを受け取る" : "NEMU. の外：クリックを下に通す"}\n` +
    `切り替え ${clickThrough.toggles} 回 / 拡大率 ${Math.round(window.devicePixelRatio * 100)}% / ${fps} fps`;
  if (statusEl.textContent !== text) statusEl.textContent = text;
  // NEMU. の左下に置く。左に置く場所がない小さいウィンドウのときは、左上
  const left = nemu.x - PX_PER_METER * 1.2 - 300;
  statusEl.style.left = `${Math.max(8, left)}px`;
  statusEl.style.top = `${left < 8 ? 8 : stage.floorY - 70}px`;
}

// ---- いま動いているアニメーションの名前の札（#241）。足もとの下に出す。下に場所がなければ足もとの横 ----
// オン・オフは localStorage に残す。設定の画面は同じ localStorage を書きかえるので、storage のイベントで合わせる
const MOTION_LABEL_KEY = "nemu.motionLabel";
const motionLabel = document.querySelector<HTMLDivElement>("#motion-label")!;
setupVoiceLabel();
const heardWords = document.querySelector<HTMLDivElement>("#heard-words")!;
void watchHeardWords(heardWords, 2500);
const faceAsk = setupFaceAsk(document.querySelector<HTMLDivElement>("#face-ask")!);
let motionLabelOn = localStorage.getItem(MOTION_LABEL_KEY) === "on";
function useMotionLabel(on: boolean) {
  motionLabelOn = on;
  localStorage.setItem(MOTION_LABEL_KEY, on ? "on" : "off");
}
window.addEventListener("storage", (event) => {
  if (event.key === MOTION_LABEL_KEY) motionLabelOn = event.newValue === "on";
});
/** 登場・退場は体の外（キャンバスの動き）で見せるので、ここで足す */
let exiting = false;
function placeMotionLabel() {
  const names = motionLabelOn ? nemu.motionNames : [];
  if (opening && opening.playState !== "finished") names.unshift("ani_登場");
  if (exiting || quitting) names.unshift("ani_退場");
  const show = motionLabelOn && names.length > 0;
  if (motionLabel.hidden === show) motionLabel.hidden = !show;
  if (!show) return;
  const text = names.join(" ＋ ");
  if (motionLabel.textContent !== text) motionLabel.textContent = text;
  const below = nemu.feetY + 28 <= stage.height;
  motionLabel.style.left = `${below ? nemu.x : nemu.x + PX_PER_METER * 0.3}px`;
  // 腰かけているときは、ふちの下へ下ろした足の下に出す
  motionLabel.style.top = `${below ? nemu.feetY + 4 : nemu.groundY - 26}px`;
  motionLabel.style.transform = below ? "translateX(-50%)" : "none";
}

// ---- AI に任せた作業のそばの札（#434）。頭のすぐ上に出し、吹き出し・頭の上の印はその上に積む。押す場所・パネルには重ねない ----
const panelElement = document.querySelector<HTMLDivElement>("#panel")!;
/** 札を置き、頭の上に積むもの（吹き出し・印・「！」・カンペ）を上へずらす高さを返す */
function placeTaskChip(): number {
  if (!taskChip.shown) return 0;
  const avoid = panelElement.hidden ? [] : [panelElement.getBoundingClientRect()];
  return taskChip.place({
    x: nemu.x,
    headY: nemu.headY - 4,
    handY: nemu.handY,
    groundY: Math.max(nemu.groundY, nemu.feetY),
    avoid,
    press: pressTarget,
  });
}

// ---- 居眠りの「Zzz」。頭の右上に出す ----
const zzz = document.querySelector<HTMLDivElement>("#zzz")!;
function placeZzz() {
  const idle = nemu.idleMotion;
  const show = idle?.act === "doze" && idle.t > 2.5 && idle.w > 0.5 && !quitting;
  if (zzz.hidden === show) zzz.hidden = !show;
  if (!show) return;
  zzz.style.left = `${nemu.x + 40 * SIZE}px`;
  zzz.style.top = `${nemu.headY - 10 * SIZE}px`;
}

// ---- 登場：起動したとき、床の下から出てくる。見本（sample の enter・exit）でもう一度出すときも ----
/** 腰かけたまま出てくるときに、ふわっと見えてくるまで（ミリ秒） */
const SEATED_FADE_IN = 300;
function playOpening() {
  opening?.cancel();
  // 部屋に戻ってボフッと消えていたら、見えるように戻す
  gone?.cancel();
  gone = undefined;
  if (nemu.seated) {
    // 腰かけたまま隠れていた（部屋に戻した・いったん消えた）：立って下から跳び出さず、腰かけたままその場に出てくる
    viewport.classList.remove("opening");
    opening = canvas.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: reducedMotion.matches ? 0 : SEATED_FADE_IN,
      easing: "ease-out",
    });
    return;
  }
  const rise = Math.max(0, stage.floorY - nemu.topY) + 8;
  viewport.classList.add("opening");
  const duration = JUMP_CROUCH + JUMP_AIR + JUMP_LAND;
  // 踏み切るまでは床の下に隠し、頂点までに表示位置を体の座標に戻す。
  const animation = canvas.animate(
    [
      { translate: `0 ${rise}px` },
      { translate: `0 ${rise}px`, offset: JUMP_CROUCH / duration, easing: "ease-out" },
      { translate: "0 0", offset: (JUMP_CROUCH + JUMP_AIR / 2) / duration },
      { translate: "0 0" },
    ],
    { duration: reducedMotion.matches ? 0 : duration * 1000 },
  );
  animation.onfinish = () => {
    if (opening === animation) viewport.classList.remove("opening");
  };
  opening = animation;
  if (!reducedMotion.matches) {
    animation.pause();
    nemu.jump(() => animation.finish(), "opening");
  }
}

// ---- 見本（sample）：ふだんは決まった場面でしか出ない動きを、今すぐ見せる（設定の画面とタスクトレイの「動きを見る」から） ----
/**
 * つかまれる・回されるの見本で、人のマウスの代わりに動かしているもの。k は進み（0〜1）。
 * 人が NEMU. を押したり、ほかの指示が来たりしたら、すぐ end を呼んで終える
 */
let script: { t: number; time: number; step: (k: number) => void; end: () => void } | null = null;
/** 撫でられる見本で、人のカーソルの代わりに動かしているカーソル。動かしているあいだは、本物のカーソルの場所を体に渡さない */
let fakeCursor: { x: number; y: number } | null = null;
/** 曲に合わせて揺れる見本の曲の番号。本物の曲（1 から増える）と重ならないよう、マイナスにする */
let sampleSong = 0;
/** はじめから入っている踊りと、覚えた踊り */
let dances = allDances([], builtInDances);

function runScript(time: number, step: (k: number) => void, end: () => void) {
  stopScript();
  script = { t: 0, time, step, end };
}

/** ヘッドホンの通し（指示書 G。デバッグ）：一定のテンポ（110 BPM）の曲が流れているふりをして、着ける → 片耳 → 乗る → 止まる → 外す */
function runHeadphones() {
  const bpm = 110;
  const time = 34;
  const song = --sampleSong;
  let step = 0;
  runScript(
    time,
    (k) => {
      const t = k * time;
      if (t < 27) nemu.setMusic({ playing: true, song, bpm, phase: ((t * bpm) / 60) % 1, confidence: 0.6, energy: 1.2 });
      else nemu.setMusic({ playing: false, song, bpm: 0, phase: 0, confidence: 0, energy: 0 });
      const at = [2, 7, 29.5];
      if (step < at.length && t >= at[step]!) {
        if (step === 0) nemu.headphones("on");
        else if (step === 1) nemu.headphones("press");
        else nemu.headphones("off");
        step++;
      }
    },
    () => nemu.setMusic({ playing: false, song, bpm: 0, phase: 0, confidence: 0, energy: 0 }),
  );
}

function stopScript() {
  const s = script;
  script = null;
  s?.end();
}

function stepScript(dt: number) {
  const s = script;
  if (!s) return;
  s.t += dt;
  const k = Math.min(1, s.t / s.time);
  s.step(k);
  if (k >= 1 && script === s) stopScript();
}

const ease = (k: number) => 0.5 - 0.5 * Math.cos(Math.PI * clamp01(k));
const clamp01 = (k: number) => Math.min(1, Math.max(0, k));
/** 見本の退場で、消えてからまた出てくるまで（ミリ秒） */
const EXIT_AWAY = 700;

function playSample(motion: SampleMotion) {
  switch (motion) {
    case "hop":
      nemu.hop();
      break;
    case "grab": {
      // 胸のあたりをつかんで持ち上げ、左右に2回ゆらして、もとの高さに下ろしてはなす
      const x0 = nemu.x;
      const y0 = nemu.groundY - (nemu.groundY - nemu.headY) * 0.6;
      const side = x0 < stage.width / 2 ? 1 : -1;
      nemu.grab(x0, y0);
      runScript(
        2.4,
        (k) => {
          const up = k < 0.25 ? ease(k / 0.25) : k > 0.8 ? ease((1 - k) / 0.2) : 1;
          const swing = k > 0.25 && k < 0.8 ? Math.sin((Math.PI * 4 * (k - 0.25)) / 0.55) : 0;
          nemu.dragTo(x0 + side * 90 * swing, y0 - 150 * up);
        },
        () => {
          if (nemu.holding) nemu.letGo();
        },
      );
      break;
    }
    case "headBump": {
      // 見本でもドラッグと同じ経路で頭を上端まで運ぶ。
      const x = nemu.x;
      const y = (nemu.groundY + nemu.headY) / 2;
      const nearTop = Math.max(0, 40 * SIZE - nemu.crownY);
      const bottom = y + Math.min(nearTop, stage.floorY - nemu.groundY);
      const top = y - Math.max(0, nemu.crownY) - 30 * SIZE;
      nemu.grab(x, y);
      runScript(
        3.7,
        (k) => {
          const to = k < 0.1 ? y + (bottom - y) * ease(k / 0.1)
            : k < 0.74 ? bottom + (top - bottom) * ease((k - 0.1) / 0.16)
            : top + (y - top) * ease((k - 0.74) / 0.26);
          nemu.dragTo(x, to);
        },
        () => {
          if (nemu.holding) nemu.letGo();
        },
      );
      break;
    }
    case "spin": {
      // Ctrl＋ドラッグの代わり：後ろが見えるまで半周回して少し止め、そのまま同じ向きに回って正面へ戻る
      const turn = (Math.PI * 2) / SPIN_PER_PX;
      nemu.startSpin(0);
      runScript(
        2.6,
        (k) => nemu.spinTo(turn * 0.5 * (ease(k / 0.35) + ease((k - 0.6) / 0.4))),
        () => {
          if (nemu.spinning) nemu.endSpin();
          nemu.resetSpin();
        },
      );
      break;
    }
    case "grooveTwist":
      nemu.sampleGroove("twist", 150);
      break;
    case "grooveSwing":
      nemu.sampleGroove("swing", 108);
      break;
    case "grooveMarch":
      nemu.sampleGroove("march", 120);
      break;
    case "grooveClap":
      nemu.sampleGroove("clap", 120);
      break;
    case "grooveJump":
      nemu.sampleGroove("jump", 128);
      break;
    case "grooveLull":
      nemu.sampleGroove("lull", 76, 18);
      break;
    case "grooveSnap":
      nemu.sampleGroove("snap", 104);
      break;
    case "grooveAkimbo":
      nemu.sampleGroove("akimbo", 96);
      break;
    case "grooveHeart":
      nemu.sampleGroove("heart", 80, 18);
      break;
    case "grooveRock":
      nemu.sampleGroove("rock", 116);
      break;
    case "grooveMixes":
      nemu.sampleGroove("mixes", MIXES_BPM, MIXES_SECONDS);
      break;
    case "dance":
      nemu.sampleDance(dances[0]!);
      break;
    case "danceHype":
      nemu.sampleDancePart(dances[0]!, "hype");
      break;
    case "danceSome":
      nemu.sampleDancePart(dances[0]!, "some");
      break;
    case "groove":
    case "grooveSlow": {
      // 曲が流れているふり。groove は 118 BPM：そこそこ → 静か → そこそこ → サビ → 静か → 止まる（動きの大きさと顔が、盛り上がりに合わせて変わる）。
      // grooveSlow は 74 BPM のゆったりした曲。乗ったり休んだりは毎回ちがう（actor/groove.ts が決める）
      const slow = motion === "grooveSlow";
      const time = slow ? 40 : 62;
      const bpm = slow ? 74 : 118;
      const song = --sampleSong;
      // 届くのは、ここ十数秒の平均の何倍か（src-tauri/src/music/beat.rs の energy と同じ）
      const loudness = (t: number) => (slow ? (t < 20 ? 0.45 : 0.7) : t < 12 ? 0.5 : t < 24 ? 0.25 : t < 36 ? 0.5 : t < 52 ? 0.85 : 0.25);
      let average = loudness(0);
      let before = 0;
      nemu.endGrooveSample();
      runScript(
        time,
        (k) => {
          const t = k * time;
          const loud = loudness(t);
          average += (loud - average) * Math.min(1, (t - before) / 12);
          before = t;
          const energy = loud / average;
          nemu.setMusic({ playing: true, song, bpm, phase: ((t * bpm) / 60) % 1, confidence: 0.5, energy });
        },
        () => nemu.setMusic({ playing: false, song, bpm: 0, phase: 0, confidence: 0, energy: 0 }),
      );
      break;
    }
    case "pat": {
      // 人の手の代わりに、頭の上でカーソルを往復させる：ふつうに撫でる → わしゃわしゃ → ゆっくり撫でつづける → 手を上へ離す
      const time = 14;
      const strokes = (from: number, to: number, perSecond: number, t: number) =>
        Math.sin(Math.PI * 2 * perSecond * (Math.min(t, to) - from));
      runScript(
        time,
        (k) => {
          const t = k * time;
          const head = nemu.headSpot;
          const top = head.y - head.r * 0.45;
          let x = head.x;
          let y = top;
          if (t < 0.4) {
            // 右上から近づく
            const e = ease(t / 0.4);
            x += (1 - e) * head.r * 2.2;
            y -= (1 - e) * head.r * 1.6;
          } else if (t < 3) {
            x += head.r * 0.7 * strokes(0.4, 3, 1.6, t);
          } else if (t < 4.6) {
            x += head.r * 0.7 * strokes(3, 4.6, 6.5, t);
          } else if (t < 11) {
            x += head.r * 0.7 * strokes(4.6, 11, 1.1, t);
          } else {
            // 上へ離して、少し待つ（余韻を見せる）
            const e = ease((t - 11) / 0.5);
            x += e * head.r * 1.2;
            y -= e * head.r * 2.4;
          }
          fakeCursor = { x, y };
          nemu.setCursor(fakeCursor);
          patHand.hidden = false;
          patHand.style.transform = `translate(${x}px, ${y}px)`;
        },
        () => {
          fakeCursor = null;
          nemu.setCursor(null);
          patHand.hidden = true;
        },
      );
      break;
    }
    case "enter":
      playOpening();
      break;
    case "exit": {
      // 終了のときと同じセリフと消え方。アプリは終わらず、少しして登場でまた出てくる
      const line = chooseLine(activeCharacter?.farewellLines ?? GENERIC_FAREWELL_LINES, localStorage.getItem(FAREWELL_KEY));
      nemu.setEmotion("relaxed");
      exiting = true;
      bubble.show(line, (interrupted) => {
        nemu.setEmotion("neutral");
        if (interrupted || quitting) {
          exiting = false;
          return;
        }
        const fade = canvas.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: reducedMotion.matches ? 0 : 300,
          easing: "ease-in",
          fill: "forwards",
        });
        void fade.finished.then(() =>
          window.setTimeout(() => {
            fade.cancel();
            exiting = false;
            if (!quitting) playOpening();
          }, EXIT_AWAY),
        );
      }, sayFarewell(line));
      break;
    }
    default:
      motion satisfies never;
  }
}

// ---- 画面の地図（ウィンドウの枠と重なりの順・腰かけられるふち）。ウィンドウが動くたびにバックエンドが知らせる ----
// 知らせが来ない（古い版のバックエンド）あいだだけ、腰かけているときはこまめに、ほかはときどき聞き直す
const LEDGE_EVERY = { near: 0.25, far: 2 };
/** 知らせがこれだけ（秒）来なければ、聞き直しに戻る（知らせは、何も変わらなくても 2 秒ごとに来ることがある） */
const DESK_QUIET = 6;
let ledgeWait = 0;
let ledgeAsking = false;
let deskQuiet = Infinity;
/** ウィンドウのふち（画面の地図から）と、地面認識モードのときのウィンドウの中の地面 */
let edgeLedges: Ledge[] = [];
let groundLedges: Ledge[] = [];
/** 前に知らせが来たときの、ウィンドウの場所と大きさ（まだなら null） */
let deskShape: string | null = null;
function useLedges() {
  nemu.setLedges(groundMode ? [...edgeLedges, ...groundLedges] : edgeLedges);
}
void backend.onDesk((map) => {
  deskQuiet = 0;
  // 新しく開いたウィンドウ・ページに気づく（最初の知らせは、もともと開いていたもの）
  const opened = deskKey === "" ? null : newcomer(deskWindows(), map.windows);
  // ウィンドウを動かした・開いた・閉じた。題名だけが変わる（動画・時計など）のは、使っている印にしない
  const shape = map.windows.map((w) => [w.id, w.left, w.top, w.right, w.bottom].join()).sort().join(";");
  if (deskShape !== null && shape !== deskShape) nemu.userActive();
  deskShape = shape;
  setDesk(map.windows);
  workPlace.setWindows(map.windows);
  if (opened) {
    const see = () => nemu.noticeWindow(opened);
    if (!heed.stage.decides("window")) see();
    else if (nemu.canNotice) working.opened(seconds(), see);
  }
  edgeLedges = map.ledges;
  const key = JSON.stringify(map.windows);
  if (key !== deskKey) {
    deskKey = key;
    // ウィンドウが動いた・閉じたら、中の地面もいっしょに動かし、早めに読み直す。読み直すまでは落とさない
    // （古い地面のまま落とすと、下にある途中の地面を素通りして床まで落ちる）
    moveGrounds(map.windows);
    deskChanges++;
    nemu.groundReady = false;
    groundWait = Math.min(groundWait, GROUND_EVERY.changed);
  }
  useLedges();
});
void backend.onTaskbarOver((over) => nemu.setTaskbarOver(over));
/** 前に知らせが来たときの、ウィンドウの左上（id ごと） */
let windowSpots = new Map<number, { left: number; top: number }>();
/**
 * ウィンドウが動いた分だけ、その中の地面もすぐ動かす（中の地面を読み直すのは少しあとなので、それまでのあいだ、
 * 乗っている NEMU. が置いていかれないように）。なくなったウィンドウの地面は消す
 */
function moveGrounds(windows: readonly DeskWindow[]) {
  const now = new Map(windows.map((w) => [w.id, { left: w.left, top: w.top }]));
  if (groundLedges.length > 0) {
    groundLedges = groundLedges.flatMap((g) => {
      if (g.window === undefined) return [g];
      const to = now.get(g.window);
      const from = windowSpots.get(g.window);
      if (!to) return [];
      if (!from || (to.left === from.left && to.top === from.top)) return [g];
      const dx = to.left - from.left;
      const dy = to.top - from.top;
      return [
        {
          ...g,
          left: g.left + dx,
          right: g.right + dx,
          y: g.y + dy,
          bottom: g.bottom === undefined ? undefined : g.bottom + dy,
          open: g.open?.map(([a, b]) => [a + dx, b + dx] as const),
        },
      ];
    });
  }
  windowSpots = now;
}
function pollLedges(dt: number) {
  deskQuiet += dt;
  ledgeWait -= dt;
  if (deskQuiet < DESK_QUIET || ledgeWait > 0 || ledgeAsking) return;
  ledgeWait = nemu.sitting || nemu.holding ? LEDGE_EVERY.near : LEDGE_EVERY.far;
  ledgeAsking = true;
  void backend
    .ledges()
    .then((ledges) => {
      edgeLedges = ledges;
      useLedges();
    })
    .finally(() => (ledgeAsking = false));
}

// ---- 地面認識モード（#332）。設定画面が localStorage を書きかえると、storage のイベントで合わせる ----
// オンのあいだは NEMU. が宙に立たない（Actor.groundMode）。ウィンドウの中の地面（ツールバーなど）は UI Automation で読むので少し重く、
// ウィンドウが動いたあと（少し待って）と、ときどきだけ読む
const GROUND_MODE_KEY = "nemu.groundMode";
const GROUND_VIEW_KEY = "nemu.groundView";
const GROUND_EVERY = { changed: 0.3, idle: 4 };
/** 画面の地図が変わった回数（中の地面を読んでいるあいだに変わったら、読んだものは古い） */
let deskChanges = 0;
let deskKey = "";
let groundMode = false;
let groundWait = 0;
let groundAsking = false;
const groundView = new GroundView(document.body);
function useGroundMode() {
  groundMode = localStorage.getItem(GROUND_MODE_KEY) === "on";
  nemu.groundMode = groundMode;
  groundView.shown = groundMode && localStorage.getItem(GROUND_VIEW_KEY) === "on";
  if (!groundMode) {
    groundLedges = [];
    nemu.groundReady = false;
  }
  groundWait = 0;
  useLedges();
}
useGroundMode();
window.addEventListener("storage", (event) => {
  if (event.key === GROUND_MODE_KEY || event.key === GROUND_VIEW_KEY) useGroundMode();
});
function pollGrounds(dt: number) {
  if (!groundMode) return;
  groundWait -= dt;
  // 打っているあいだにウィンドウが動いたら、中は読まずに、ふちと、いっしょに動かした前の地面で足場を決める（宙に残さない）
  if (groundWait <= 0 && !groundAsking && !mayRead()) nemu.groundReady = true;
  if (groundWait <= 0 && !groundAsking && mayRead()) {
    groundWait = GROUND_EVERY.idle;
    groundAsking = true;
    const asked = deskChanges;
    void backend
      .findGrounds()
      .then((grounds) => {
        if (!groundMode) return;
        // 読んでいるあいだにウィンドウが動いていたら、読んだものは使わずに（枠と部品の位置が別の瞬間のものになる）、すぐ読み直す
        if (asked !== deskChanges) {
          groundWait = 0;
          return;
        }
        groundLedges = grounds;
        useLedges();
        nemu.groundReady = true;
      })
      .finally(() => (groundAsking = false));
  }
  groundView.draw(groundMode ? [...edgeLedges, ...groundLedges] : [], stage.floorY, stage.width, nemu.footId);
}

// ---- 毎フレーム ----
/** 登場の途中か（まだ始まっていないときも） */
function entering(): boolean {
  return opening === undefined || opening.playState === "running" || opening.playState === "paused";
}
/** 家にいて、体を動かすものが何もないか。このあいだは体を進めない */
function resting(now: number): boolean {
  return inRoom && !quitting && !script && !bubble.shown && !entering() && now >= busyUntil && nemu.calm;
}
/**
 * いまは 1 秒に何回まで体を進めるか。早すぎるフレームは飛ばし、飛ばした時間は、次に描くフレームの dt に入る。
 * カーソルが近くにあるあいだは、Actor.calm が false になるので減らさない（クリックの受け取りを遅らせない）
 */
function frameRate(): number {
  if (inRoom && !quitting) return calmFps; // 見えていないので、少なくてよい
  const moving = !nemu.calm || bubble.shown || quitting || script !== null || fx.active || entering();
  if (moving) keepBusy();
  const usual = performance.now() < busyUntil ? busyFps : calmFps;
  if (performance.now() >= voiceMakingUntil || quitting) return usual;
  return Math.min(usual, nemu.lipSync.active ? VOICE_SPEAK_FPS : VOICE_WAIT_FPS);
}

let last = performance.now();
function frame(now: number) {
  requestAnimationFrame(frame);
  if (resting(now)) {
    last = now;
    return;
  }
  // 台本・話しているあいだは、見せる動きなので減らさない（AI に任せて自分は打つことが多いので、作業中は減らす）
  const showing = script !== null || bubble.shown || quitting || entering();
  if (now - last < 1000 / (showing ? frameRate() : work.fps(frameRate(), calmFps)) - FRAME_SLACK) return;
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  stepScript(dt);
  pollLedges(dt);
  pollGrounds(dt);
  // 描画が遅れた場合も、体と登場位置を同じ時間だけ進める。
  if (opening?.playState === "paused") {
    opening.currentTime = Number(opening.currentTime) + dt * 1000;
  }
  const cuePose = cue.pose(now);
  if (!quitting && !entering()) keepClear(dt);
  if (!quitting) stroll.tick(dt);
  will.tick(dt);
  danceChoice.tick(dt);
  tickHeed(dt);
  // 帰る・つかまれたら、口ずさむのもやめる
  if (hum.active && (quitting || inRoom || nemu.holding)) hum.stop();
  hum.tick(dt);
  tellBody(dt);
  stepGoingHome(dt);
  nemu.update(dt, cuePose);
  if (nemu.typedThisFrame) {
    for (const side of ["left", "right"] as const) {
      const tip = nemu.typingTip(side);
      if (tip) ripple(tip.x, tip.y, true);
    }
  }
  stage.follow(nemu.x, nemu.topY, nemu.bottomY);
  stage.cut(nemu.footing);
  shadow.update(nemu.x, nemu.groundY, nemu.liftHeight, nemu.seatWindow, nemu.seatDepth, dt);
  // 裏操作モードのパネルを先に置く（作業の札がパネルをよけるため）
  panel.place(nemu.x, nemu.headY, nemu.handY, nemu.panelAmount);
  // 作業の札（#434）が頭の上にあれば、吹き出し・印・「！」・カンペはその上に積む
  const headY = nemu.headY - placeTaskChip();
  if (headBumpBubble) bubble.place(nemu.x, nemu.crownY - 12, nemu.headSpot.r + 26 * SIZE);
  else bubble.place(nemu.x, headY - 12);
  const routineShown = notice.shown && !bubble.shown;
  const cueShown = !cue.mark.hidden;
  const bothShown = routineShown && cueShown;
  notice.place(nemu.x - (bothShown ? 30 : 0), headY - 12, bubble.shown);
  // 画面端で「考え中…」の印がカンペのボタンと重ならないよう、ボタンを優先する。
  stateMark.place(nemu.x + (routineShown ? 52 : 0), headY - 12, bubble.shown || cueShown, clickThrough.hit);
  placeTyped();
  pocketView.update(nemu);
  placeZzz();
  drawEffects(dt);
  placeMotionLabel();
  placeVoiceLabel(nemu.x, motionLabel.hidden ? nemu.feetY + 4 : motionLabel.offsetTop + motionLabel.offsetHeight + 2);
  placeHeardWords(heardWords, nemu.x, voiceLabelBottom() ?? (motionLabel.hidden ? nemu.feetY + 4 : motionLabel.offsetTop + motionLabel.offsetHeight + 2));
  // 聞こえたことばの下に出す
  placeHeardWords(faceAsk, nemu.x, heardWords.hidden ? nemu.feetY + 4 : heardWords.offsetTop + heardWords.offsetHeight + 4);
  showHandCursor();
  tellPat();
  const cueHeadY = bubble.shown ? Math.min(headY, bubbleElement.getBoundingClientRect().top + 6) : headY;
  cue.place(nemu.x + (bothShown ? 30 : 0), cueHeadY, nemu.cueBounds, cuePose);
  if (inRoom && !quitting) {
    // 家にいるあいだは描かない。前に描いた絵は 1 回だけ消しておく
    if (!cleared) stage.clear();
    cleared = true;
    return;
  }
  cleared = false;
  stage.render();
  // 登場中はキャンバスの表示位置と当たり判定の座標がずれるので、クリックを下に通す。
  clickThrough.update(!quitting && opening?.playState === "finished", cue.mark, cue.card, noticeButton, taskChip.el, faceAsk);
  if (desktopStatusOn) renderStatus(now);
}

await useCharacter(localStorage.getItem(CHARACTER_KEY) ?? DEFAULT_CHARACTER);
// 前にいたところ（舞台の幅に対する割合）から出てくる（改善の切り替え）
const PLACE_KEY = "nemu.start-place";
const startPlace = improved("start-place") ? readStartPlace(localStorage.getItem(PLACE_KEY)) : null;
if (startPlace !== null) nemu.startAt(startPlace * stage.width);
window.setInterval(() => {
  if (improved("start-place") && !inRoom && !quitting && nemu.onFloor && !nemu.holding) localStorage.setItem(PLACE_KEY, (nemu.x / stage.width).toFixed(3));
}, 5000);
useShadow(localStorage.getItem(SHADOW_KEY) !== "off");
await clickThrough.start();
await backend.onCursor((x, y, inside, button) => {
  // 家にいるあいだは、カーソルを体に渡さない（隠れた体が、カーソルを見たりよけたりしないように）
  if (!fakeCursor) nemu.setCursor(inside && !inRoom ? { x, y } : null);
  if (!quitting && backend.name === "tauri") cue.desktopPointer(x, y, inside, button);
  if (!fakeCursor) working.use(seconds());
  // 別の画面でマウスを使っているときも、PC を使っている（待機の場面。actor/scene.ts）
  if (!fakeCursor) nemu.userActive();
  if (!inRoom) workPlace.pointer(x, y, inside, button, clickThrough.hit || nemu.holding, performance.now());
  watchOutsideDrag(x, y, button);
  // つかんだままウィンドウの外へ出たら、WebView に pointermove が届かなくても位置を覚えておく（別のモニターへ運ぶため）
  if (pointerDrag && button) lastDragPoint = { x, y };
});
// 使う人が曲を聞いていたら、それに合わせて揺れる（#204）
await backend.onMusic((music) => {
  ears.music(music); // 先に気づく（選ぶまで、体が乗り始めないように）
  nemu.setMusic(music);
});
// 覚えた踊り（設定の「ネムの踊り」）。はじめから入っている踊りと合わせて渡す
nemu.setDances(dances);
await backend.onDances((saved) => {
  dances = allDances(saved, builtInDances);
  nemu.setDances(dances);
});
await practiceDances();
void watchDances();
void resolveDances();
playOpening();
requestAnimationFrame(frame);
await backend.send({ type: "ready" });
// npm run dev のときだけ、コマ撮りの道具（ブラウザで動きを撮って比べる）から NEMU. を動かせるように、描いた回数・三角形の数（stage.renderer.info）を読めるようにする
if (import.meta.env.DEV) Object.assign(window, { __actor: nemu, __stage: stage, __work: work, __workPlace: workPlace });
