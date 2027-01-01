// つなぎ方を 1 つ、画面なしで動かして測る。
// 体は仮の人型（src/characters/placeholder.ts）。足の運び・体の向き・顔の向きは、本物のキャラと同じ決め方（humanoid.ts）で動く。
//
// 測るもの：
// - touch / done：指示してから、押すまで・終わるまでの時間（秒）
// - slide：床についている足が滑った長さの合計（cm）
// - yaw：体の向きが 1 コマ（1/60 秒）で変わった、いちばん大きい角度（ラジアン）
// - hips：腰の速さが 1 コマで変わった、いちばん大きい量（cm/コマ）。大きいと、体が飛んで見える
// - sink：腰が、立っているときより下がった、いちばん大きい量（cm）
// - turned：体が回った角度の合計（ラジアン）
// - headSpeed / headAccel：頭が回る速さ（ラジアン/秒）と、その変わり方（ラジアン/秒²）のいちばん大きい値
// - attend：新しいものが開いてから、顔がそちらへ 0.3 ラジアン以内に向くまでの時間（秒）
import { Quaternion, Scene, Vector3 } from "three";

const DT = 1 / 60;
const WIDTH = 2400;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

export function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** job = { situation, link, turn, distance, dir, seed }。turn は状況ごとに behavior-record/play.json の行と同じ意味 */
export function simulate(app, job) {
  const { Actor, createPlaceholderBody, PX_PER_METER, BehaviorRecord } = app;
  const random = seeded(job.seed ?? 1);
  const real = Math.random;
  Math.random = random;
  try {
    const stage = {
      width: WIDTH, height: 900, floorY: 850, scene: new Scene(), clipInside() {},
      toWorld: (x, y) => new Vector3(x / PX_PER_METER, (900 - y) / PX_PER_METER, 0),
    };
    const body = createPlaceholderBody();
    const actor = new Actor(stage, body, random);
    const any = { turn: [0, 3.15], distance: [0, null] };
    const hold = { situation: "free", ...any, links: [{ id: "hold", weight: 1, for: 1000 }] };
    // 待機の動きは始めない（測るものに混ざらないように）
    body.idleActs.length = 0;
    const rows = [{ situation: job.situation, ...any, links: [{ weight: 1, ...job.link }] }];
    actor.record = new BehaviorRecord([...rows.filter((r) => r.situation !== "free"), hold]);
    actor.x = WIDTH / 2;
    actor.atHome = false;
    // 体の向き：指示ありは歩く向き（dir の側の真横）から、目的ありは見るものの向きから、turn だけずらす
    const toward = job.situation === "command" ? (job.dir * Math.PI) / 2
      : job.situation === "purpose" ? Math.atan2(job.dir * job.distance, -0.6) : 0;
    body.setFacing(wrap(toward - job.dir * job.turn));
    const bones = body.rig.bones;
    const feet = [bones.leftFoot, bones.rightFoot];
    const get = (o) => o.getWorldPosition(new Vector3());
    for (let i = 0; i < 40; i++) actor.update(DT);
    const rest = feet.map((f) => get(f).y);
    const restHip = get(bones.hips).y;

    let touch = null;
    let done = null;
    let t = 0;
    let target = null;
    let limit = 8;
    if (job.situation === "command") {
      const above = 1;
      const offset = body.pointTapOffset?.(above) ?? 0;
      const x = actor.x + job.dir * (job.distance + offset) * PX_PER_METER;
      actor.pressForAction(x, actor.groundY - above * PX_PER_METER, () => {
        touch = t;
        actor.release(1);
      }, (interrupted) => { done = interrupted ? -1 : t; }, 1);
    } else if (job.situation === "purpose") {
      target = { x: actor.x + job.dir * job.distance * PX_PER_METER, y: 350 };
      actor.links.notice(target);
      limit = 7;
    } else {
      limit = 18;
      if (job.link.id === "slow-turn") {
        actor.links.turn = { id: 1, by: job.dir * job.link.by, rate: job.link.rate };
        limit = 5;
      }
    }

    let prev = null;
    let prevHip = null;
    let prevV = null;
    let prevHead = null;
    let prevW = null;
    let prevYaw = body.facing;
    const out = { touch: null, done: null, slide: 0, yaw: 0, turned: 0, hips: 0, sink: 0, headSpeed: 0, headAccel: 0, attend: null };
    const axis = new Vector3();
    for (; t < limit; t += DT) {
      actor.update(DT);
      const now = feet.map(get);
      const hip = get(bones.hips);
      const head = bones.head.getWorldQuaternion(new Quaternion());
      if (prev) {
        now.forEach((p, k) => {
          const planted = Math.abs(p.y - rest[k]) < 0.004 && Math.abs(prev[k].y - rest[k]) < 0.004;
          // 1 コマ 0.3mm より小さいずれ（立っているときの体の揺れ）は数えない
          const moved = Math.hypot(p.x - prev[k].x, p.z - prev[k].z) * 100;
          if (planted && moved > 0.03) out.slide += moved;
        });
        out.sink = Math.max(out.sink, (restHip - hip.y) * 100);
        const v = hip.clone().sub(prevHip);
        if (prevV) out.hips = Math.max(out.hips, v.clone().sub(prevV).length() * 100);
        prevV = v;
        const dq = head.clone().multiply(prevHead.clone().invert());
        if (dq.w < 0) dq.set(-dq.x, -dq.y, -dq.z, -dq.w);
        const angle = 2 * Math.acos(Math.min(1, dq.w));
        axis.set(dq.x, dq.y, dq.z);
        const w = axis.length() > 1e-9 ? axis.clone().normalize().multiplyScalar(angle / DT) : new Vector3();
        out.headSpeed = Math.max(out.headSpeed, w.length());
        if (prevW) out.headAccel = Math.max(out.headAccel, w.clone().sub(prevW).length() / DT);
        prevW = w;
        out.turned += Math.abs(body.facing - prevYaw);
        out.yaw = Math.max(out.yaw, Math.abs(body.facing - prevYaw));
      }
      if (target && out.attend === null) {
        const p = get(bones.head);
        const front = new Vector3(0, 0, 1).applyQuaternion(head);
        const want = Math.atan2(target.x / PX_PER_METER - p.x, -0.6);
        if (Math.abs(wrap(Math.atan2(front.x, front.z) - want)) < 0.3) out.attend = t;
      }
      prev = now;
      prevHip = hip;
      prevHead = head;
      prevYaw = body.facing;
      if (done !== null && t > done + 0.4) break;
    }
    out.touch = touch;
    out.done = done;
    body.dispose?.();
    return out;
  } finally {
    Math.random = real;
  }
}
