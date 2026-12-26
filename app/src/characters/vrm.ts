import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import {
  VRMExpressionMorphTargetBind,
  VRM,
  VRMExpression,
  type VRMExpressionManager,
  VRMExpressionTextureTransformBind,
  VRMLoaderPlugin,
  VRMSpringBoneCollider,
  VRMSpringBoneColliderShape,
  VRMSpringBoneColliderShapeCapsule,
  VRMSpringBoneColliderShapePlane,
  type VRMSpringBoneJoint,
  VRMUtils,
} from "@pixiv/three-vrm";
import type { Motion } from "../character";
import type { LipShape, LipVowel } from "../lip-sync";
import { clamp } from "../stage";
import { FaceClock } from "./face";
import { measureBody } from "./body-shape";
import { Coat } from "./coat";
import { measureHands } from "./contact";
import { measureTorso } from "./torso";
import { CoatCloth } from "./coat-cloth";
import { JointLimits } from "./joint-limits";
import { ShoulderRhythm } from "./shoulder-rhythm";
import { RigJoints } from "./rig-joints";
import { HumanoidBody, type HumanoidModel } from "./humanoid";
import { mouthPart } from "./gesture/surface";
import { headphones } from "./headphones";
import { seatDepthOf } from "./sit-pose";
import type { ArmFit } from "./arm-fit";
import { Blinker } from "./living";
import { BONES, type BoneName, type Rig } from "./motion";
import { PLACEHOLDER_HEIGHT } from "./placeholder";

// VRM のキャラ。骨は VRM の humanoid の正規化した骨をそのまま使い、人型の体（humanoid.ts）で動かす。
// モデルに入っていれば、コートの形（coat.ts）、2D の顔のまばたき、髪や服のゆれ（spring bone）も動かす。

/** 横に移動したとき、髪や服のゆれに伝える割合。1 だと、歩いているあいだコートのすそが真後ろへ流れたままになる */
const SWAY = 0.25;
/** 腰かけているとき、すその足場をどれだけ下げるか（メートル。脚より下まで。代わりに、ふちの台ですそを受けとめる） */
const SEAT_FLOOR_DOWN = 2;
/**
 * 腰かけたふちの角の丸み（メートル）。すそは、ふちの上の面にのり、前の角を回って前の面に垂れる。
 * 角を丸くしておくと、すそが角で折れずに、布のようになめらかにかかる
 */
const SEAT_EDGE_RADIUS = 0.12;
/** ふちの台の前の面を、影を落とす前の面（seatDepth）よりこれだけ手前に置く（メートル。ゆれの骨より外にある布の厚みの分） */
const SEAT_FRONT_OUT = 0.03;
/** ふちの台が出てくる速さ（大きいほど速い。8 で 0.3 秒ほど） */
const SEAT_EDGE_GROW = 8;
/** ふちの台が出てくるとき、上の面をどこから上げるか（メートル）。台の中に入っていたすそが、急に押し出されて跳ねないように */
const SEAT_RISE_FROM = 0.3;
/**
 * ふちの上の面にのったすそを、前へすべらせる度合い（押し上げる向きの、手前向きの成分）。
 * 椅子に座ったときのように、お尻と太ももの下を回って前の角から足のほうへ垂れる。
 * 0 だと、座って太ももに押し広げられた向きのまま横へ広がって、正面から見ると羽のように見える
 */
const SEAT_SLIDE_FRONT = 0.8;
/**
 * 腰かけているあいだの、すそ（腰から下がるゆれ）の性質。立っているときは形を保つ硬めの布だが、
 * 座ると太ももが前へ出て、すそを横へ押し広げて羽のように見える。座っているあいだは、重く（gravity）やわらかく（stiffness の倍率）、
 * 揺れが早く収まる（drag）布にして、太ももの上にかかって下へ垂れるようにする
 */
const SEAT_CLOTH = { gravity: 1.5, stiffness: 0.15, drag: 0.8 };

/**
 * 腰かけたふち（ウィンドウ・タスクバー）の台の形の当たり判定。上の面より下で、前の面より奥が台の中（横はどこまでも）。
 * 前の上の角は radius で丸める。当たり判定の場所（colliderMatrix）が、丸める前の角（上の面と前の面が交わるところ）。
 * 向きは画面にそろえる（上が y、手前が z）。長さはすべてワールドの長さ
 */
