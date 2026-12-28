import * as THREE from "three";
import type { CharacterBody, IdleAct, Motion, PatMood } from "../character";
import type { Emotion } from "../messages";
import { clamp, PX_PER_METER } from "../stage";
import { breathAt } from "./living";
import { dozeSit, idleFace, idleWeight, keys } from "./idle-pose";
import { patFace } from "./pat-pose";

// スライム：人型の骨も手足もないキャラの例。three.js の簡単な形だけでできている。
// 同じ Motion を受け取り、手足を使う動きは、体を伸ばす・つぶす・傾ける・跳ねるで見せる。
// - 歩く → ぴょこぴょこ跳ねて進む
// - 押す（pressAt）→ 押す場所に跳び乗って、つぶれる（reach が 0 なので、アプリが押す場所まで跳ばせる）
// - ani_クリック → 押す場所へ体を傾けて、ぷにっと伸びる。場所がなければ、その場でぺたんとつぶれる
// - タイピング → キーを打つたびに、左右にぷるっとゆれる
// - スクロール → 後ろを向いて、手の高さに合わせて伸び縮みする
// - つかまれる → 下に垂れて伸びる。カーソルになる → 左上へ伸びて、体の左上の端をカーソルにつける
// - 表情 → 目と口の形、体の色
// - 待機の動き → きょろきょろは目を左右に寄せる、体重移動は左右に傾く、あくび・のびは縦に伸びる、
//   居眠りはぺたんとつぶれて目を閉じる。手がいる動き（スマホ・頭をかくなど）はしない
// - 頭を撫でられる → 手の下でむにっとつぶれ、手のあるほうへ傾く。わしゃわしゃされると、ぷるぷるふるえる。
//   手が離れると、もっと、と上へ伸びる（長く撫でたとき）か、うれしくてぷるぷるゆれる

/** 背の高さと、いちばん太いところの半径（メートル） */
const HEIGHT = 0.62;
const RADIUS = 0.36;
/** 跳ねて進むときの、1回の跳ねで進む長さと跳ねる高さ（メートル） */
const HOP_STRIDE = 0.32;
const HOP_HEIGHT = 0.07;
/** 跳ねて進むとき・体の前で何かするとき、進む向きへ回す角度（ラジアン） */
const WALK_TURN = 0.6;
const FRONT_TURN = 0.45;
/** まばたき：1回の長さ（秒） */
const BLINK_TIME = 0.14;

/** 撫でられているときの気分を、どの気持ちの顔で見せるか */
const PAT_EMOTIONS: Record<PatMood, Emotion> = {
  startled: "surprised",
  smile: "happy",
  tickled: "happy",
  melty: "relaxed",
  sleepy: "relaxed",
  enough: "angry",
  more: "sad",
  shy: "happy",
};

/** 気持ちごとの体の色 */
const COLORS: Record<Emotion, number> = {
  neutral: 0x6fd8c0,
  happy: 0x7fe0b0,
  angry: 0xf28c8c,
  sad: 0x86b4e8,
  relaxed: 0x9fdcc8,
  surprised: 0xf0d878,
};

export function createSlimeBody(): CharacterBody {
  return new SlimeBody();
}

class SlimeBody implements CharacterBody {
  readonly width = 2 * RADIUS;
  readonly object = new THREE.Group();
  readonly height = HEIGHT;
  /** 手がないので、跳ばずに押せる高さは 0：押す場所まで跳び乗る */
  readonly reach = 0;
  readonly pressOffset = 0;
  /** カーソルになるとき、体の左上の端をカーソルにつける */
  readonly pointer = { x: -RADIUS * 0.75, y: HEIGHT * 0.95 };
  readonly handHeight = HEIGHT * 0.08;
  /** 撫でられるのは、体の上半分 */
  readonly head = { y: HEIGHT * 0.68, r: HEIGHT * 0.36 };
  readonly drop = 0;
  readonly idleActs: readonly IdleAct[] = ["look", "shift", "yawn", "stretch", "doze", "startle"];
  rise = 0;
  top = HEIGHT;

