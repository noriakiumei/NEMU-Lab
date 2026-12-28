import { type BehaviorRecord, linkBetween, linkNumber, SETTINGS, type Link, type Situation } from "../behavior-record";
import { deskWindows, type DeskWindow } from "../desk";
import { clamp, PX_PER_METER } from "../stage";
import { smooth } from "./curves";

// 中間アニメーション（動きと動きのあいだのつなぎ）のルール。決めた理由は docs/decisions/027-foot-planted-gait.md。
// 指示のないあいだに、NEMU. が何を気にして、次に何をするかを決める（見せ方は体と、歩く動きに任せる）。
// 状況は 3 つ：
// - 指示あり（command）：いちばん短いつなぎ方を選び、前の動きの終わりと次の動きの始まりを重ねる（actor/base.ts の startWalk）
// - 指示なしで目的あり（purpose）：GUI の中の新しく開いたウィンドウに気づいたとき。目 → 頭 → 体の順に向け、近くまで見に行くこともある
// - 目的なし（free）：動きが終わっても、体の向きをすぐには変えない。しばらくしてから、ゆっくり足踏みして向きを変える・
//   ふらふら歩いて眺める・少し歩く・開いているウィンドウを見に行く、のどれかを重みで選ぶ
// どの状況でも、モニター側に人間がいることを知っている：話すとき・返事を待つときは人間のほうを見て、体も向ける。ときどき、ちらっと見る。
// つなぎ方と重みは、行動記録ファイル（behavior-record/play.json）から選ぶ。

/** 人間を見はじめる速さと、やめる速さ（1 秒あたりの割合） */
const HUMAN_IN = SETTINGS.links.humanIn;
const HUMAN_OUT = SETTINGS.links.humanOut;
/** 話しはじめてから、体も人間のほうへ向けるまで（秒）。返事を待っているときは、もう少しあとから */
const TALK_BODY = SETTINGS.links.talkBody;
/** 話し終わってからも、人間を見ている時間（秒） */
const TALK_AFTER = SETTINGS.links.talkAfter;
const WAIT_BODY = SETTINGS.links.waitBody;
/** 気づいてから、目が向ききるまで（秒） */
const EYES_IN = SETTINGS.links.eyesIn;
/** 頭を向けはじめてから、向ききるまで（秒。そのあとは、ばねが追いかける。characters/gaze.ts） */
const HEAD_IN = SETTINGS.links.headIn;
/** 新しいウィンドウに気づいてから、次に気づけるようになるまで（秒） */
const NOTICE_GAP = SETTINGS.links.noticeGap;
/** 見に行くウィンドウの大きさの下限（CSS ピクセル） */
const WINDOW_MIN = { width: 240, height: 160 };
/** 目的なしの行を選ぶまえに、体の向きをそのままにしておく時間（秒。行動記録ファイルの after がなければ、これ） */
const AFTER: readonly [number, number] = [6, 12];
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** ルールが動かす体（Actor） */
export interface LinkBody {
  readonly x: number;
  /** 体の向き（ラジアン。0 が正面＝モニター側、プラスで画面の右）。向きを持たない体は undefined */
  readonly facing: number | undefined;
  /** 行動記録ファイル */
  readonly record: BehaviorRecord;
  /** いまの高さのまま歩いて行ける範囲（CSS ピクセル） */
  room(): { left: number; right: number };
  /** 指示のない歩き：lead 秒だけ行き先を見てから、x へ歩く。歩けなければ false。着いたら onArrive(false)、指示が来て止まったら onArrive(true) */
  stroll(x: number, lead: number, onArrive: (interrupted: boolean) => void): boolean;
}