class SeatBoxShape extends VRMSpringBoneColliderShape {
  /** 角の丸み */
  radius = 0;
  private readonly corner = new THREE.Vector3();
  get type(): string {
    return "seatBox";
  }
  calculateCollision(colliderMatrix: THREE.Matrix4, objectPosition: THREE.Vector3, objectRadius: number, target: THREE.Vector3): number {
    const c = this.corner.setFromMatrixPosition(colliderMatrix);
    const r = this.radius;
    // 丸めた角の中心から見た位置（台の内側は負）
    const dy = objectPosition.y - (c.y - r);
    const dz = objectPosition.z - (c.z - r);
    let distance: number;
    if (dy > 0 && dz > 0) {
      distance = Math.hypot(dy, dz);
      target.set(0, dy / distance, dz / distance);
    } else if (dy > dz) {
      // 上の面：真上でなく、少し前へ押し出す（上の面に届くまで押す）
      target.set(0, 1, SEAT_SLIDE_FRONT).normalize();
      return (dy - r - objectRadius) / target.y;
    } else {
      distance = dz;
      target.set(0, 0, 1);
    }
    return distance - r - objectRadius;
  }
}
/** ゆれに伝える速さの上限（メートル/秒。横、縦）。つかんで急に動かしたときに、髪や服が暴れないようにする */
const SWAY_MAX_X = 1;
const SWAY_MAX_Y = 2;
/** 服のゆれを受けとめる足場の面は、足場よりこれだけ上（メートル）。ゆれの骨より外にある布の厚みの分 */
const FLOOR_ABOVE = 0.05;
/** 顔の向きを足し合わせる骨（振り向いたときのまばたきに使う） */
const TURNING = ["hips", "spine", "chest", "neck", "head"] as const;
/** 目がカーソルを追いかける速さ（大きいほど速い） */
const EYE_FOLLOW = 18;
/** 瞳を横へ動かす上限（lookLeft・lookRight の表情をかける度合い）。1 だと瞳が目の端まで寄って、白目が広く見える */
const EYE_X_MAX = 0.6;
/** 瞳を下へ動かす上限（lookDown の表情をかける度合い）。1 だと、瞳の半分くらいが下まぶたに隠れる */
const EYE_DOWN_MAX = 0.7;
/** 2D の顔で、半目の絵に切り替える表情の名前（VRM の決まった表情にはないので、NEMU. のモデルに足してある） */
const HALF_CLOSED = "sleepy";

const EMOTIONS = ["happy", "angry", "sad", "relaxed", "surprised"] as const;
/** 場面に合わせて使う（face.ts）、NEMU. のモデルに足してある表情（ほかの VRM になければ、何もしない） */
const EXTRA_EXPRESSIONS = ["yawn", "drowsy", "squeeze", "laugh", "teary", "cat", "sparkle", "pout", "dizzy", "hyper", "heart", "blank"] as const;
/** ほおを赤くする表情の名前（NEMU. のモデルに足してある。ほかの表情に重ねられる） */
const BLUSH = "blush";
/** 笑って閉じた目を開けるとき、半目をはさむ長さ（秒）。踊りの表情は次々に替わるので、眠そうに見えないように短くする */
const EYE_EASE = 0.18;
const DANCE_EYE_EASE = 0.06;
/** 目を閉じる表情。NEMU. のモデルでは、上へ広くぼかしたほおの赤み（別の板）を自分で出すので、BLUSH を重ねない（重ねると赤みが濃くなる） */
const CLOSED_EYE_BLUSH = ["happy", "laugh", "yawn"];
/** ほおの赤みを自分で出す表情。BLUSH を重ねない */
const OWN_BLUSH = [...CLOSED_EYE_BLUSH, "hyper", "heart"];
/** 目を閉じている（ほとんど閉じている）表情。まばたきを重ねない */
const EYES_SHUT = ["happy", "laugh", "yawn", "squeeze", "drowsy"];
/** 2D の顔で、口の絵だけを替える表情（目の絵は替えないので、まばたきを重ねられる） */
const MOUTH_ONLY = "cat";
/**
 * リップシンクの口の絵（NEMU. とネルカのモデルに足してある表情）。lipA1 は「あ」の小さく開いた口、lipA2 は大きく開いた口、
 * lipN はしゃべっている途中で閉じた口。全部そろっているモデルだけ、これを使う（そろっていなければ、VRM の決まった aa〜oh）
 */
const LIP_EXPRESSIONS = ["lipN", ..."AIUEO".split("").flatMap((v) => [`lip${v}1`, `lip${v}2`])];
/** VRM の決まった口の表情（あ・い・う・え・お） */
const PRESET_MOUTH: Record<LipVowel, string> = { a: "aa", i: "ih", u: "ou", e: "ee", o: "oh" };
/** 決まった口の表情で、小さく・大きく開くときの度合い（3D の顔のモデル） */
const PRESET_OPEN = { 1: 0.45, 2: 0.9 } as const;

function lipExpression(shape: LipShape) {
  return shape.vowel === "n" ? "lipN" : `lip${shape.vowel.toUpperCase()}${shape.level}`;
}

/**
 * 表情の口（目）の絵を、別の表情（名前.mouth・名前.eyes）に分ける。names は、その場所の絵だけを替える表情で、これは分けない。2D の顔は口の絵の場所をずらして絵を替えるので、
 * 笑顔の口とリップシンクの口を同時に選ぶと、ずれが足されて別の絵が出る。分けておけば、しゃべっているあいだは
 * 目は笑顔のまま、口だけリップシンクの絵にできる。目も同じで、口は表情のまま、まばたきできる。
 * 返すのは [もとの表情, 分けた表情] の組
 */
function splitParts(em: VRMExpressionManager, names: string[], suffix: string): [string, string][] {
  const materials = new Set<THREE.Material>();
  for (const name of names) {
    for (const bind of em.getExpression(name)?.binds ?? []) {
      if (bind instanceof VRMExpressionTextureTransformBind) materials.add(bind.material);
    }
  }
  const pairs: [string, string][] = [];
  for (const expression of em.expressions) {
    if (names.includes(expression.expressionName)) continue;
    const binds = expression.binds.filter(
      (bind) => bind instanceof VRMExpressionTextureTransformBind && materials.has(bind.material),
    );
    if (binds.length === 0) continue;
    const part = new VRMExpression(`${expression.expressionName}.${suffix}`);
    part.isBinary = expression.isBinary;
    for (const bind of binds) {
      expression.deleteBind(bind);
      part.addBind(bind);
    }
    em.registerExpression(part);
    pairs.push([expression.expressionName, part.expressionName]);
  }
  return pairs;
}

