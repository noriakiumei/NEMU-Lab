import { SETTINGS } from "./behavior-record";
import type { IdleAct, IdleMotion } from "./character";
import { smooth } from "./actor/curves";
import { type GestureTake, takeOf } from "./characters/gesture/script";
import { SCRIPTS } from "./characters/gesture/scripts";
import type { Scene } from "./actor/scene";

export const DYNAMIC_IDLE_KEY = "nemu.dynamicIdle";

export function readDynamicIdle(): boolean {
  return localStorage.getItem(DYNAMIC_IDLE_KEY) !== "off";
}

/** デバッグ用：待機の動きが出る頻度（倍率）。設定画面の「待機の動きの頻度」で変え、NEMU. のウィンドウが storage のイベントで合わせる */
export const IDLE_FREQUENCY_KEY = "nemu.idleFrequency";
/** 頻度の倍率の範囲。1 がふだん（動きと動きのあいだ 1.5〜4.5 秒）で、いちばん少ない。10 で 0.15〜0.45 秒（とても多い） */
export const IDLE_FREQUENCY = { min: 1, max: 10, normal: 1 } as const;

export function readIdleFrequency(): number {
  const saved = Number(localStorage.getItem(IDLE_FREQUENCY_KEY));
  if (!Number.isFinite(saved) || saved <= 0) return IDLE_FREQUENCY.normal;
  return Math.min(IDLE_FREQUENCY.max, Math.max(IDLE_FREQUENCY.min, saved));
}

// 待機の動き（何も指示がないあいだ）の時間割。何をするか・いつするかだけを決め、見せ方はキャラの体に任せる。
// 待つ時間が長くなるほど、大きな動きにしていく：小さなゆれ・きょろきょろ → あくび・のび → スマホ → 居眠り。
// ほかの動きが来たら、すぐやめる（重ねない。#146）。

/** 動きの長さ（秒）。doze（居眠り）は起こされるまで続く */
const TIMES: Record<IdleAct, number> = {
  look: 4.2,
  shift: 3.4,
  yawn: 5,
  stretch: 3.8,
  neck: 3.2,
  // 最後の CLASP_OUT 秒で、後ろで組んだ手をほどく
  toeTap: 4.6,
  scratch: 2.6,
  phone: 11,
  doze: Infinity,
  startle: 0.9,
  swing: 6.5,
  reachFront: 4.2,
  sigh: 4.2,
  deepBreath: 5.4,
  heelTap: 3.4,
  cough: 3.4,
  fingerPlay: 5.2,
  // 体重を預ける姿勢（指示書 J）
  wallLean: 10,
  handsBack: 8.5,
  // 用事の前後に出るしぐさ（依頼文 A6・A7、B1・B6〜B10・B12）
  kneeHug: 9,
  compare: 5.5,
  footTest: 4.2,
  palmWait: 2.6,
  findLine: 6,
  nodOff: 10,
  // 撮った動きの長さ。後ろへ手をつく・戻る時刻は characters/sit-pose.ts の LEAN_BACK
  sitSwingBack: 12.3,
  // 撮った動き（大本.MOV）の長さ。入り・中身・抜けの時刻は characters/idle-pose.ts の CLASP・PEEK・LOOK_HIGH・CROSS_LOOK。
  // 手を後ろで組む 3 つは、最後の CLASP_OUT 秒が、手をほどいて下ろす時間
  claspBehind: 8.2,
  gazeUp: 10,
  peekDown: 5.65,
  lookUpHigh: 10.75,
  crossLookUp: 10,
};
/**
 * 段階が上がる待ち時間（秒）。1：あくび・のびなど、2：スマホ、3：居眠り
 */
const STAGES = [20, 90, 180];
/** 使う人がそばで PC を使っている・かまっているあいだ、待ち時間をこれより進めない（秒。居眠りの手前） */
const AWAKE_MAX = STAGES[2] - 1;
/** ほかの動きが来たとき、待機の動きを消すまでの時間（秒） */
const FADE_OUT = 0.25;
/**
 * 手を腰のうしろで組む動き。続けて選ばれたら、手を組んだまま次の動きへつなぐ（いったん下ろしてまた組むと、機械のように見える）。
 * どれも、最後の CLASP_OUT 秒は手をほどいて下ろすだけ（体と頭は、その前に元へ戻っている）。つなぐときは、そこで次の動きに替える
 */
