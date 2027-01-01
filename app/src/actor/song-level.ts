import type { SongFeel, SongPlan } from "../backend";
import { clamp } from "../stage";

// 曲のいまの盛り上がりを、高さ（0〜1）と 3 段階（0 静か・1 そこそこ・2 サビのように盛り上がっている）で出す。
// 決まった時刻は使わず、この曲のここまでと比べるので、どの曲の区切り（A メロ・サビ・間奏・終わり）にも合わせられる（決定 067・068）。
//
// 見るのは、この曲のここまでの中で、いまどれだけ強いか。どれも、音楽を聞く大きさや、曲ごとの音の大きさのちがいには左右されない。
// - 左右の広がり（Music.wide）：大きさをそろえて詰めた曲では、A メロとサビの大きさがほとんど変わらない。左右に振った伴奏・コーラスは、サビで増える
// - 低音（Music.low）・明るさ（Music.bright）：ベースやキックが抜けた所、高い音の少ない所は、静かに聞こえる
// - 大きさ：左右に分かれていない音のとき、広がりの代わりに使う。Rust から届く大きさ（Music.energy）は、ここ十数秒の平均の何倍かなので、
//   長いサビでは 1 に戻ってしまう。平均がどう動いたか（平均の対数は、1 秒に (energy - 1) / 平均を取る長さ だけ動く）を足し合わせて、曲の始めから比べられる大きさに戻す
//
// 前に通して聞いて覚えた曲（Music.plan）では、測らずに、覚えた区切りの高さに合わせる。先が分かるので、区切りちょうどで変わる（決定 070）。
//
// 高さの決まり（本人、2026-12-26）：サビは、ほかの場面より上。1 番のサビ → 2 番のサビ → ラスサビ の順に高くなる。
// ふだんはだんだん変え、曲が急に変わった所（変曲点）だけ、一気に変える。

export type Level = 0 | 1 | 2;
export interface Sound {
  wide?: number | null;
  low?: number | null;
  bright?: number | null;
  left?: number | null;
  loud?: number | null;
  plan?: SongPlan | null;
}

/** Rust が平均を取る長さ（秒。src-tauri/src/music/beat.rs の AVERAGE_TIME と合わせる） */
const AVERAGE_TIME = 12;
/** 届く値の上限（beat.rs の energy）。ここに張りついているあいだは、本当の大きさが分からない */
const CAPPED = 2.95;
/** 無音に近いところの下限 */
const FLOOR = 0.05;

/** 何秒ごとに見るか・何秒ごとに曲の様子を覚えるか・覚えておく数 */
const STEP = 0.1;
const EVERY = 0.5;
const KEEP = 800;
/** この曲の弱いところ・強いところとみなす順位（小さいほうからの割合） */
const LOW = 0.05;
const HIGH = 0.95;
/** 何を、どれだけ重く見るか。least は、弱いところと強いところの差を、これより小さいとみなさない量（対数） */
const PARTS = {
  wide: { share: 0.5, least: 0.8 },
  loud: { share: 0.5, least: 0.8 },
  low: { share: 0.2, least: 1 },
  bright: { share: 0.3, least: 0.6 },
};
/** 曲の様子がまだ分からない始めのうちは、least を大きめにする。だんだん小さくして、KNOWN 秒でこの割合になる */
const LEAST_KNOWN = 0.35;
const KNOWN = 40;