/** いまの体のようす（Actor が毎コマ知らせる） */
export interface LinkState {
  /** 何もしていない：目的なしのルールで、次にすることを選んでよい */
  free: boolean;
  /** 待機の動き（あくびなど）の途中：次にすることは、終わってから選ぶ */
  acting: boolean;
  /** 見るものへ目・頭・体を向けてよい（指示された動き・つかまれている、などのあいだは向けない） */
  canLook: boolean;
  /** 自分から歩いてよい（腰かけている・考え中、などのあいだは歩かない） */
  canMove: boolean;
  /** 待機中に足を踏み替えて、立つ向きを変えてよい */
  canTurn: boolean;
  /** 話している（吹き出しを出している） */
  talking: boolean;
  /** 使う人の返事を待っている（状態が waiting） */
  waiting: boolean;
}

/** 見るもの（Motion.look に入れる。feetX・groundY は Actor が足す） */
export interface LinkLook {
  x: number;
  y: number;
  screen?: boolean;
  human?: boolean;
  weight: number;
  eyes: number;
  body?: number;
  turn?: number;
}

interface Interest {
  x: number;
  y: number;
  /** 気づいてからの時間と、いまの段（見る → 歩いて近づく → 近くで眺める）になってからの時間 */
  age: number;
  t: number;
  phase: "look" | "walk" | "watch";
  link: Link;
  /** その場から見るだけで、近づかない */
  stay: boolean;
}

/** ウィンドウの、見るところ（上のほうの真ん中） */
function spot(w: DeskWindow): { x: number; y: number } {
  return { x: (w.left + w.right) / 2, y: w.top + Math.min((w.bottom - w.top) * 0.35, 220) };
}

/** 見に行ってよいウィンドウ（タスクバー・いつも手前に出るもの・小さすぎるものは除く） */
export function worthSeeing(w: DeskWindow): boolean {
  return !w.taskbar && !w.topmost && w.right - w.left >= WINDOW_MIN.width && w.bottom - w.top >= WINDOW_MIN.height;
}

/**
 * 画面の地図が変わったとき、新しく開いたウィンドウ（before になかったもの）。いくつもあれば、いちばん前のもの。
 * ブラウザのウィンドウは、タイトルが変わったとき（新しいページを開いた）も、新しく開いたものとする
 */
export function newcomer(before: readonly DeskWindow[], now: readonly DeskWindow[]): DeskWindow | null {
  const old = new Map(before.map((w) => [w.id, w]));
  return (
    now.find((w) => {
      if (!worthSeeing(w)) return false;
      const was = old.get(w.id);
      return !was || (was.title !== w.title && BROWSER.test(w.title));
    }) ?? null
  );
}
const BROWSER = /(Google Chrome|Microsoft.? Edge|Firefox|Brave|Opera|Vivaldi|Safari|Arc)\s*$/;

export class Links {
  private interest: Interest | null = null;
  /** 人間を見ている度合い（0〜1）と、ちらっと見る残りの時間（秒） */
  private human = 0;
  private glance = 0;
  /** 目的なしのルールで、次にすることを選ぶまでの時間（秒）。busy は、前のコマで何かしていたか */
  private next = AFTER[0];
  private busy = true;
  /** 最後に新しいウィンドウに気づいてからの時間（秒） */
  private sinceNotice = NOTICE_GAP;
  /** 話し終わってからの時間（秒） */
  private sinceTalk = Infinity;
  private turnId = 0;
  /** 立つ向きを変える頼み（Motion.restTurn に入れる） */
  turn: { id: number; by: number; rate: number } | null = null;
  /** 最後に選んだ、目的なしのつなぎ方（確かめるため） */
  last: string | null = null;

  constructor(
    private readonly body: LinkBody,
    private readonly random: () => number = Math.random,
  ) {}

  /** いまの状況 */
  situation(commandActive: boolean): Situation {
    return commandActive ? "command" : this.interest ? "purpose" : "free";
  }

  /** いま気にしているもの（なければ null） */
  get attending(): { x: number; y: number; phase: string } | null {
    return this.interest && { x: this.interest.x, y: this.interest.y, phase: this.interest.phase };
  }

  /** 新しいものに気づけるか（前のものを見ていない・気づいたばかりでない） */
  get ready(): boolean {
    return this.body.facing !== undefined && !this.interest && this.sinceNotice >= NOTICE_GAP;
  }