const CLASPED: readonly IdleAct[] = ["claspBehind", "peekDown", "lookUpHigh"];
/** 手をほどいて下ろすのにかける時間（秒）。腕の動きは characters/idle-pose.ts の BEHIND */
export const CLASP_OUT = 1.25;
/** 手を組んだまま次の動きへつなぐ割合と、つなぐ回数の上限（数は行動記録ファイルの settings.idle。いまは 6 割・続けて 3 つまで） */
const CLASP_LINK = SETTINGS.idle.claspLink;
const CLASP_LINKS = SETTINGS.idle.claspLinks;
/**
 * その場で眺める動き（大本.MOV から作った動き）。手を体の後ろや前で組む、上体を倒す・ひねるなど、姿勢が大きく変わる。
 * そのあいだは立つ向きを新しく変えない（characters/humanoid.ts の updateRest。動きの途中で体ごと回って足を踏みかえると、ひねりと重なって体ぜんたいがぶれて見える）。
 * ほかの動きが来たら、ほかの待機の動きより長くかけて戻す（上体を倒した形や、手を腰のうしろへ回した形から戻すため）
 */
export const GAZING: readonly IdleAct[] = [...CLASPED, "gazeUp", "crossLookUp"];
/** ほかの動きが来たとき、眺める動きを消すまでの時間（秒。数は行動記録ファイルの settings.idle）。後ろで組んだ手は、腰のうしろから体の横まで回して下ろす */
const GAZING_FADE_OUT = SETTINGS.idle.gazeOut;
/** 考え中・作業中のあいだ、待ち時間をこれより進めない（秒）。終わってから、あくびなどが出るまで 10 秒ほどあく */
const QUIET_MAX = 10;
/** 動きと動きのあいだに、ただ立っている時間（秒。この範囲でばらつかせる） */
const GAP_MIN = 1.5;
const GAP_MAX = 4.5;

/**
 * 使う人がかまっているあいだに選ぶ動きと、選ばれやすさ。使う人のほうを向いたままできるものだけ
 * （あくび・溜息・スマホ・居眠り・よそを見上げる動きは、つまらなそうに見えるので出さない）
 */
const TOGETHER: [IdleAct, number][] = [
  ["shift", 2], ["peekDown", 2], ["claspBehind", 1.5], ["toeTap", 1.2], ["fingerPlay", 0.8],
  // 腰かけているとき
  ["swing", 3], ["sitSwingBack", 1.5], ["handsBack", 1],
];

/** 段階ごとに選ぶ動きと、選ばれやすさ */
function choices(stage: number, scene: Scene): [IdleAct, number][] {
  if (scene === "together") return TOGETHER;
  // swing（足ぶらぶら）は、腰かけているときだけ選ばれる（立っているときは、体が見せられる動きから外す）
  const list: [IdleAct, number][] = [
    ["look", 3],
    ["shift", 2],
    ["swing", 3],
    // 後ろに手をついてぶらぶらも、腰かけているときだけ
    ["sitSwingBack", 1.5],
  ];
  if (stage >= 1) {
    // 体重を預ける姿勢（指示書 J）。場所が合うとき（画面の端・座っているとき）だけ、体が見せられる動きに残る
    list.push(["wallLean", 2.5], ["handsBack", 1.2]);
    list.push(["kneeHug", 1], ["compare", 0.6], ["footTest", 0.6]);
    list.push(["yawn", 1], ["stretch", 1.5], ["neck", 1], ["toeTap", 1.2], ["scratch", 1]);
    // 立ったしぐさ（指示書 I）。座っているときは、上半身だけでできるもの（溜息・深呼吸）だけが残る
    list.push(
      ["reachFront", 0.6],
      ["sigh", 0.7], ["deepBreath", 0.6], ["heelTap", 0.6], ["cough", 0.3],
      ["fingerPlay", 0.5],
      // 撮った動画から作った、その場で眺める動き（大本.MOV）
      ["claspBehind", 0.9], ["gazeUp", 0.8], ["peekDown", 0.6], ["lookUpHigh", 0.8], ["crossLookUp", 0.6],
    );
  }
  if (stage >= 2) list.push(["phone", 4]);
  return list;
}

/** 台本のない動きの速さを、1 回ごとに変える幅と、1 回の途中で変える幅（1 に対する割合） */
const PACE = 0.13;
const PACE_DRIFT = 0.1;
/** 速さを変えない動き：はっと気づく・倒れかけて起きる（速さが決め手の動き）、終わりのない居眠り */
const STEADY: readonly IdleAct[] = ["startle", "nodOff", "doze"];

/**
 * 待機の動きが進む速さ。毎回・途中で少しずつ変えて、同じ動きが同じ時間割でくり返されないようにする。
 * 時間の進み方だけを変えるので、通る形（手が体やコートに入らないように測った形）は変わらない
 */
function paceOf(c: IdleMotion): number {
  if (c.pace === undefined) return 1;
  return c.pace * (1 + PACE_DRIFT * Math.sin((2 * Math.PI * c.t) / c.time + (c.drift ?? 0)));
}

export class IdleClock {
  constructor(private readonly random = Math.random) {}