/** いまの強さを見る長さ・だんだん変わるときに見る長さ・急に変わったかを比べる、その前の長さ（秒） */
const NOW = 0.8;
const SLOW = 3.4;
const PAST = 3.4;
/** これだけ変わったら、急に変わったとみなす */
const SUDDEN = 0.22;
/** ここまでの強い所（TOP の順位）から、これだけ下まではサビに入る・これだけ下がったらサビから出る。強さそのものの下限も持つ */
const TOP = 0.85;
const ENTER = 0.2;
const LEAVE = 0.24;
const ENTER_LEAST = 0.6;
const LEAVE_LEAST = 0.5;
/** 低音がこれより弱い（ベースやキックが抜けた）ままなら、サビから出る */
const NO_BASS = 0.05;
/** 曲の弱い所（WEAK の順位）より、これだけ強くなければ、サビとみなさない（始めから終わりまで同じ強さの曲） */
const CONTRAST = 0.2;
const WEAK = 0.2;
/** サビは、これより短い時間では終わらせない。一瞬静かになっても出ないよう、これだけ続いてから出る（急に落ちたときは早めに）（秒） */
const HOLD = 3.4;
const CALM_AFTER = 3;
const CALM_AFTER_SUDDEN = 1.6;
/** サビから出たあと、これだけは入り直さない（秒） */
const REST = 1.8;
/** サビから、これだけ離れていたら（秒）、次のサビと数える */
const APART = 7;
/** 曲の始まりは、音が大きくても、まだサビとみなさない（秒） */
const OPENING = 30;
/** サビの高さ（1 番・2 番・3 つめから先）。ほかの場面は、いちばん弱い所から、いちばん強い所まで */
const CHORUS = [0.8, 0.88, 0.96] as const;
const OTHER = [0.2, 0.66] as const;
/** 曲の終わり（長さが分かるとき）：残りがこの長さ（秒）になってから、終わりの少し前まで、だんだんこの高さまで下げる。サビに入ってすぐは下げない（秒） */
const FADE = [35, 6] as const;
const FADE_TO = 0.3;
const FADE_AFTER = 8;
/** これより低くなったら、サビの乗り方をやめる */
const FADED = 0.7;
/** 波形が届かなくなってから・左右の違いがなくなってから、音の大きさだけで見るのに切り替えるまで（秒） */
const LOST = 15;
/** 鳴り始めの高さ */
const START_HEIGHT = 0.3;
/** 高さがこれより低ければ、静かな場面（段階 0）。行ったり来たりしないよう差をつける */
const QUIET = 0.38;
const QUIET_GAP = 0.04;
/** 覚えている曲：次の区切りの、この長さ（秒）だけ前に、行き先を決める（乗り方が、区切りの拍で替わるように）。だんだん変わる所は、この長さをかけて次の高さへ */
const LEAD = 0.3;
const RAMP = 4;
/** 高さが変わる速さ（1 秒あたり）。急に変わったときと、だんだん変わるとき */
const FAST_RATE = 5;
const SLOW_RATE = 0.6;
/** 曲の雰囲気で、強さを寄せる量。寄せすぎると、曲全体に雰囲気が付いた曲で、静かなところとサビが分かれなくなる */
const FEEL_BIAS: Record<SongFeel, number> = { bouncy: 0, gentle: -0.05, sad: -0.05, intense: 0.05, cool: 0 };

const mean = (all: number[]) => all.reduce((sum, v) => sum + v, 0) / Math.max(1, all.length);
const ranked = (all: number[], k: number) => all[Math.floor(k * (all.length - 1))]!;

/** この曲のここまでの弱い所を 0、強い所を 1 として、いまがどこか */
class Scale {
  private heard: number[] = [];
  private bottom = 0;
  private top = 0;

  remember(value: number) {
    this.heard.push(value);
    if (this.heard.length > KEEP) this.heard.shift();
    const sorted = [...this.heard].sort((a, b) => a - b);
    this.bottom = ranked(sorted, LOW);
    this.top = ranked(sorted, HIGH);
  }

  at(value: number, least: number): number {
    return clamp(1 - (this.top - value) / Math.max(least, this.top - this.bottom), 0, 1);
  }
}

export class SongLevel {
  level: Level = 0;
  /** いまの高さ（0〜1）。動きの大きさに使う */
  height: number = START_HEIGHT;
  /** 向かっている高さ（0〜1）。乗り方を選ぶのに使う。サビに入る・出るところでは行き先の高さ、ほかはいまの高さ */
  aim: number = START_HEIGHT;
  /** いま、急に変わったところか */
  sudden = false;
  /** 覚えている曲の、区切りのところか（乗り方を、すぐ次の拍で替えてよい） */
  turn = false;
  /** 何番めのサビまで来たか */
  chorus = 0;
  /** 平均の大きさ（対数。曲の始めを 0 とする） */
  private average = 0;
  private scales: Record<keyof typeof PARTS, Scale> = { wide: new Scale(), loud: new Scale(), low: new Scale(), bright: new Scale() };
  /** 強さの移り変わり（STEP 秒ごと。新しいものが後ろ）と、ここまでの強さ（SLOW 秒ごとの平均） */
  private recent: number[] = [];
  private song: number[] = [];
  /** 1 回ぶんの平均を取っている途中の値 */
  private sums: Partial<Record<keyof typeof PARTS, [number, number]>> = {};
  /** 低音の強さ（この曲のここまでと比べて。0〜1） */
  private bass = 1;
  /** 曲の終わりまでの長さ（秒）。分からなければ無限大 */
  private left = Infinity;
  /** 残りがこの長さ（秒）になったら、盛り下がり始める */
  private fadeFrom: number = FADE[0];
  /** 広がりが分かっていた曲で、波形が届かなくなってからの長さ（秒）。広がりが分からない曲では null */
  private lost: number | null = null;
  private wait = STEP;
  private next = 0;
  private time = 0;
  /** サビの中か・切り替わってから・サビから出たいと思い始めてから・サビでなくなってからの長さ（秒） */
  private plan: SongPlan | null = null;
  private high = false;
  private since = 0;
  private lower = 0;
  private apart = 0;