/** 撫でる手（カーソル）が髪をよける太さ（半径。メートル）と、画面の奥・手前へ伸ばす長さ（メートル） */
const HAND_RADIUS = 0.045;
const HAND_DEPTH = 0.4;

/** 絵の 1 辺の上限（ピクセル）。NEMU. は画面の上で高さ 200〜900 ピクセルほどなので、これより大きくしても見た目は変わらない */
const TEXTURE_MAX = 2048;

/**
 * 大きすぎる絵を小さくする（要望35）。NEMU. のモデルには 4096 × 4096 の絵が 5 枚あり、そのままだと GPU のメモリを 500 MB 以上使って、
 * メモリの少ない PC では、ほかのアプリまで遅くなる。横長の口・目の絵（1 枚にいくつも並んでいる）は、細部が要るのでそのままにする
 */
async function shrinkTextures(vrm: VRM) {
  const sources = new Set<THREE.Texture["source"]>();
  vrm.scene.traverse((o) => {
    const material = (o as THREE.Mesh).material;
    for (const m of Array.isArray(material) ? material : material ? [material] : []) {
      const uniforms = (m as THREE.ShaderMaterial).uniforms ?? {};
      for (const v of [...Object.values(m), ...Object.values(uniforms).map((u) => u.value)]) {
        if (v instanceof THREE.Texture) sources.add(v.source);
      }
    }
  });
  for (const source of sources) {
    const image = source.data as unknown;
    if (!(image instanceof ImageBitmap) || Math.min(image.width, image.height) <= TEXTURE_MAX) continue;
    try {
      const scale = TEXTURE_MAX / Math.min(image.width, image.height);
      source.data = await createImageBitmap(image, {
        resizeWidth: Math.round(image.width * scale),
        resizeHeight: Math.round(image.height * scale),
        resizeQuality: "high",
        premultiplyAlpha: "none",
        colorSpaceConversion: "none",
      });
      source.needsUpdate = true;
      image.close();
    } catch (error) {
      // 小さくできなくても、元の絵のまま使える
      console.warn("絵を小さくできなかった", error);
    }
  }
}

/**
 * VRM を読んで、人型の体にする。url か、ドラッグ＆ドロップされたファイル。
 * armFit は、腕を体に合わせる値（arm-fit.ts）。ネムより細い体のときに渡す。
 * cloth は、コートを布として動かすか（coat-cloth.ts）。布の骨が入ったモデル（nemu-next.vrm）でだけ使う。
 * joints は、関節の動きの試作を使うか（shoulder-rhythm.ts、joint-limits.ts。設定の「関節の動き」）
 */
export async function loadVrmBody(source: string | File, armFit?: ArmFit, cloth = false, joints = false): Promise<HumanoidBody> {
  return (await loadVrmCharacter(source, Math.random, armFit, cloth, joints)).body;
}

export async function loadVrmCharacter(source: string | File, random = Math.random, armFit?: ArmFit, cloth = (globalThis as { COAT?: boolean }).COAT ?? false, joints = (globalThis as { JOINT?: boolean }).JOINT ?? false) {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf =
    typeof source === "string"
      ? await loader.loadAsync(source)
      : await loader.parseAsync(await source.arrayBuffer(), "");
  const vrm = (gltf.userData as { vrm?: VRM }).vrm;
  if (!vrm) throw new Error("VRM ではないファイルです");
  await shrinkTextures(vrm);
  // vrmModel が口の表情を分ける前に、口を開ける表情が動かすものを控えておく
  const open = [...(vrm.expressionManager?.getExpression("aa")?.binds ?? [])];
  const model = vrmModel(vrm, random, cloth, joints);
  // 体は、作るときに腕を下ろした幅を測る。その前に入れておく
  model.rig.armFit = armFit;
  const lipMaterials = new Set(open.flatMap((bind) => (bind instanceof VRMExpressionTextureTransformBind ? [bind.material] : [])));
  model.rig.mouth = open.flatMap((bind) =>
    bind instanceof VRMExpressionMorphTargetBind ? bind.primitives.map((mesh) => mouthPart(mesh, bind.index)).filter((p) => !!p) : [],
  );
  if (lipMaterials.size > 0) vrm.scene.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (mesh.isMesh && [mesh.material].flat().some((m) => lipMaterials.has(m))) model.rig.mouth = [...(model.rig.mouth ?? []), mouthPart(mesh)!];
  });
  const body = new HumanoidBody(model, random);
  // 頭の形は 0.1 秒ほどかかるので、読み込みのうちに測っておく（最初のしぐさで止まらないように）
  body.surface();
  return { vrm, body };
}

/**
 * 靴の形を測る（T ポーズ）。右の足・つま先の骨についている頂点の、前の端・後ろの端・下の端を、足首（ankle）から測る。
 * モデルごとに靴の大きさが違うので、足を床に置く計算（motion.ts の liftToe・tiptoe など）は、これを使う
 */
function measureSole(loaded: VRM, ankle: THREE.Vector3): Rig["sole"] {
  const foot = loaded.humanoid.getRawBoneNode("rightFoot");
  const toes = loaded.humanoid.getRawBoneNode("rightToes");
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  loaded.scene.traverse((node) => {
    const mesh = node as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    const mine = mesh.skeleton.bones.map((bone) => bone === foot || bone === toes);
    if (!mine.includes(true)) return;
    mesh.skeleton.update();
    const index = mesh.geometry.getAttribute("skinIndex");
    const weight = mesh.geometry.getAttribute("skinWeight");
    for (let i = 0; i < index.count; i++) {
      // いちばん強くついている骨が、足かつま先の頂点だけを見る
      let best = 0;
      for (let k = 1; k < 4; k++) if (weight.getComponent(i, k) > weight.getComponent(i, best)) best = k;
      if (!mine[index.getComponent(i, best)]) continue;
      box.expandByPoint(mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld));
    }
  });
  if (box.isEmpty()) return undefined;
  return { toe: box.max.z - ankle.z, heel: ankle.z - box.min.z, ankle: ankle.y - box.min.y };
}