  /** 何も指示がないまま待っている時間（秒） */
  idleFor = 0;
  /** 待機の動きが出る頻度（倍率。デバッグ用）。動きと動きのあいだの、ただ立っている時間をこれで割る */
  frequency: number = IDLE_FREQUENCY.normal;
  /** 台本のある動きを、台本で動かす（gesture/scripts.ts。false は、前の動きと見比べるとき用） */
  scripted = true;
  private lastTake: Partial<Record<IdleAct, GestureTake>> = {};
  /** いまの場面（actor/scene.ts）。使う人が PC を使っている・かまっているあいだは、眠くならない */
  scene: Scene = "alone";
  private current: IdleMotion | null = null;

  /** いま見せている（消えていく途中は含まない）待機の動き */
  get playing(): IdleAct | null {
    return this.current && !this.fading ? this.current.act : null;
  }
  /** ほかの動きが来て、消している途中 */
  private fading = false;
  /** 消え残り（1 → 0）。重み w は、これを始まりと終わりでゆっくりにしたもの（消え始め・消え終わりで手が急に動かないように） */
  private left = 1;
  private gap = GAP_MIN;
  private last: IdleAct | null = null;
  /** 眠る前にスマホを読んでいた */
  private wasReading = false;
  /** 手を後ろで組んだまま、次の動きへつないだ回数。linkTried は、いまの動きでつなぐかどうかをもう決めたか */
  private links = 0;
  private linkTried = false;


  /** いまの待機の動き */
  get motion(): IdleMotion | null {
    return this.current;
  }

  /**
   * 指示が来た・触られた。待ち時間を 0 に戻し、待機の動きをやめる。
   * poke（カーソルが近づいた・クリックされた）で、スマホ中・居眠り中なら、はっと気づく
   */
  wake(poke = false) {
    this.idleFor = 0;
    const c = this.current;
    if (!c || this.fading || c.act === "startle") return;
    if (poke && (c.act === "phone" || c.act === "doze" || c.act === "nodOff")) {
      this.current = { ...this.start("startle"), prev: { ...c } };
    } else {
      this.fading = true;
    }
  }

  /** いまの待機の動きが act なら、やめる（待ち時間は戻さない）。近くのカーソルを見始めたら、きょろきょろをやめるのに使う */
  drop(act: IdleAct) {
    if (this.current?.act === act) this.fading = true;
  }

  /** act を今すぐ始める（待ち時間は変えない）。中間アニメーションのルールが、ふらふら歩いて眺める動きを選んだときに使う */
  begin(act: IdleAct) {
    this.current = this.start(act);
    this.fading = false;
  }

  /** いまの待機の動きを、いますぐ終える（消えるのを待たない。ポーズのつなぎは、呼ぶ側がする） */
  cut() {
    if (this.current) this.end();
  }

  /**
   * 確かめるため（タスクトレイの「待機を見る」）：act を今すぐ始める。act を省くと、待ち時間を次の段階まで飛ばす
   */
  play(act?: IdleAct, side?: 1 | -1) {
    if (act) {
      this.current = this.start(act);
      if (side) this.current.side = side;
      this.fading = false;
      // 確かめるために見せる動きは、選んだものだけを見せる（次の動きへつながない）
      this.linkTried = true;
      // あとで選ぶ動きが、見せた動きと同じ段階になるように
      const stage = act === "doze" || act === "nodOff" ? 3 : act === "phone" ? 2 : ["look", "shift", "swing", "sitSwingBack"].includes(act) ? 0 : 1;
      this.idleFor = Math.max(this.idleFor, stage > 0 ? STAGES[stage - 1] : 0);
      return;
    }
    const next = STAGES.find((s) => s > this.idleFor + 0.5);
    this.idleFor = next ?? this.idleFor;
    if (this.current && this.current.act !== "doze") this.fading = true;
    this.gap = 0;
  }