  /** 伸び縮みと傾き。足もと（底の真ん中）を中心に変形する */
  private readonly squash = new THREE.Group();
  readonly poseObjects = [this.object, this.squash];
  private readonly face = new THREE.Group();
  private readonly material: THREE.MeshStandardMaterial;
  private readonly eyes: { dot: THREE.Mesh; arc: THREE.Mesh }[] = [];
  private readonly mouth: THREE.Mesh;
  private readonly disposables: { dispose(): void }[] = [];

  private walkWeight = 0;
  private hopPhase = 0;
  private walkDir = 0;
  private front = 0;
  private facingScreen = 0;
  private yaw = 0;
  /** 横に動いたときのぷるぷる（傾きと、その速さ） */
  private wobble = 0;
  private wobbleV = 0;
  private lastVx = 0;
  private nextBlink = 2;
  /** あくびで口を開けている度合い（0〜1） */
  private yawn = 0;
  private readonly color = new THREE.Color(COLORS.neutral);

  constructor() {
    this.material = new THREE.MeshStandardMaterial({ color: COLORS.neutral, roughness: 0.25, metalness: 0 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x23323a, roughness: 0.5 });
    const white = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const pink = new THREE.MeshBasicMaterial({ color: 0xff9fb0, transparent: true, opacity: 0.7 });
    this.disposables.push(this.material, dark, white, pink);

    // 体：おもちのような形を、横から見た輪郭を回して作る
    const outline = new THREE.SplineCurve(
      [
        [0, 0],
        [RADIUS * 0.8, 0],
        [RADIUS * 0.98, 0.06],
        [RADIUS, 0.17],
        [RADIUS * 0.92, 0.32],
        [RADIUS * 0.72, 0.47],
        [RADIUS * 0.4, 0.58],
        [0, HEIGHT],
      ].map(([x, y]) => new THREE.Vector2(x, y)),
    ).getPoints(40);
    /** 体の表面の前の面の z（顔のパーツを、表面から少しだけ浮かせて貼るのに使う） */
    const surfaceZ = (x: number, y: number) => {
      const i = outline.findIndex((p) => p.y >= y);
      const a = outline[Math.max(0, i - 1)];
      const b = outline[Math.max(0, i)];
      const r = b.y > a.y ? a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y) : b.x;
      return Math.sqrt(Math.max(0, r * r - x * x));
    };
    const blob = new THREE.Mesh(this.track(new THREE.LatheGeometry(outline, 48)), this.material);
    this.squash.add(blob);
    // つや
    const shine = new THREE.Mesh(this.track(new THREE.SphereGeometry(0.05, 16, 8)), white);
    shine.scale.set(1.3, 0.8, 0.4);
    shine.position.set(-0.15, 0.46, 0.22);
    shine.rotation.z = 0.5;
    this.squash.add(shine);