function vrmModel(loaded: VRM, random: () => number, cloth: boolean, joints: boolean): HumanoidModel {
  VRMUtils.removeUnnecessaryVertices(loaded.scene);
  // 骨をまとめると番号が 255 をこえることがある。8 ビットの番号のままだと別の骨に付いてしまうので、先に 16 ビットへ広げる
  loaded.scene.traverse((o) => { const g = (o as THREE.SkinnedMesh).isSkinnedMesh ? (o as THREE.SkinnedMesh).geometry : undefined, at = g?.getAttribute("skinIndex"); if (g && at?.array instanceof Uint8Array) g.setAttribute("skinIndex", new THREE.BufferAttribute(Uint16Array.from(at.array), 4)); });
  VRMUtils.combineSkeletons(loaded.scene);
  VRMUtils.rotateVRM0(loaded); // VRM 0.x は向きが逆なので合わせる

  // T ポーズのまま測る。どのモデルも、仮の体と同じ背の高さにそろえる（動きの大きさは、この背の高さに合わせてある）
  const h = loaded.humanoid;
  loaded.scene.updateMatrixWorld(true);
  const top = new THREE.Box3().setFromObject(loaded.scene).max.y;
  const height = PLACEHOLDER_HEIGHT;
  if (Number.isFinite(top) && top > 0.2) scaleVrm(loaded, PLACEHOLDER_HEIGHT / top);
  const at = (bone: BoneName | "rightHand" | "rightFoot") => {
    const node = h.getNormalizedBoneNode(bone);
    return node ? new THREE.Vector3().setFromMatrixPosition(node.matrixWorld) : null;
  };
  // 肩の高さと、腕（上腕＋前腕＋手）の長さ。骨の位置から測る。測れなければ背の高さからの目安
  const shoulder = at("rightUpperArm");
  const hand = at("rightHand");
  const hips = at("hips");
  // もも・すねの長さ
  const hip = at("rightUpperLeg");
  const knee = at("rightLowerLeg");
  const ankle = at("rightFoot");
  const legs = hip && knee && ankle;
  const bones: Rig["bones"] = {};
  for (const name of BONES) {
    bones[name] = h.getNormalizedBoneNode(name) ?? undefined;
  }
  const rig: Rig = {
    bones,
    thigh: legs ? hip.distanceTo(knee) : height * 0.25,
    shin: legs ? knee.distanceTo(ankle) : height * 0.25,
    thighFront: legs ? Math.atan2(knee.z - hip.z, hip.y - knee.y) : 0,
    shinBack: legs ? Math.atan2(knee.z - ankle.z, knee.y - ankle.y) : 0,
    sole: ankle ? measureSole(loaded, ankle) : undefined,
    headphones: headphones(loaded.scene, bones),
    hands: measureHands(loaded, bones),
    torso: measureTorso(loaded, bones),
  };

  // 体と服の太さ（踊りの腕を、体の外に出すのに使う）。T ポーズのうちに測る
  const shape = measureBody(loaded, height, headZone(loaded, height));

  clipIris(loaded.scene);
  showEyesThroughHair(loaded.scene);
  /** コートの形を腕に合わせる。コートの形が入っていない VRM なら null */
  const coat = Coat.from(loaded);
  /** 顔が 2D の絵の切り替えでできている VRM か */
  const flatFace =
    loaded.expressionManager
      ?.getExpression("blink")
      ?.binds.some((bind) => bind instanceof VRMExpressionTextureTransformBind) ?? false;
  /** 髪や服のゆれ（spring bone）の基準。体といっしょに横へ動かした分は、ゆれに伝わらない */
  const swayCenter = new THREE.Object3D();
  for (const joint of loaded.springBoneManager?.joints ?? []) joint.center ??= swayCenter;
  /**
   * 足場（床）。腰から下がる服のゆれ（コートのすそなど）が、しゃがんだときに足場を突きぬけないよう、足場の上で受けとめる。
   * 髪など、背骨より上から下がるものには付けない（腹ばいで足場のふちから頭を出すと、髪はふちより下へ垂れる）
   */
  const floor = new VRMSpringBoneCollider(
    new VRMSpringBoneColliderShapePlane({ offset: new THREE.Vector3(), normal: new THREE.Vector3(0, 1, 0) }),
  );
  loaded.scene.add(floor);
  const hipsBone = h.getRawBoneNode("hips");
  const spineBone = h.getRawBoneNode("spine");
  const under = (bone: THREE.Object3D, top: THREE.Object3D | null) => {
    for (let o: THREE.Object3D | null = bone; o; o = o.parent) if (o === top) return true;
    return false;
  };
  /**
   * 腰かけたふちの台。上がふちの高さ、前が前の面（太ももの中ほど）にそろえて置く。
   * すそのゆれを、ふちの上の面にのせ、前の角を回して前の面（足のほう）へ垂らす。台の中へは入れない。
   * 腰かけていないあいだは、ずっと下へ沈めておく
   */
  const edgeShape = new SeatBoxShape();
  const seatEdge = new VRMSpringBoneCollider(edgeShape);
  loaded.scene.add(seatEdge);
  /** すそのゆれと、もとの性質 */
  const hem: { joint: VRMSpringBoneJoint; gravity: number; stiffness: number; drag: number }[] = [];
  for (const joint of loaded.springBoneManager?.joints ?? []) {
    if (under(joint.bone, hipsBone) && !under(joint.bone, spineBone)) {
      joint.colliderGroups = [...joint.colliderGroups, { colliders: [floor, seatEdge], name: "floor" }];
      const s = joint.settings;
      hem.push({ joint, gravity: s.gravityPower, stiffness: s.stiffness, drag: s.dragForce });
    }
  }
  // コートを布で動かす（設定の「3D モデル」で新しいモデルを選んだときだけ。cloth-choice.ts）。布にした骨は、VRM のゆれから外す
  let coatCloth: CoatCloth | null = null;
  if (cloth) {
    coatCloth = new CoatCloth(loaded, [seatEdge], joints);
    for (const joint of [...(loaded.springBoneManager?.joints ?? [])]) if (/^J_(coat|sleeve)_/.test(joint.bone.name)) loaded.springBoneManager!.deleteJoint(joint);
    hem.length = 0;
    (loaded as unknown as { coatCloth: CoatCloth }).coatCloth = coatCloth;
  }
  // 関節の動きの試作（設定の「関節の動き」で選んだときだけ）。体の骨が決まったあと、服の計算の前に、曲がる範囲、肩の順で直す
  const limits = joints ? new JointLimits(loaded) : null;
  const rhythm = joints ? new ShoulderRhythm(loaded) : null;
  const extra = joints ? RigJoints.find(loaded) : null;
  Object.assign(loaded, { limits, rhythm, extra });
  const coatShift = new THREE.Vector3();
  const edgeAt = new THREE.Vector3();
  /** ふちの角の丸みの度合い（0〜1） */
  let seatEdgeK = 0;
  const sceneScale = new THREE.Vector3();
  const floorAt = new THREE.Vector3();
  const upright = new THREE.Quaternion();
  /**
   * 撫でる手。カーソルの場所に、画面の奥から手前へ伸びる棒を置いて、頭から下がる髪・飾りのゆれ（あほ毛・前髪など）をよけさせる。
   * 撫でられていないあいだは、太さを 0 にしておく
   */
  const handShape = new VRMSpringBoneColliderShapeCapsule({
    offset: new THREE.Vector3(0, 0, -HAND_DEPTH),
    tail: new THREE.Vector3(0, 0, HAND_DEPTH),
    radius: 0,
  });
  const patHand = new VRMSpringBoneCollider(handShape);
  loaded.scene.add(patHand);
  const headBone = h.getRawBoneNode("head");
  for (const joint of loaded.springBoneManager?.joints ?? []) {
    if (under(joint.bone, headBone)) {
      joint.colliderGroups = [...joint.colliderGroups, { colliders: [patHand], name: "hand" }];
    }
  }
  const handAt = new THREE.Vector3();
  let handSize = 0;
  /** リップシンクの口の絵がそろっているか、と表情の口を分けた組（splitParts） */
  const lips = loaded.expressionManager && LIP_EXPRESSIONS.every((name) => loaded.expressionManager!.getExpression(name))
    ? LIP_EXPRESSIONS
    : null;
  const mouthParts = lips && loaded.expressionManager ? splitParts(loaded.expressionManager, lips, "mouth") : [];
  /** 表情の目を分けた組。目を開けた表情のまま、まばたきするのに使う */
  const eyeParts = flatFace ? splitParts(loaded.expressionManager!, ["blink", "blinkLeft", "blinkRight", HALF_CLOSED], "eyes") : [];
  // まばたきはこちらで決めるので、表情がまばたきを止める決まり（overrideBlink）は使わない
  for (const [base] of eyeParts) loaded.expressionManager!.getExpression(base)!.overrideBlink = "none";
  const blinker = new Blinker(random);
  const faceClock = new FaceClock();
  let lastShown: string | null = null;
  let easing = 0;
  /** 目を向けたい向きと、いまの向き（-1〜1。x は画面の右、y は上がプラス） */
  const eyeWant = { x: 0, y: 0 };
  const eyeNow = { x: 0, y: 0 };

  /** 表情とまばたき */
  const updateFace = (m: Motion) => {
    const em = loaded.expressionManager;
    if (!em) return;
    // 目の向き。ぱっと動いて止まるように、速めに追いかける。顔は画面のほうを向いているので、画面の右は顔の左
    const follow = Math.min(1, m.dt * EYE_FOLLOW);
    eyeNow.x += (eyeWant.x - eyeNow.x) * follow;
    eyeNow.y += (eyeWant.y - eyeNow.y) * follow;
    em.setValue("lookLeft", Math.max(0, eyeNow.x) * EYE_X_MAX);
    em.setValue("lookRight", Math.max(0, -eyeNow.x) * EYE_X_MAX);
    em.setValue("lookUp", Math.max(0, eyeNow.y));
    em.setValue("lookDown", Math.max(0, -eyeNow.y) * EYE_DOWN_MAX);
    // いまの場面に合う顔（face.ts）。モデルにその表情がなければ、決まった表情か、ふだんの顔にする
    const want = faceClock.update(m);
    const has = (name: string | null | undefined) => (name && em.getExpression(name) ? name : null);
    const shown = want.face && (has(want.face.expression) ?? has(want.face.fallback));
    /** 目の絵を替えている表情か（口だけ・半目は、まばたきの絵をそのまま使える） */
    const ownEyes = shown !== null && shown !== MOUTH_ONLY && shown !== HALF_CLOSED;
    // 笑顔の終わり（要望49）：笑った目の絵からふだんの目へ、ぱっと替えず、半目を一瞬はさむ
    if (shown !== lastShown) {
      if (flatFace && !ownEyes && lastShown && CLOSED_EYE_BLUSH.includes(lastShown)) easing = want.face?.mouth || m.groove ? DANCE_EYE_EASE : EYE_EASE;
      lastShown = shown;
    }
    easing = ownEyes ? 0 : Math.max(0, easing - m.dt);
    for (const name of [...EMOTIONS, ...EXTRA_EXPRESSIONS]) em.setValue(name, name === shown ? 1 : 0);
    const ownBlush = shown !== null && OWN_BLUSH.includes(shown);
    if (em.getExpression(BLUSH)) em.setValue(BLUSH, ownBlush ? 0 : want.face?.blush ?? 0);

    // 声に合わせた口（リップシンク）。しゃべっているあいだは、表情の口の代わりに出す（目は表情のまま）
    const lip = m.lip ?? want.face?.mouth ?? null;
    if (lips) {
      const mouth = lip ? lipExpression(lip) : null;
      for (const name of lips) em.setValue(name, name === mouth ? 1 : 0);
      for (const [base, part] of mouthParts) em.setValue(part, mouth ? 0 : em.getValue(base) ?? 0);
    } else {
      for (const [vowel, name] of Object.entries(PRESET_MOUTH)) {
        const on = lip && lip.vowel === vowel;
        em.setValue(name, on ? (flatFace ? 1 : PRESET_OPEN[lip.level as 1 | 2]) : 0);
      }
    }

    // 顔の向き（体の中で、首と背中が回した分）。踊り・曲に乗るあいだは、振り向きに合わせてまばたきしない
    const yaw = m.groove ? undefined : TURNING.reduce((sum, bone) => sum + (bones[bone]?.rotation.y ?? 0), 0);
    // 0（開いている）〜1（閉じている）。カーソルが顔のごく近くに入ったときの一度だけのまばたき（m.look.blink）も重ねる
    const blink = Math.max(blinker.update(m.time, m.dt, yaw), m.look?.blink ?? 0);
    // 表情で目の絵を替えているあいだは、まばたきだけ（目を閉じる度合いは使わない）
    const closed = Math.max(blink, shown && shown !== MOUTH_ONLY ? 0 : want.closed);
    if (!flatFace) {
      em.setValue("blink", closed);
      em.setValue(HALF_CLOSED, shown === HALF_CLOSED ? 1 : 0);
      return;
    }
    // 2D の顔は、開き → 半目 → 閉じ → 半目 → 開きの絵を1枚ずつ出す。2枚の絵を同時に選ぶと別の絵が出るので、
    // 目を開けた表情のまばたきは、その表情の目の絵だけを外して（eyeParts）、閉じた目の絵を出す。口とほおは表情のまま
    const k = ownEyes ? (EYES_SHUT.includes(shown) ? 0 : closed) : easing > 0 ? 0.4 : closed;
    const shut = k > 0.6;
    em.setValue("blink", shut ? 1 : 0);
    em.setValue(HALF_CLOSED, !ownEyes && !shut && (shown === HALF_CLOSED || k > 0.1) ? 1 : 0);
    for (const [base, part] of eyeParts) em.setValue(part, shut ? 0 : em.getValue(base) ?? 0);
  };

  return {
    object: loaded.scene,
    rig,
    height,
    shoulder: shoulder ? shoulder.y : height * 0.82,
    armLength: shoulder && hand ? shoulder.distanceTo(hand) * 1.15 : height * 0.38,
    shoulderX: shoulder && hips ? Math.abs(shoulder.x - hips.x) : height * 0.1,
    eyes(x, y) {
      eyeWant.x = x;
      eyeWant.y = y;
    },
    head: headZone(loaded, height),
    shape,
    crownOffset: measureCrown(loaded, bones.head),
    syncPose() {
      loaded.humanoid.update();
    },
    settle(m, dx, dy, floorY) {
      updateFace(m);
      // しゃがむ・腹ばいになるあいだは、コートを腕に合わせない（形は立った姿勢で作ってある）
      coat?.update(m.dt, m.low ? 1 - m.low.squat : 1);
      // 体が動いた分のうち、ゆれに伝えない分だけ、ゆれの基準も動かす
      const dt = m.dt;
      coatShift.set(dx - clamp(dx * SWAY, -SWAY_MAX_X * dt, SWAY_MAX_X * dt), dy - clamp(dy, -SWAY_MAX_Y * dt, SWAY_MAX_Y * dt), 0);
      swayCenter.position.add(coatShift);
      swayCenter.updateMatrixWorld();
      // 足場を、体の入れ物から見た高さ（floorY）に、水平に置く（体を回したり傾けたりしても、足場は動かない）
      const scene = loaded.scene;
      scene.updateWorldMatrix(true, false);
      // ふちに腰かけているときは、足場（ふち）の向こうまで下がらないので、すそはふちの前へ垂らす（足場を下げる）。
      // 足場があると、すそがふちの上に広がって、正面から見ると羽のように横へ出る
      // 代わりに、ふちの台（seatEdge）ですそを受けとめる
      const seat = m.sit ? SEAT_FLOOR_DOWN : 0;
      floorAt.set(0, floorY + FLOOR_ABOVE - seat, 0);
      scene.parent?.localToWorld(floorAt);
      floor.position.copy(scene.worldToLocal(floorAt));
      floor.quaternion.copy(scene.getWorldQuaternion(upright).invert());
      // ふちの台：腰かけるあいだに、下から上の面の高さまで少しずつ上げる。
      // 台の中に入っていたすそが、急に押し出されて跳ねないように
      seatEdgeK += ((m.sit ? 1 : 0) - seatEdgeK) * Math.min(1, dt * SEAT_EDGE_GROW);
      if (!m.sit && seatEdgeK < 0.01) seatEdgeK = 0;
      for (const h of hem) {
        const s = h.joint.settings;
        s.gravityPower = h.gravity + (Math.max(h.gravity, SEAT_CLOTH.gravity) - h.gravity) * seatEdgeK;
        s.stiffness = h.stiffness * (1 + (SEAT_CLOTH.stiffness - 1) * seatEdgeK);
        s.dragForce = h.drag + (Math.max(h.drag, SEAT_CLOTH.drag) - h.drag) * seatEdgeK;
      }
      {
        const s = scene.getWorldScale(sceneScale).x;
        edgeShape.radius = SEAT_EDGE_RADIUS * s;
        edgeAt.set(0, floorY + FLOOR_ABOVE - (seatEdgeK > 0 ? SEAT_RISE_FROM * (1 - seatEdgeK) : 1e4), 0);
        scene.parent?.localToWorld(edgeAt);
        edgeAt.z += (seatDepthOf(rig) + SEAT_FRONT_OUT) * s;
        seatEdge.position.copy(scene.worldToLocal(edgeAt));
        seatEdge.quaternion.copy(upright);
      }
      // 撫でる手を、カーソルの場所に置く（足もとは、アプリが体を置く入れ物から floorY の高さ）。棒は画面の奥行きの向きに保つ
      const at = m.pat?.hand;
      const holder = scene.parent?.parent;
      handSize += ((at ? m.pat!.k : 0) - handSize) * Math.min(1, dt * 12);
      handShape.radius = HAND_RADIUS * handSize;
      if (at && holder) {
        holder.getWorldPosition(handAt);
        handAt.x += at.dx;
        handAt.y += at.above + floorY;
        patHand.position.copy(scene.worldToLocal(handAt));
        patHand.quaternion.copy(upright);
      }
      // ゆれの計算は、骨の長さを前のコマの位置から測る。体を動かしたあとで位置をそろえておかないと、速く動いたときに長さがくるう
      loaded.scene.updateWorldMatrix(true, true);
      loaded.update(dt);
      // ゆれは前のコマの位置から続けて計算するので、骨が 1 コマでも NaN になると、その先の服や髪がずっと消えたままになる。
      // 壊れたゆれだけを、はじめの形からやり直す（joints は根もとが先）
      for (const joint of loaded.springBoneManager?.joints ?? []) if (Number.isNaN(joint.bone.quaternion.x)) joint.reset();
      rhythm?.reset(); extra?.reset();
      if (limits) {
        loaded.scene.updateWorldMatrix(false, true);
        limits.update();
      }
      if (rhythm) {
        loaded.scene.updateWorldMatrix(false, true);
        rhythm.update();
        if (extra) { extra.update(); loaded.scene.updateWorldMatrix(false, true); }
      }
      if (coatCloth) {
        loaded.scene.updateWorldMatrix(false, true);
        const dancing = m.groove?.dance;
        coatCloth.dancing = dancing && !dancing.stay && (m.groove?.legs ?? 0) > 0 ? { id: dancing.dance.id, at: dancing.at, k: dancing.k } : null;
        coatCloth.update(dt, coatShift, seatEdgeK, floor.getWorldPosition(floorAt).y);
      }
      rig.headphones?.place(m.headphones?.k ?? 0, !!m.headphones);
    },
    addCollider(parent, offset, tail) {
      const shape = new VRMSpringBoneColliderShapeCapsule({ offset, tail, radius: 0 });
      const collider = new VRMSpringBoneCollider(shape);
      parent.add(collider);
      for (const joint of loaded.springBoneManager?.joints ?? []) {
        joint.colliderGroups = [...joint.colliderGroups, { colliders: [collider], name: "tool" }];
      }
      return (radius) => {
        shape.radius = radius;
      };
    },
    reset() {
      loaded.scene.updateWorldMatrix(true, true);
      loaded.springBoneManager?.reset();
      coatCloth?.reset();
    },
    dispose() {
      VRMUtils.deepDispose(loaded.scene);
    },
  };
}