  /**
   * GUI の中の (x, y)（CSS ピクセル）に、新しく開いたものがある。気づいて、そちらを見る（指示なしで目的あり）。
   * link を省くと、行動記録ファイルから、向きの差と距離に合うつなぎ方を選ぶ。気づけなかったら false
   */
  notice(at: { x: number; y: number }, link?: Link | null, stay = false): boolean {
    const facing = this.body.facing;
    if (facing === undefined || !this.ready) return false;
    const dx = (at.x - this.body.x) / PX_PER_METER;
    // 画面の中の場所は、体の後ろ側（GUI の側）にある
    const turn = Math.abs(wrap(Math.atan2(dx, -GAZE_DEPTH) - facing));
    const chosen = link ?? this.body.record.pick("purpose", turn, Math.abs(dx), this.random);
    if (!chosen) return false;
    this.interest = { x: at.x, y: at.y, age: 0, t: 0, phase: "look", link: chosen, stay };
    this.sinceNotice = 0;
    this.glance = 0;
    return true;
  }

  /** 気にしているものを忘れる（指示が来た・つかまれた、など） */
  forget() {
    this.interest = null;
    this.glance = 0;
  }

  /** 1 コマ進める。見るものがあれば返す */
  update(dt: number, s: LinkState): LinkLook | null {
    this.sinceNotice += dt;
    this.glance = Math.max(0, this.glance - dt);
    // 話すときは、見ていたものより先に、人間のほうを向く
    if (!s.canLook || s.talking) this.forget();
    this.sinceTalk = s.talking ? 0 : this.sinceTalk + dt;
    const look = this.updateInterest(dt, s) ?? this.updateHuman(dt, s);
    this.updateFree(dt, s);
    return look;
  }

  /** 人間（モニター側）を見る：話すとき・返事を待つときは体も向ける。ちらっと見るときは、目と頭だけ */
  private updateHuman(dt: number, s: LinkState): LinkLook | null {
    const facing = this.body.facing;
    // 話し終わっても、しばらくは人間を見ている（吹き出しと同時に目をそらさない）
    const speaking = s.talking || (this.sinceTalk < TALK_AFTER && !this.interest);
    const want = facing !== undefined && s.canLook && (speaking || s.waiting || this.glance > 0) ? 1 : 0;
    this.human += (want - this.human) * Math.min(1, dt * (want > this.human ? HUMAN_IN : HUMAN_OUT));
    if (this.human < 0.004) {
      this.human = 0;
      return null;
    }
    return {
      x: 0,
      y: 0,
      human: true,
      weight: this.human,
      eyes: want,
      body: speaking ? TALK_BODY : s.waiting ? WAIT_BODY : undefined,
    };
  }

  /** 気づいたものを見る → （歩いて近づく）→ 近くで眺める */
  private updateInterest(dt: number, s: LinkState): LinkLook | null {
    const i = this.interest;
    if (!i) return null;
    i.age += dt;
    i.t += dt;
    const head = linkNumber(i.link, "head", 0.12);
    const watch = linkNumber(i.link, "watch", 2.5);
    const walking = i.link.id === "look-turn-walk" && !i.stay;
    if (i.phase === "look" && i.t >= (walking ? linkNumber(i.link, "walk", 1) : watch)) {
      if (!walking) return this.endInterest();
      // 体を向けてから、歩いて近づく。近づけない（腰かけている・歩く場所がない）なら、その場で眺める
      const near = linkNumber(i.link, "near", 0.5) * PX_PER_METER;
      const room = this.body.room();
      const to = clamp(i.x - (Math.sign(i.x - this.body.x) || 1) * near, room.left, room.right);
      const going =
        s.canMove &&
        Math.abs(i.x - this.body.x) > near &&
        this.body.stroll(to, 0, (interrupted) => {
          if (this.interest !== i) return;
          if (interrupted) this.interest = null;
          else {
            i.phase = "watch";
            i.t = 0;
          }
        });
      i.phase = going ? "walk" : "watch";
      i.t = 0;
    } else if (i.phase === "watch" && i.t >= watch) {
      return this.endInterest();
    }
    return {
      x: i.x,
      y: i.y,
      screen: true,
      // 目が先に向き、頭はあとから。体は、首だけでは楽に見られないときに、さらにあとから向ける
      eyes: smooth(i.age / EYES_IN),
      weight: smooth((i.age - head) / HEAD_IN),
      body: i.link.id === "look" ? undefined : i.phase === "look" ? linkNumber(i.link, "body", 0.45) : 0,
      turn: 1,
    };
  }