    // 顔：目（ふつうの丸い目と、笑ったときの「^」）、口、ほっぺ
    const eyeGeo = this.track(new THREE.SphereGeometry(0.032, 16, 12));
    const arcGeo = this.track(new THREE.TorusGeometry(0.03, 0.009, 8, 16, Math.PI));
    const glintGeo = this.track(new THREE.SphereGeometry(0.01, 8, 6));
    for (const x of [-0.09, 0.09]) {
      const dot = new THREE.Mesh(eyeGeo, dark);
      dot.scale.set(1, 1.35, 0.5);
      dot.position.set(x, 0.3, surfaceZ(x, 0.3) - 0.004);
      const glint = new THREE.Mesh(glintGeo, white);
      glint.position.set(0.012, 0.012, 0.03);
      dot.add(glint);
      const arc = new THREE.Mesh(arcGeo, dark);
      arc.position.set(x, 0.29, surfaceZ(x, 0.29) + 0.002);
      arc.visible = false;
      this.face.add(dot, arc);
      this.eyes.push({ dot, arc });
    }
    this.mouth = new THREE.Mesh(this.track(new THREE.SphereGeometry(0.022, 12, 8)), dark);
    this.mouth.scale.set(1.2, 0.6, 0.4);
    this.mouth.position.set(0, 0.22, surfaceZ(0, 0.22) - 0.002);
    this.face.add(this.mouth);
    for (const x of [-0.17, 0.17]) {
      const cheek = new THREE.Mesh(this.track(new THREE.CircleGeometry(0.035, 16)), pink);
      cheek.scale.y = 0.6;
      cheek.position.set(x, 0.24, surfaceZ(x, 0.24) + 0.003);
      cheek.rotation.y = Math.asin(x / RADIUS);
      this.face.add(cheek);
    }
    this.squash.add(this.face);
    this.object.add(this.squash);
  }

  resetMotion() {
    this.walkWeight = this.front = this.facingScreen = 0;
  }

  pose(m: Motion) {
    const dt = m.dt;
    let sy = 1 + breathAt(m.time) * 0.03; // 呼吸
    let lean = 0; // 傾き（ラジアン。プラスで画面の左へ傾く）
    this.rise = 0;

    // 歩く → 跳ねて進む。1回跳ねるごとに HOP_STRIDE 進む
    const speed = dt > 0 ? Math.abs(m.stride) / dt / PX_PER_METER : 0;
    const walking = speed > 0.15 ? 1 : 0;
    this.walkWeight += (walking - this.walkWeight) * Math.min(1, dt * 8);
    if (Math.abs(m.stride) > 0.01) this.walkDir = Math.sign(m.stride);
    if (walking) {
      this.hopPhase += (Math.PI * speed * dt) / HOP_STRIDE;
    } else {
      this.hopPhase += (Math.round(this.hopPhase / Math.PI) * Math.PI - this.hopPhase) * Math.min(1, dt * 10);
    }
    const w = this.walkWeight;
    const air = Math.abs(Math.sin(this.hopPhase));
    this.rise += HOP_HEIGHT * air * w;
    sy *= 1 + w * (0.14 * air - 0.1 * (1 - air)); // 跳んでいるあいだは伸び、着くときつぶれる
    lean -= this.walkDir * 0.15 * w;

    // カーソルになる：左上へ伸びる
    if (m.floating > 0) {
      sy *= 1 + 0.15 * m.floating;
      lean += 0.45 * m.floating;
    }
    // つかまれる：下に垂れて伸び、動かした向きと逆にゆれる
    if (m.held > 0.01) {
      sy *= 1 + 0.3 * m.held;
      const v = dt > 0 ? m.moved / dt / PX_PER_METER : 0;
      lean += clamp(v * 0.08, -0.5, 0.5) * m.held;
    }
    // しゃがむ：つぶれる
    sy *= 1 - 0.35 * m.crouch;
    // ジャンプ：かがむときつぶれ、跳んでいるあいだ伸び、着地でつぶれる
    const j = m.jump;
    if (j?.phase === "crouch") sy *= 1 - 0.3 * j.k;
    if (j?.phase === "air") sy *= 1 + 0.25 * Math.sin(j.k * Math.PI);
    if (j?.phase === "land") sy *= 1 - 0.3 * Math.sin((1 - j.k) * Math.PI * 0.5);
    // ani_クリック：押す場所へ傾いて伸びる。場所がなければ（体の横をつつく）、つつく側へ傾いて、触れるたびにぺたんとつぶれる
    let front = 0;
    const t = m.tap;
    if (t?.point) {
      const angle = Math.atan2(t.point.above - HEIGHT * 0.5, t.point.dx);
      lean -= Math.cos(angle) * 0.4 * t.k;
      sy *= 1 + 0.15 * t.k * Math.max(0, Math.sin(angle));
    }
    const poke = m.poke;
    if (poke && !t?.point) {
      lean -= poke.side * 0.12 * poke.ready * (1 + Math.max(0, poke.push));
      sy *= 1 - 0.2 * Math.max(0, poke.push) * poke.ready;
      front = poke.ready;
    }
    // タイピング：キーを打つたびに、左右にぷるっとゆれる
    const ty = m.typing;
    if (ty) {
      const bounce = ty.sinceKey < 0.1 ? Math.sin((ty.sinceKey / 0.1) * Math.PI) * ty.k : 0;
      lean += (ty.hand ? -1 : 1) * 0.1 * bounce;
      sy *= 1 - 0.06 * bounce;
      front = Math.max(front, ty.k);
    }
    // スクロール：後ろを向いてから、手の高さ（high）に合わせて伸び縮みする
    const s = m.scroll;
    if (s) {
      const turned = clamp((this.yaw / Math.PI - 0.8) / 0.15, 0, 1) * s.k;
      const h = s.high * s.k + (1 - s.k) * 0.5;
      sy *= 1 + (h - 0.5) * 0.5 * turned;
    }

    // 待機の動き
    const idle = m.idle;
    const ia = idleWeight(m);
    let glance = 0;
    let yawn = 0;
    if (idle && ia > 0) {
      const k = idle.t / idle.time;
      const hold = (a: number, b: number) =>
        keys(k, [
          [0, 0],
          [a, 1],
          [b, 1],
          [1, 0],
        ]) * ia;
      switch (idle.act) {
        case "look":
          glance = keys(k, [
            [0.05, 0],
            [0.18, 1],
            [0.38, 1],
            [0.52, -1],
            [0.78, -1],
            [0.92, 0],
          ]) * idle.side * ia;
          break;
        case "shift":
          lean += 0.1 * idle.side * hold(0.25, 0.75);
          break;
        case "yawn":
          yawn = hold(0.22, 0.72);
          sy *= 1 + 0.12 * yawn;
          break;
        case "stretch":
          sy *= 1 + 0.22 * hold(0.3, 0.75) + 0.04 * Math.sin(idle.t * 5) * hold(0.4, 0.7);
          break;
        case "doze":
          sy *= 1 - (0.06 + 0.16 * dozeSit(idle.t)) * ia + Math.sin(idle.t * 1.4) * 0.03 * ia;
          lean += 0.08 * Math.sin(idle.t * 0.7) * ia;
          break;
        case "startle":
          sy *= 1 + 0.15 * Math.sin(Math.min(1, k / 0.5) * Math.PI) * idle.w;
          break;
      }
    }

    // 頭を撫でられる
    const pat = m.pat;
    if (pat) {
      const k = pat.k;
      // 手の下でつぶれる。撫でる手が動くたびに、むにむにする。とろけると、もっと平たく
      sy *= 1 - (0.13 + 0.03 * Math.abs(pat.stroke)) * k - 0.08 * pat.melt * k;
      lean -= 0.2 * pat.sway * k;
      lean += 0.06 * Math.sin(m.time * 26) * pat.ruffle * k;
      if (pat.mood === "startled") sy *= 1 + 0.12 * Math.sin(Math.PI * Math.min(1, pat.t / 0.34)) * k;
      if (pat.mood === "more") sy *= 1 + 0.2 * pat.after;
      if (pat.mood === "shy") {
        lean += 0.09 * Math.sin(m.time * 5.2) * pat.after;
        sy *= 1 + 0.05 * Math.abs(Math.sin(m.time * 5.2)) * pat.after;
      }
    }

    // 考え中：タメで少しつぶれてから、手の側へ首をかしげるように傾き、少し背を低くして考えこむ。
    // 指でとんとんする代わりに、小さくぷるっと伸びる。考えが抜けたら、ぴょこっと伸びる
    const th = m.think;
    let thinkEyes = { x: 0, y: 0, w: 0 };
    if (th) {
      const k = th.k;
      sy *= 1 - 0.08 * th.ready - 0.04 * k + 0.03 * th.tap * k + 0.14 * th.release;
      lean += 0.16 * th.side * th.tilt * k;
      thinkEyes = { x: th.gaze.x, y: th.gaze.y, w: k * (1 - th.release) };
    }

    this.front += (front - this.front) * Math.min(1, dt * 8);
    this.facingScreen += ((s ? s.k : 0) - this.facingScreen) * Math.min(1, dt * 6);
    const still = 1 - w;
    const turn = j?.side ? j.side * FRONT_TURN : this.walkDir * WALK_TURN * w + (FRONT_TURN * this.front + Math.PI * this.facingScreen) * still;
    this.yaw = t?.point
      ? t.point.side * Math.PI / 2 * t.point.turn
      : this.yaw + (turn - this.yaw) * Math.min(1, dt * 10);
    this.object.rotation.set(0, this.yaw, 0);

    // 体積を保つように、縦に伸びたら横は細く
    const sx = 1 / Math.sqrt(sy);
    this.squash.scale.set(sx, sy, sx);
    this.squash.rotation.set(0, 0, lean);
    this.top = HEIGHT * Math.max(1, sy);

    // 追いかけているときは、目をカーソルのほうへ寄せる
    const c = m.look;
    if (c) {
      const dx = clamp((c.x - c.feetX) / PX_PER_METER, -1, 1);
      const dy = clamp((c.groundY - c.y) / PX_PER_METER - HEIGHT * 0.5, -1, 1);
      // 少しずつ見るとき（近くのカーソルを見る・ちらっと見る）は、見る度合いだけカーソルへ寄せる。目のないキャラなので、顔ごと寄せる
      const w = Math.max(c.weight ?? 1, c.eyes ?? 0);
      this.face.position.x = (dx * w + glance * (1 - w)) * 0.06;
      this.face.position.y = dy * 0.04 * w;
    } else {
      // 考え中は、目を上のほう・横へ泳がせる（目のないキャラなので、顔ごと寄せる）
      const tw = thinkEyes.w;
      const wantX = glance * 0.06 * (1 - tw) + thinkEyes.x * 0.05 * tw;
      const wantY = thinkEyes.y * 0.035 * tw;
      this.face.position.x += (wantX - this.face.position.x) * Math.min(1, dt * 6);
      this.face.position.y += (wantY - this.face.position.y) * Math.min(1, dt * 6);
    }
    this.yawn = yawn;
  }

  settle(m: Motion, dx: number) {
    const dt = m.dt;
    // 横に動く速さが変わったら、ぷるぷるゆれる（ばねで戻る）
    if (dt > 0) {
      const vx = dx / dt;
      this.wobbleV += clamp((vx - this.lastVx) * 0.6, -3, 3);
      this.lastVx = vx;
      this.wobbleV += (-80 * this.wobble - 6 * this.wobbleV) * dt;
      this.wobble = clamp(this.wobble + this.wobbleV * dt, -0.35, 0.35);
    }
    this.squash.rotation.z += this.wobble;
    const flinch = m.headBump?.flinch ?? 0;
    this.squash.scale.y *= 1 - 0.15 * flinch;
    this.squash.rotation.z -= 0.18 * flinch;
    this.updateFace(m);
  }

  fingertip(): THREE.Vector3 | null {
    // 押すところは、体の前の面の下のほう
    this.squash.updateWorldMatrix(true, false);
    return this.squash.localToWorld(new THREE.Vector3(0, HEIGHT * 0.15, RADIUS));
  }

  dispose() {
    for (const d of this.disposables) d.dispose();
  }

  private track<T extends { dispose(): void }>(x: T): T {
    this.disposables.push(x);
    return x;
  }

  /** 表情とまばたき：目と口の形、体の色 */
  private updateFace(m: Motion) {
    // 撫でられているあいだは、その気分の顔にする
    const mood = patFace(m) ? m.pat!.mood : null;
    const pain = (m.headBump?.pain ?? 0) > 0.32;
    const e: Emotion = pain ? "sad" : mood ? PAT_EMOTIONS[mood] : m.emotion;
    const t = m.time - this.nextBlink;
    const blink = pain || (t > 0 && t < BLINK_TIME) || idleFace(m).closed > 0.6;
    if (t > BLINK_TIME) this.nextBlink = m.time + 2 + Math.random() * 3;

    // 笑う・ゆるむときは、目を「^」と「‿」に
    const arc = e === "happy" || e === "relaxed";
    for (const [i, eye] of this.eyes.entries()) {
      eye.arc.visible = arc;
      eye.dot.visible = !arc;
      eye.arc.rotation.z = e === "relaxed" ? Math.PI : 0;
      const big = e === "surprised" ? 1.35 : e === "sad" ? 0.85 : 1;
      eye.dot.scale.set(big, (blink ? 0.12 : 1.35) * big, 0.5);
      // 怒ると目じりが上がり、悲しいと下がる
      const tilt = e === "angry" ? 0.5 : e === "sad" ? -0.4 : 0;
      eye.dot.rotation.z = (i === 0 ? -1 : 1) * tilt;
    }
    const mouth: Record<Emotion, [number, number]> = {
      neutral: [1.2, 0.6],
      happy: [1.8, 1.2],
      angry: [1.4, 0.4],
      sad: [1, 0.5],
      relaxed: [1.3, 0.5],
      surprised: [1.1, 1.6],
    };
    this.mouth.scale.set(mouth[e][0] + this.yawn * 0.4, mouth[e][1] + this.yawn * 1.8, 0.4);
    this.color.lerp(new THREE.Color(COLORS[e]), Math.min(1, m.dt * 6));
    this.material.color.copy(this.color);
  }
}