/**
 * 撫でられる頭の場所を測る（T ポーズ、大きさをそろえたあと）。首の上（頭の骨）から、いちばん上までを頭とみなす。
 * 頭の骨がなければ、背の高さからの目安（省く）
 */
function headZone(loaded: VRM, height: number): { y: number; r: number } | undefined {
  const head = loaded.humanoid.getNormalizedBoneNode("head");
  if (!head) return undefined;
  const neck = new THREE.Vector3().setFromMatrixPosition(head.matrixWorld).y;
  const r = (height - neck) / 2;
  return r > 0 ? { y: neck + r, r } : undefined;
}

/** 顔メッシュのいちばん高い頂点を、頭の骨から見た位置で保存する。髪やフードは測らない */
function measureCrown(loaded: VRM, head?: THREE.Object3D): THREE.Vector3 | undefined {
  if (!head) return undefined;
  const top = new THREE.Vector3(0, -Infinity, 0);
  const vertex = new THREE.Vector3();
  loaded.scene.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh || ![mesh.material].flat().some((material) => material.name === "M_Face")) return;
    const skinned = mesh as THREE.SkinnedMesh;
    if (skinned.isSkinnedMesh) skinned.skeleton.update();
    const positions = mesh.geometry.getAttribute("position");
    for (let i = 0; i < positions.count; i++) {
      mesh.getVertexPosition(i, vertex).applyMatrix4(mesh.matrixWorld);
      if (vertex.y > top.y) top.copy(vertex);
    }
  });
  return Number.isFinite(top.y) ? head.worldToLocal(top) : undefined;
}