  private endInterest(): null {
    this.interest = null;
    this.rest();
    return null;
  }

  /** しばらく何も選ばない（動きが終わったあと、体の向きをそのままにしておく） */
  private rest() {
    const after = (this.body.record as { after?: readonly [number, number] }).after ?? AFTER;
    this.next = after[0] + this.random() * (after[1] - after[0]);
  }

  /** 目的なし：しばらくしてから、次にすることを重みで選ぶ */
  private updateFree(dt: number, s: LinkState) {
    const facing = this.body.facing;
    if (facing === undefined) return;
    if (!s.free || this.interest) {
      this.busy = true;
      return;
    }
    if (this.busy) {
      // 何かが終わったところ：体の向きをそのままにして、しばらく待つ
      this.busy = false;
      this.rest();
    }
    this.next -= dt;
    if (this.next > 0 || s.acting) return;
    const link = this.body.record.pick("free", Math.abs(wrap(facing)), 0, this.random);
    this.next = linkBetween(link, "for", [5, 9], this.random);
    this.last = link?.id ?? null;
    switch (link?.id) {
      case "slow-turn": {
        if (!s.canTurn) break;
        // ゆっくり足を踏みかえて向きを変える。front は、モニター側（正面）へ近づく向きに回る割合
        const by = linkBetween(link, "by", [0.35, 1.3], this.random);
        const toFront = -Math.sign(wrap(facing)) || (this.random() < 0.5 ? 1 : -1);
        const side = this.random() < linkNumber(link, "front", 0.5) ? toFront : -toFront;
        this.turn = { id: ++this.turnId, by: side * by, rate: linkNumber(link, "rate", 1.2) };
        break;
      }
      case "glance":
        this.glance = linkBetween(link, "watch", [1.2, 2.2], this.random);
        break;
      case "stroll": {
        if (!s.canMove) break;
        const far = linkBetween(link, "far", [0.4, 1.4], this.random) * PX_PER_METER;
        const room = this.body.room();
        const side = this.random() < 0.5 ? 1 : -1;
        const fits = (d: number) => this.body.x + d * far >= room.left && this.body.x + d * far <= room.right;
        const dir = fits(side) ? side : fits(-side) ? -side : 0;
        if (dir) this.body.stroll(this.body.x + dir * far, linkNumber(link, "lead", 0.35), () => {});
        break;
      }
      case "visit": {
        // ずっと開いているウィンドウを、少し見に行く
        const open = deskWindows().filter(worthSeeing);
        const w = open[Math.floor(this.random() * open.length)];
        if (w) {
          this.sinceNotice = NOTICE_GAP;
          this.notice(spot(w));
        }
        break;
      }
    }
  }

  /**
   * 新しく開いたウィンドウ・ページに気づく（main.ts が、画面の地図が変わったときに呼ぶ）。
   * 使う人がこれから使う場所なので、その場から見るだけにして、近づかない（docs/decisions/049）
   */
  noticeWindow(w: DeskWindow): boolean {
    return this.notice(spot(w), null, true);
  }
}

/** 画面の中の場所は、体からこれだけ後ろ（GUI の側）にあるとする（メートル。characters/humanoid.ts の GAZE_DEPTH と同じ） */
const GAZE_DEPTH = 0.6;
