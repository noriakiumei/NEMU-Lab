// 待機の場面。指示がないあいだに、使う人が何をしているかで、待機の動きを分ける。
// - together：使う人が NEMU. にかまっている（撫でる・つかむ・クリックする・話す）。そのあともしばらく続く
// - beside：使う人が、NEMU. のとなりで PC を使っている（マウスやウィンドウが動いている・文字を打っている）
// - alone：しばらく何も動いていない
// 何を見せるかは idle.ts（動きの選び方）と actor.ts（座る・散歩・視線）が決める。

export type Scene = "together" | "beside" | "alone";

/** かまうのをやめてから、together を続ける時間（秒） */
export const TOGETHER_FOR = 30;
/** 最後にマウス・ウィンドウ・キーボードが動いてから、beside を続ける時間（秒。keep-clear.ts の「作業中」と同じ長さ） */
export const BESIDE_FOR = 60;

export class SceneClock {
  private sinceCare = Infinity;
  private sinceUse = Infinity;
  /** 確かめるため：残りの時間（秒）、マウスが動いても alone とみなす */
  private aloneFor = 0;

  /** 使う人が NEMU. にかまった */
  care() {
    this.sinceCare = 0;
  }

  /** 使う人がマウス・ウィンドウ・キーボードを動かした */
  use() {
    this.sinceUse = 0;
  }

  /** 確かめるため（「待ち時間を飛ばす」）：マウスで頼んでも、seconds 秒は alone の動きを見せる */
  pretendAlone(seconds: number) {
    this.sinceCare = this.sinceUse = Infinity;
    this.aloneFor = seconds;
  }

  update(dt: number) {
    this.sinceCare += dt;
    this.sinceUse += dt;
    this.aloneFor = Math.max(0, this.aloneFor - dt);
  }

  get now(): Scene {
    if (this.sinceCare < TOGETHER_FOR) return "together";
    return this.sinceUse < BESIDE_FOR && this.aloneFor === 0 ? "beside" : "alone";
  }
}