/** VRM の大きさを変える。髪や服のゆれ（spring bone）の長さ・力は倍率が自動でかからないので、いっしょに変える */
function scaleVrm(vrm: VRM, scale: number) {
  vrm.scene.scale.multiplyScalar(scale);
  vrm.scene.updateMatrixWorld(true);
  const springs = vrm.springBoneManager;
  if (!springs) return;
  for (const { settings } of springs.joints) {
    settings.hitRadius *= scale;
    settings.stiffness *= scale;
    settings.gravityPower *= scale;
  }
  for (const { shape } of springs.colliders) {
    if ("radius" in shape && typeof shape.radius === "number") shape.radius *= scale;
  }
  springs.setInitState();
}

/**
 * 瞳を、まぶたの絵の範囲で切り抜く。2D の顔は、白目・瞳・まぶた（目のまわりの肌とまつげ。目の所だけ穴があいている）の絵を
 * 重ねてあり、目を動かすと瞳の絵がずれる。大きく動かすと、瞳がまぶたの絵の外（ほおの上など）にはみ出すので、
 * まぶたの絵の四角の中にだけ瞳を描く（ステンシル）。四角の中では、いままでどおり、まぶたの絵が瞳を隠す。
 * まぶた（名前が M_EyeCover で始まる材質）と瞳（M_Iris）のない VRM では、何もしない
 */