  /**
   * 1 コマ進める。busy はほかの動きをしているか。acts はいまの体が見せられる動き。
   * quiet は、考え中・作業中で待機の動きをしないとき（いまの動きは消し、新しく始めない。待ち時間はそのまま数える）。
   * own は、busy のわけが、指示のない歩き（自分から少し歩く）だけのとき：待機の動きはやめるが、待ち時間は数えつづける
   */
  update(dt: number, busy: boolean, acts: readonly IdleAct[], quiet = false, own = false): IdleMotion | null {
    if (busy && !own) {
      this.idleFor = 0;
      this.wasReading = false;
      if (this.current) this.fading = true;
    } else {
      this.idleFor += dt;
      if (busy && this.current && this.current.act !== "startle") this.fading = true;
    }
    if (this.scene !== "alone") this.idleFor = Math.min(this.idleFor, AWAKE_MAX);
    if (quiet) {
      if (this.current && this.current.act !== "startle") this.fading = true;
      // 考え中・作業中が長く続いても、終わってすぐ居眠りしないよう、待ち時間はここで止める（立って待つ体重の乗せかえは続く）。
      // 終わってすぐ次の動きを始めないよう、あいだもあける
      this.idleFor = Math.min(this.idleFor, QUIET_MAX);
      this.gap = Math.max(this.gap, GAP_MIN);
    }
    const c = this.current;
    if (!this.fading) this.left = 1;
    if (c && this.fading) {
      this.left -= dt / (GAZING.includes(c.act) || c.act === "toeTap" ? GAZING_FADE_OUT : FADE_OUT);
      c.w = smooth(this.left);
      if (this.left <= 0) this.end();
      return this.current;
    }
    if (busy) return null;
    if (c) {
      c.t += dt * paceOf(c);
      // 手を後ろで組んだ動きが、手を下ろし始めるところまで来た：次も手を組む動きなら、下ろさずにそのまま始める
      if (!this.linkTried && CLASPED.includes(c.act) && c.t >= c.time - CLASP_OUT) {
        this.linkTried = true;
        const next = this.links < CLASP_LINKS && this.random() < CLASP_LINK ? this.pickFrom(acts, c.act, CLASPED) : null;
        if (next) {
          const links = this.links + 1;
          this.last = c.act;
          this.current = { ...this.start(next), clasped: true };
          this.links = links;
          return this.current;
        }
      }
      if (c.t >= c.time) this.end();
      return this.current;
    }
    this.gap -= dt;
    if (this.gap > 0 || quiet) return null;
    const act = this.pick(acts);
    if (act) this.current = this.start(act);
    else this.gap = GAP_MIN;
    return this.current;
  }

  /** 居眠りする段階まで待っている */
  get sleepy(): boolean {
    return this.stage >= 3 && !this.fading;
  }

  private get stage(): number {
    return STAGES.filter((s) => this.idleFor >= s).length;
  }

  private start(act: IdleAct): IdleMotion {
    this.links = 0;
    this.linkTried = false;
    // 前の動きが消えかけたまま始めても、消え具合を引き継がない（すぐ終わってしまうため）
    this.left = 1;
    const side = this.random() < 0.5 ? 1 : -1;
    const script = this.scripted ? SCRIPTS[act] : undefined;
    if (script) {
      const take = (this.lastTake[act] = takeOf(script, this.random, this.lastTake[act]));
      return { act, t: 0, time: take.total, w: 1, side, take };
    }
    const motion: IdleMotion = { act, t: 0, time: TIMES[act], w: 1, side };
    if (!this.scripted || STEADY.includes(act)) return motion;
    // 真ん中が出やすく、端はたまに（乱数 2 つの平均）
    const spread = this.random() + this.random() - 1;
    return { ...motion, pace: 1 + PACE * spread, drift: 2 * Math.PI * this.random() };
  }

  private end() {
    this.last = this.current?.act ?? this.last;
    if (this.last === "phone") this.wasReading = true;
    this.current = null;
    this.fading = false;
    this.gap = (GAP_MIN + this.random() * (GAP_MAX - GAP_MIN)) / this.frequency;
  }

  /**
   * 次の動きを選ぶ。居眠りの段階なら居眠り。座っているときは、先に一度だけ、居眠りで倒れかけてはっと起きる（nodOff）を見せ、
   * そのあと静かに眠る（doze）。同じ動きを続けない
   */
  private pick(acts: readonly IdleAct[]): IdleAct | null {
    const stage = this.stage;
    if (stage >= 3) {
      // 居眠りする前にスマホを読んでいたら、起きたあと、読んでいた行を探して続きを読む（提案2）
      if (this.last === "nodOff" && this.wasReading && acts.includes("findLine")) {
        this.wasReading = false;
        return "findLine";
      }
      if (acts.includes("nodOff") && this.last !== "nodOff" && this.last !== "findLine") return "nodOff";
      if (acts.includes("doze")) return "doze";
    }
    return this.pickFrom(acts, this.last);
  }

  /** いまの段階で選べる動きから、選ばれやすさに合わせて 1 つ選ぶ。not は選ばない動き、only があれば、その中からだけ選ぶ */
  private pickFrom(acts: readonly IdleAct[], not: IdleAct | null, only?: readonly IdleAct[]): IdleAct | null {
    const list = choices(this.stage, this.scene).filter(([a, w]) => acts.includes(a) && a !== not && w > 0 && (!only || only.includes(a)));
    const total = list.reduce((sum, [, w]) => sum + w, 0);
    let r = this.random() * total;
    for (const [a, w] of list) {
      r -= w;
      if (r <= 0) return a;
    }
    return list.at(-1)?.[0] ?? null;
  }
}
