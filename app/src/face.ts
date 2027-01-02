// カメラに映った顔の動きを、決まった短いことばにする（決定 110）。画像は扱わず、顔の目印の数だけを受け取る。
// はじめの数秒を「その人のふだん」とし、そこからの変化だけを出来事にする。気持ちは決めつけない。

/** 出来事の種類。Rust の `see/signs.rs` の Face と同じ */
export type Face = "smile" | "mouthOpen" | "eyesClosed" | "facingScreen" | "facingAside" | "facingDown" | "nod" | "shake" | "gone" | "back";

/** 1 回分の読み取り。角度は度（下を向くと pitch が増える） */
export interface Reading {
  at: number;
  /** 映っている顔の数 */
  faces: number;
  smile: number;
  jaw: number;
  blink: number;
  yaw: number;
  pitch: number;
}

/** 「ふだん」を決める回数 */
export const BASE_SAMPLES = 25;
/** これより長く映らなければ「見えない」（ミリ秒） */
const GONE_AFTER = 2000;
/** 同じ出来事を、もう一度出すまでの間（ミリ秒） */
const AGAIN = 5000;
/** うなずき・首ふりを見る長さ（ミリ秒）と、動いたとみる角度 */
const SWING_FOR = 1600;
const SWING = 8;
/** うなずきで、ふだんの向きから外れている回数の上限。長く下を向いて戻ったものは、数えない */
const NOD_SAMPLES = 4;
/** 読み取りがこれより空いたら、続きとみない（ミリ秒） */
const GAP = 1000;

const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];

/** 続けて `ms` のあいだ当てはまったら、1 回だけ true。いったん外れるまで、次は出さない */
function held(ms: number) {
  let since: number | null = null;
  let told = false;
  return (on: boolean, at: number) => {
    if (!on) {
      since = null;
      told = false;
      return false;
    }
    since ??= at;
    if (told || at - since < ms) return false;
    return (told = true);
  };
}

/** 行って戻る回数：`SWING` より大きく向きを変えた回数 */
export function turns(values: number[]): number {
  let count = 0;
  let direction = 0;
  let edge = values[0] ?? 0;
  for (const value of values) {
    if (direction >= 0 && value < edge - SWING) {
      count += direction === 0 ? 0 : 1;
      direction = -1;
      edge = value;
    } else if (direction <= 0 && value > edge + SWING) {
      count += direction === 0 ? 0 : 1;
      direction = 1;
      edge = value;
    } else if ((direction > 0 && value > edge) || (direction < 0 && value < edge)) edge = value;
    else if (direction === 0 && Math.abs(value - edge) > SWING) edge = value;
  }
  return count;
}

export function faceWatcher() {
  let samples: Reading[] = [];
  let base: Reading | null = null;
  let recent: Reading[] = [];
  let seenAt: number | null = null;
  let gone = false;
  let facing: Face = "facingScreen";
  const last = new Map<Face, number>();
  const holds = () => ({ smile: held(600), mouth: held(1000), eyes: held(1500), aside: held(1000), down: held(1000), front: held(1000) });
  let hold = holds();
  let readAt = 0;
  /** 顔が見えない・読み取りが空いた：続けて当てはまった長さを、数え直す */
  const breakOff = () => {
    hold = holds();
    recent = [];
  };

  return {
    /** いちばん新しい読み取りで、横を向いているか。ふだんの顔がまだない・顔が 1 つでないときは null（決定 111） */
    aside(now: Reading): boolean | null {
      return base && now.faces === 1 ? Math.abs(now.yaw - base.yaw) > 25 : null;
    },
    read(now: Reading): Face[] {
      if (now.at - readAt > GAP) {
        breakOff();
        // 読めなかったあいだは、映っていなかったとは数えない（空いた直後の 1 回の読み落としで「見えない」にしない）
        if (seenAt !== null) seenAt = now.at;
      }
      readAt = now.at;
      if (now.faces === 0) {
        breakOff();
        if (!base || gone || seenAt === null || now.at - seenAt < GONE_AFTER) return [];
        gone = true;
        return ["gone"];
      }
      seenAt = now.at;
      if (!base) {
        samples.push(now);
        if (samples.length >= BASE_SAMPLES) {
          const of = (key: "smile" | "jaw" | "blink" | "yaw" | "pitch") => median(samples.map((s) => s[key]));
          base = { ...now, smile: of("smile"), jaw: of("jaw"), blink: of("blink"), yaw: of("yaw"), pitch: of("pitch") };
          samples = [];
        }
        return [];
      }
      const found: Face[] = [];
      const tell = (face: Face) => {
        if (now.at - (last.get(face) ?? -AGAIN) < AGAIN) return;
        last.set(face, now.at);
        found.push(face);
      };
      if (gone) {
        gone = false;
        tell("back");
      }
      const yaw = now.yaw - base.yaw;
      const pitch = now.pitch - base.pitch;
      if (hold.smile(now.smile - base.smile > 0.25, now.at)) tell("smile");
      if (hold.mouth(now.jaw - base.jaw > 0.3, now.at)) tell("mouthOpen");
      if (hold.eyes(now.blink > 0.6 && base.blink < 0.5, now.at)) tell("eyesClosed");
      // 向きは、替わったときだけ
      const turned: [Face, boolean][] = [
        ["facingAside", hold.aside(Math.abs(yaw) > 25, now.at)],
        ["facingDown", hold.down(pitch > 18 && Math.abs(yaw) <= 25, now.at)],
        ["facingScreen", hold.front(Math.abs(yaw) < 15 && Math.abs(pitch) < 12, now.at)],
      ];
      for (const [face, on] of turned) {
        if (on && facing !== face) {
          facing = face;
          tell(face);
        }
      }
      recent = [...recent, now].filter((r) => now.at - r.at <= SWING_FOR);
      // うなずきは上下に行って戻る（1 回の折り返し）。首ふりは左右に 2 回折り返す
      const nods = turns(recent.map((r) => r.pitch));
      const shakes = turns(recent.map((r) => r.yaw));
      if (shakes >= 2 && nods === 0) {
        tell("shake");
        recent = [];
      } else if (nods >= 1 && shakes === 0 && Math.abs(pitch) < SWING && recent.filter((r) => Math.abs(r.pitch - base!.pitch) >= SWING).length <= NOD_SAMPLES) {
        tell("nod");
        recent = [];
      }
      return found;
    },
  };
}

/** MediaPipe の顔の向きの行列（4×4、列が先）から、左右と上下の角度（度） */
export function angles(matrix: ArrayLike<number>): { yaw: number; pitch: number } {
  const [x, y, z] = [matrix[8], matrix[9], matrix[10]];
  const size = Math.hypot(x, y, z) || 1;
  const deg = 180 / Math.PI;
  return { yaw: Math.atan2(x, z) * deg, pitch: Math.asin(Math.max(-1, Math.min(1, -y / size))) * deg };
}