function clipIris(root: THREE.Object3D) {
  const covers: THREE.Mesh[] = [];
  const irises: THREE.Material[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const material of [mesh.material].flat()) {
      if (material.name.startsWith("M_EyeCover")) covers.push(mesh);
      else if (material.name === "M_Iris" && !irises.includes(material)) irises.push(material);
    }
  });
  if (!covers.length || !irises.length) return;
  for (const cover of covers) {
    // まぶたの絵と同じ四角を、色を出さずにステンシルにだけ描く。ほかのものより先に描く
    const mask = cover.clone();
    mask.material = new THREE.MeshBasicMaterial({
      colorWrite: false,
      depthWrite: false,
      stencilWrite: true,
      stencilRef: 1,
      stencilFunc: THREE.AlwaysStencilFunc,
      stencilZPass: THREE.ReplaceStencilOp,
    });
    mask.renderOrder = -1;
    cover.parent?.add(mask);
  }
  for (const iris of irises) {
    iris.stencilWrite = true;
    iris.stencilRef = 1;
    iris.stencilFunc = THREE.EqualStencilFunc;
    iris.stencilFuncMask = 1;
  }
}

/** 「髪がいちばん手前にある画素」の印に使うステンシルのビット（瞳の切り抜きは 1 のビット） */
const HAIR_BIT = 2;

