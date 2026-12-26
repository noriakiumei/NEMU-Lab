// ani_歩く の 1 周期（walk-clip.ts）を、歩き出しから止まるまで、どの 1 歩にも使うための、進みと大きさ。
// 立っているところから同じ歩きを小さく始め、2〜3 歩で大きくし、止まるところで同じように小さくする。
// 1 歩の大きさは、行き先までの長さから決める（着いたところで足がそろう）。別の足の運びには切りかえない。
//
// 進みは歩数で数える（0・2・4… で左足、1・3・5… で右足が床に着く）。長さはメートル。

/** 歩き出し・止まるところで、1 歩が大きくなる・小さくなる速さ（1 歩で 1 − e^−RAMP） */
const RAMP = 2.2;
/** 足を上げる高さが、ふだんの高さになる・なくなる速さ（1 歩で 1 − e^−LIFT）。1 歩が小さくても、足は床をこすらない高さに上げる */
const LIFT = 9;
/** 止まるところでは、足が立つ場所の上に来てから下ろす */
const LAND = 20;
/** 止まるのは、最後の足が着いてから、もう片方の足が横にそろうところ */
const CLOSE = 0.9;
/** いちばん速い歩数（1 秒あたり）。歩き出しは 1 歩が小さいので、進んだ長さだけで進めると足が速く動きすぎる */
const CADENCE = 3.6;
/** 着いたあとに残った 1 歩の大きさをなくす時間（秒）と、着いたとみなす大きさ */
const STOP_TIME = 0.06;
const STILL = 0.1;
/** 1 歩の大きさの倍率がこれより外れたら、残りの歩数を決め直す */
const FIT = [0.6, 1.5] as const;

const rise = (steps: number, rate = RAMP) => 1 - Math.exp(-rate * Math.max(0, steps));

/** 歩き出してから from 歩のところから、あと left 歩で止まるまでに進む長さ（大きさ 1 の 1 歩を 1 とする）。rise(from + u) · rise(left − u) を u で積分したもの */
function reach(from: number, left: number): number {
  const a = Math.exp(-RAMP * from);
  const b = Math.exp(-RAMP * left);
  return left * (1 + a * b) - ((1 + a) * (1 - b)) / RAMP;
}

export class WalkSteps {
  /** いまの進み（歩数） */
  at = 0;
  /** 歩きの形の大きさ（1 が、ふだんの歩き） */
  size = 0;
  /** 足を上げる高さ（1 が、ふだんの歩き） */
  lift = 0;
  /** 歩き出してからの歩数 */
  private since = 0;
  /** 止まる進み。行き先を決めていなければ null */
  private end: number | null = null;

  /** 進み at のところから歩き出す。since は、もう歩いてきた歩数（歩いている途中で切りかわったとき） */
  start(at: number, since = 0) {
    this.at = at;
    this.since = since;
    this.size = rise(since);
    this.lift = rise(since, LIFT);
    this.end = null;
  }

  /** 最後に着く足（0 = 左、1 = 右）を、止まる場所へ置く度合い（0〜1）。着く前の振り出しで 1 になり、そのまま残る */
  last(foot: number): number {
    if (this.end === null) return 0;
    const land = Math.round(this.end - CLOSE);
    const k = Math.min(1, Math.max(0, (this.at - (land - 0.75)) / 0.7));
    return land % 2 === foot ? k ** 3 * (k * (6 * k - 15) + 10) : 0;
  }

  /** 新しい行き先になった（残りの歩数を決め直す） */
  aim() {
    this.end = null;
  }

  /** moved だけ進む。left は止まるところまでの残り（行き先を決めていなければ null）、step はふだんの 1 歩の長さ */
  advance(dt: number, moved: number, left: number | null, step: number) {
    if (left === null && this.end !== null && (this.size < STILL || moved === 0)) {
      // 着いた・途中でやめた：残りの大きさを、なめらかになくす
      const k = Math.exp(-dt / STOP_TIME);
      this.size *= k;
      this.lift *= k;
      return;
    }
    let scale = 1;
    if (left === null) this.end = null;
    else {
      // このコマで進む前の残りから、1 歩の大きさを決める
      const rest = (left + moved) / step;
      const fit = (end: number) => rest / Math.max(1e-9, reach(this.since, end - this.at));
      if (this.end !== null) scale = fit(this.end);
      if (this.end === null || (this.end - this.at > 1 && (scale < FIT[0] || scale > FIT[1]))) {
        // 大きさがふだんにいちばん近くなる歩数
        const first = Math.floor(this.at) + 1 + CLOSE;
        this.end = first;
        while (fit(this.end) > 1 && fit(this.end) * fit(this.end + 1) > 1) this.end++;
        scale = fit(this.end);
      }
    }
    const ahead = this.end === null ? Infinity : this.end - this.at;
    const size = (by: number) => scale * rise(this.since + by) * rise(ahead - by);
    // 立っているところ（大きさ 0）からは、少し先の大きさで進みはじめる
    let by = moved > 0 ? Math.min(CADENCE * dt, moved / step / Math.max(1e-4, size(0))) : 0;
    if (ahead <= by || (left !== null && left <= 1e-4)) by = Math.min(ahead, CADENCE * dt);
    this.at += by;
    this.since += by;
    // 着いたら（残りの歩数がなくなったら）、立つ形にする
    this.size = ahead - by < 1e-3 ? 0 : scale * rise(this.since) * rise(ahead - by);
    this.lift = rise(this.since, LIFT) * rise(ahead - by, LAND);
  }
}