  /** 曲が鳴り始めた。again は、同じ曲が途中で止まって、また鳴り始めたとき（曲の始まりを過ぎていれば、ここまでの様子を持ち続け、控えめに戻さない） */
  start(again = false) {
    this.recent = [];
    this.sums = {};
    this.wait = STEP;
    this.bass = 1;
    // サビの途中で止まっていたら、戻ってから入り直しても、次のサビとは数えない
    if (this.high) this.apart = 0;
    this.high = this.sudden = this.turn = false;
    this.since = this.lower = 0;
    if (again && this.time > OPENING) {
      this.level = 1;
      this.aim = this.height = Math.min(this.height, OTHER[1]);
      return;
    }
    this.level = 0;
    this.height = this.aim = START_HEIGHT;
    this.average = 0;
    this.scales = { wide: new Scale(), loud: new Scale(), low: new Scale(), bright: new Scale() };
    this.song = [];
    this.lost = null;
    this.time = this.next = this.apart = this.chorus = 0;
  }

  update(dt: number, energy: number, feel: SongFeel | null, sound: Sound = {}): Level {
    this.time += dt;
    this.average += ((energy - 1) * dt) / AVERAGE_TIME;
    const { wide, low, bright } = sound;
    this.left = sound.left ?? Infinity;
    this.plan = sound.plan ?? null;
    // 音の大きさが届いていなければ、平均との比から組み立てる
    const loud = sound.loud !== undefined ? sound.loud : energy < CAPPED ? this.average + Math.log(Math.max(FLOOR, energy)) : null;
    for (const [part, value] of Object.entries({ wide, low, bright, loud }) as [keyof typeof PARTS, number | null | undefined][]) {
      if (value == null) continue;
      const sum = (this.sums[part] ??= [0, 0]);
      sum[0] += value * dt;
      sum[1] += dt;
    }
    this.wait -= dt;
    if (this.wait <= 0) {
      this.wait += STEP;
      this.look(FEEL_BIAS[feel ?? "bouncy"]);
    }
    return this.level;
  }

  /** 覚えている曲の区切りに合わせる */
  private follow(plan: SongPlan) {
    this.sums = {};
    const next = plan.next;
    const soon = next !== null && next.wait <= LEAD;
    const { height, chorus } = soon ? next : plan;
    if (this.high !== chorus > 0 || (chorus > 0 && chorus !== this.chorus)) this.since = this.lower = this.apart = 0;
    else this.since += STEP;
    this.high = chorus > 0;
    if (this.high) this.chorus = chorus;
    this.turn = soon || plan.since < LEAD;
    this.sudden = soon ? next.sudden : plan.sudden && plan.since < 1;
    // サビの出入りと、急に変わる所のほかは、手前からだんだん変える
    const gradual = !soon && next !== null && !next.sudden && chorus === 0 && next.chorus === 0;
    this.settle(clamp(gradual ? height + (next.height - height) * clamp(1 - next.wait / RAMP, 0, 1) : height, 0, 1));
  }