/**
 * 髪ごしに、目の線（まつげ・まぶたの線・まゆ）をうっすら見せる。前髪が目にかかるキャラで、表情が髪に隠れないようにする。
 * VRM に、目の線だけを半透明で描いた板（名前が M_EyeThru で始まる材質）があるときに働く。
 * 髪（M_Hair で始まる材質）を描いた画素に印を付け、ほかの材質がその手前に描かれたら印を消す。
 * 最後に、目の線の板を、奥行きを見ずに、印の残った画素にだけ描く。手やフードが顔の前に来たときは、その上には出ない。
 * 板のない VRM でも、印を消す設定だけは入れる（ほかのキャラの髪の前に立ったとき、体の上に目の線が出ないように）
 */
function showEyesThroughHair(root: THREE.Object3D) {
  const materials = new Set<THREE.Material>();
  const plates: THREE.Mesh[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const material of [mesh.material].flat()) {
      materials.add(material);
      if (material.name.startsWith("M_EyeThru")) plates.push(mesh);
    }
  });
  for (const material of materials) {
    if (material.name.startsWith("M_EyeThru")) {
      material.depthTest = false;
      material.depthWrite = false;
      material.stencilWrite = true;
      material.stencilFunc = THREE.EqualStencilFunc;
      material.stencilRef = HAIR_BIT;
      material.stencilFuncMask = HAIR_BIT;
      material.stencilWriteMask = 0;
    } else if (material.name !== "M_Iris" && material.colorWrite) {
      // 色を出さない材質（瞳の切り抜きの印を描く板）には触らない。触ると印が付かなくなって、瞳が消える
      const hair = plates.length > 0 && material.name.startsWith("M_Hair");
      material.stencilWrite = true;
      material.stencilFunc = THREE.AlwaysStencilFunc;
      material.stencilRef = hair ? HAIR_BIT : 0;
      material.stencilWriteMask = HAIR_BIT;
      material.stencilZPass = THREE.ReplaceStencilOp;
    }
  }
  // ほかの半透明の板（renderOrder は 20 台）より後に描く
  for (const plate of plates) plate.renderOrder = 100;
}