  private look(bias: number) {
    if (this.plan) return this.follow(this.plan);
    this.turn = false;
    const least = Math.max(LEAST_KNOWN, 1 - this.time / (KNOWN / (1 - LEAST_KNOWN)));
    this.next -= STEP;
    const remember = this.next <= 0;
    if (remember) this.next += EVERY;
    // 広がりが分かっていた曲で、波形が届かなくなったら（出力先が替わったなど）、しばらくはいまの高さのまま待つ
    if (this.sums.wide) this.lost = 0;
    else if (this.lost !== null && !this.sums.low && (this.lost += STEP) < LOST) {
      this.sums = {};
      return;
    }
    const at: Partial<Record<keyof typeof PARTS, number>> = {};
    let share = 0;
    // 波形は届いているのに左右の違いがなくなったのは、伴奏が抜けて歌だけになったとき
    if (this.lost !== null && !this.sums.wide && this.sums.low) this.lost += STEP;
    const alone = this.lost !== null && this.lost < LOST && !this.sums.wide && !!this.sums.low;
    if (alone) {
      at.wide = 0;
      share += PARTS.wide.share;
    }
    for (const [part, [sum, time]] of Object.entries(this.sums) as [keyof typeof PARTS, [number, number]][]) {
      const scale = this.scales[part];
      const value = sum / time;
      if (remember) scale.remember(value);
      // 大きさは、広がりが分からないときだけ使う（分かるあいだも、あとで比べられるよう覚えておく）
      if (part === "loud" && (this.sums.wide || alone)) continue;
      at[part] = scale.at(value, PARTS[part].least * least);
      share += PARTS[part].share;
    }
    this.sums = {};
    // 広がりも大きさも分からないあいだは、決めない
    if (at.wide === undefined && at.loud === undefined) return;
    // 伴奏がほとんど鳴っていないときの明るさは、当てにならない
    if (at.bright !== undefined) at.bright *= Math.min(1, (at.wide ?? at.loud ?? 0) * 2);
    this.bass += ((at.low ?? 1) - this.bass) * Math.min(1, STEP / NOW);
    const strength = (Object.keys(at) as (keyof typeof PARTS)[]).reduce((sum, part) => sum + PARTS[part].share * at[part]!, 0);
    this.recent.push(strength / share);
    const count = (seconds: number) => Math.round(seconds / STEP);
    if (this.recent.length > count(NOW + PAST)) this.recent.shift();
    const now = mean(this.recent.slice(-count(NOW)));
    const slow = mean(this.recent.slice(-count(SLOW)));
    const before = this.recent.length > count(NOW) * 2 ? mean(this.recent.slice(0, -count(NOW))) : now;
    this.sudden = Math.abs(now - before) > SUDDEN;
    const place = (this.sudden ? now : slow) + bias;
    if (remember) this.song.push(slow);
    if (this.song.length > KEEP) this.song.shift();
    const sorted = [...this.song].sort((a, b) => a - b);
    const top = sorted.length > 0 ? ranked(sorted, TOP) : 1;
    const weak = sorted.length > 0 ? ranked(sorted, WEAK) : 1;

    this.since += STEP;
    if (!this.high) {
      this.apart += STEP;
      if (place > Math.max(ENTER_LEAST, top - ENTER, weak + CONTRAST) && this.time > OPENING && this.since > REST) {
        if (this.apart >= APART || this.chorus === 0) this.chorus++;
        this.high = true;
        this.since = this.lower = 0;
      }
    } else {
      this.lower = place < Math.max(LEAVE_LEAST, top - LEAVE) || this.bass < NO_BASS ? this.lower + STEP : 0;
      if (this.since > HOLD && this.lower >= (this.sudden ? CALM_AFTER_SUDDEN : CALM_AFTER)) {
        this.high = false;
        this.since = this.apart = 0;
      }
    }
    this.settle(this.high ? CHORUS[Math.min(CHORUS.length, this.chorus) - 1]! : OTHER[0] + (OTHER[1] - OTHER[0]) * clamp(place, 0, 1));
  }

  /** 高さを usual へ近づけ、段階を決める */
  private settle(usual: number) {
    // ラスサビの終わりのほうは、だんだん盛り下がる（本人、2026-12-26）
    if (!this.high) this.fadeFrom = FADE[0];
    else if (this.since < FADE_AFTER) this.fadeFrom = Math.min(FADE[0], this.left);
    const fade = clamp((this.fadeFrom - this.left) / Math.max(1, this.fadeFrom - FADE[1]), 0, 1);
    const goal = Math.min(usual, CHORUS.at(-1)! + (FADE_TO - CHORUS.at(-1)!) * fade);
    // サビに入る・出るところは、少しずつではなく、はっきり変える
    const fast = this.sudden || this.since < 1;
    this.height += (goal - this.height) * Math.min(1, STEP * (fast ? FAST_RATE : SLOW_RATE));
    this.aim = fast ? goal : this.height;
    this.level = this.high && (fade === 0 || this.height > FADED) ? 2 : this.height < QUIET + (this.level === 0 ? QUIET_GAP : 0) ? 0 : 1;
  }
}
