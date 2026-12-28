import type { Groove } from "../character";
import type { Music, SongFeel } from "../backend";
import { type Dance, type DancePart, danceRate } from "../dance/dance";
import { type GroovePart, PARTS } from "./groove-parts";
import { type Level, SongLevel } from "./song-level";
import { clamp } from "../stage";

// 曲に合わせて体を揺らす（`groove`。#204）の時間割。曲を聞いているか・テンポ・拍の位置は Rust（src-tauri/src/music/）が送ってくる。
// ここで決めるのは「いつ乗るか・どう乗るか・どれだけ乗るか」だけ。見せ方（骨の角度）はキャラの体に任せる。
//
// - 曲が鳴り始めたら、必ず乗る：一瞬「お？」と気づいてから、まず頭でうなずき、ひざ、左右の揺れの順に加わる
// - そのあとは、曲が終わるまで乗り続ける（途中で止まらない）。乗り方（うなずくだけ・左右に揺れる・全身で・体を横にゆったり揺らす・
//   腰をひねる・両腕を振る・足踏み・手拍子・ジャンプ・体全体で前後と上下に・手を前で重ねて静かに揺れる）は、
//   8 拍の区切りで、止まらずに次の乗り方へ移る。雰囲気が分からないあいだだけ、ゆっくりの曲（BPM 低め）で、体を横にゆったり揺らす乗り方を多くする
// - 動きの大きさは、曲の盛り上がり（song-level.ts）で 3 段階に分ける：静かなところは小さい乗り方、そこそこ盛り上がっているところはそれなりに大きい乗り方、
//   サビ（その曲の踊りを踊らないとき）は、いちばん大きい乗り方。顔も、盛り上がりと雰囲気に合わせる
// - とくに静かになったときは、しばらく控えめにうなずくだけにする（止まりはしない）
// - 乗り始めは拍の少し前から（タメ）、やめるときは揺れが少しずつ小さくなって収まる（フォロースルー）
// - 拍に合わせられないとき（テンポが分からない・拍がはっきりしない）は、うなずきとひざを控えめにして、体を横にゆったり揺らす
// - 覚えた踊り（dance/dance.ts）は、その曲で踊ると決めてあるときだけ踊る（フルなら鳴り始めから曲の終わりまで。サビだけ・一部だけにもできる）。
//   決めていない曲では踊らず、曲に乗るだけにする（本人の指定、2026-12-24）。
//   踊りは拍ちょうどから始め、立っている形からなめらかに移る。話しているあいだは、踊り（切り出した乗り方も）と、手を使う乗り方をやめて、軽くうなずくだけにする
// - 曲やその場面の雰囲気（流れている音から読んだもの。決定 063。使う人が貼ったコメントがあれば、そちらが先。決定 053）が分かっていれば、合う乗り方だけから選び、大きさも少し変える。
//   場面が変わったら、次の 8 拍の区切りで乗り方を選び直す
// 時間の単位は、書いていなければ秒。拍は、体を揺らすテンポでの拍の数

/**
 * 体を揺らすテンポの範囲（BPM）。速い曲は半分の速さ、遅い曲は倍の速さで揺れる（人もそうする）。
 * 150 くらいの曲（future bass など）は、半分にせず毎拍ちゃんとノる
 */
const TEMPO_MAX = 165;
const TEMPO_MIN = 56;
/** これより遅い曲は、ゆっくりの曲とみなす（曲そのもののテンポで。半分の速さで揺れる速い曲は、ゆっくりではない） */
const SLOW_BPM = 96;
/** テンポが分からないときのテンポ */
const FREE_BPM = 92;
/** これより拍がはっきりしていれば、拍に合わせる */
const LOCK = 0.15;
/** 拍の位置を、送られてきた拍へ寄せる速さ。急に寄せると動きがかくっとするので、少しずつ */
const PULL = 2.5;
/** テンポを、送られてきたテンポへ寄せる速さ */
const TEMPO_FOLLOW = 2;
/**
 * 曲にノっている途中で、急に速く・遅くならないようにする（踊りは、曲の決まった所に合わせるので、この決まりを使わない）。
 * - PULL_MOST：拍の位置を寄せるときの、速さの変わり方の上限（テンポに対する割合）。半拍ずれていると、上限なしでは一瞬 1.6 倍の速さになる
 * - SAME_TEMPO：これより近ければ、同じテンポの測り方のぶれとみなす（割合）
 * - HOLD：STEADY 秒より長く同じテンポでノっていた曲で、別のテンポが送られてきても、これだけ続くまでは今のテンポのまま進む（音の細かい所の数え間違いが多いので）
 * - SHIFT_MOST：揺れているあいだに、テンポを変える速さの上限（1 秒あたり、テンポに対する割合）。鳴り始めや曲の切りかわりでも、これより急には変えない
 */
const PULL_MOST = 0.1;
const SAME_TEMPO = 0.08;
const STEADY = 15;
const HOLD = 8;
const SHIFT_MOST = 0.15;
/** 決めた踊りのサビの、これより手前からは、拍の位置に急いで合わせる（拍） */
const NEAR_CHORUS = 16;
/** 送られてこなくなったら、曲が止まったとみなすまで（アプリの中の不具合で止まったときのため） */
const STALE = 1.5;
/** 体の動きが音より遅れて見えないよう、少し先の拍を見る（拍の数） */
const AHEAD = 0.04;
/** 鳴り始めに気づく長さ */
const NOTICE: [number, number] = [0.5, 0.8];
/** 鳴り始めに必ず乗る長さ（拍） */
const INTRO_BEATS: [number, number] = [16, 28];
/** 1 つの乗り方を続ける長さ（拍。8 拍の区切りにそろえる）と、曲が静かなときに控えめにうなずくだけにする長さ */
const GROOVE_BEATS: [number, number] = [16, 48];
/** サビでは、いろいろな乗り方を見せる（同じ乗り方を続けすぎない） */
const CHORUS_BEATS: [number, number] = [16, 24];
const BAR = 8;
/** ジャンプは疲れて見えるので、長くは続けない（拍） */
const JUMP_BEATS = 16;
const QUIET: [number, number] = [4, 10];
/** ほとんど鳴っていないとみなす大きさ（ここ十数秒の平均の何倍か）。ここまで静かなときだけ、待機の動きに場所をゆずる */
const CALM = 0.6;
/** 「サビだけ」で踊り始める大きさと、踊り続ける大きさ。サビが続くと平均のほうが追いつくので、続けるほうは低くする（サビが終わると 1 より下がる） */
const CHORUS = 1.1;
const CHORUS_KEEP = 0.95;
/** サビの始まりが分かっている曲で、何秒前から踊りに移り始めるか（src-tauri/src/dances.rs の CHORUS_LEAD と合わせる）と、踊りの終わりの何拍前から抜け始めるか */
const CHORUS_LEAD = 1;
const CHORUS_OUT = 1;
/** 残りがこの拍数より短いサビには、途中から入らない */
const CHORUS_LEAST = 4;
/** 踊りの拍が、曲の何秒目かから出した拍と、これより多くずれたら（拍）、合わせ直す。曲を早送りした・次のサビに入ったとき。テンポの測り違いの分は、進んだ拍に比べて許す */
const CHORUS_SLIP = 1;
const CHORUS_DRIFT = 0.015;
/** とくに静かなときに控えめにする、1 秒あたりの見込み */
const CALM_CHANCE = 0.12;
/** 乗り始め・やめるときに、大きさが変わる速さ（1 拍あたり）。ほかの動きが始まったときは、すぐやめる */
const EASE_IN = 0.9;
const EASE_OUT = 0.55;
const EASE_AWAY = 6;
/** 決めてある踊りがある曲の、鳴り始めの長さ（拍） */
const DANCE_INTRO = 4;
/** 「一部だけ」の曲で、次の乗り方に踊りを選ぶ割合 */
const DANCE_CHANCE = 0.4;
/** 踊りに入る・抜ける速さ（1 拍あたり） */
const DANCE_IN = 0.6;
const DANCE_OUT = 0.8;
/** 踊りの終わりをこの割合（1 回りの長さ = 1）だけ過ぎてから抜けるときも、終わりまで踊ったとみなす */
const END_LATE = 0.02;
/** 1 回りの終わりの形とみなす所（終わりからの拍。ちょうど終わりは、次の回りのはじめになる） */
const LAST = 1e-3;
/** 拍が分からなくなっても、この秒数までは踊り続ける */
const DANCE_HOLD = 5;

type Phase = "off" | "notice" | "intro" | "groove" | "quiet";

/**
 * 乗り方。うなずき・ひざ・左右の揺れ・横にゆったり揺れる・腰をひねる・両腕を振る・足踏みの度合い（0〜1）。
 * 手拍子（clap）から手を前で重ねて静かに（lull）までは、手で作った。腰をひねる・両腕を振る・足踏みは、人の動きの記録から周期と振れ幅を取った（characters/groove-pose.ts）
 */
interface Style {
  nod: number;
  bounce: number;
  sway: number;
  drift: number;
  twist: number;
  swing: number;
  march: number;
  clap: number;
  jump: number;
  rock: number;
  lull: number;
  snap: number;
  akimbo: number;
  heart: number;
  /** 手を使う乗り方に付いている体の動きを、どれだけ使うか（0〜1）。ほかの体の動きと組み合わせるときは小さくする */
  own: number;
  /** 右手と左手で、別の乗り方をする（右手で指を鳴らし、左手は腰） */
  split: number;
  dance: Dance | null;
  /** 踊りの振り付けから切り出した乗り方（groove-parts.ts） */
  part: GroovePart | null;
  /**
   * 合うテンションの幅（20〜100。曲の盛り上がりの高さ × 100。song-level.ts）。実際の 3D モデルで測った動きの速さをもとに決めた（決定 069）。
   * サビのほかは 20〜66、1 番のサビは 80、2 番は 88、3 番めから先は 96
   */
  tension: readonly [number, number];
}
const style = (parts: Partial<Style>): Style => ({ nod: 0, bounce: 0, sway: 0, drift: 0, twist: 0, swing: 0, march: 0, clap: 0, jump: 0, rock: 0, lull: 0, snap: 0, akimbo: 0, heart: 0, own: 1, split: 0, dance: null, part: null, tension: [20, 100], ...parts });

/** 今ある乗り方を組み合わせた乗り方（本人の希望、2026-12-26：新しい形を作るより、場所・大きさを変える・組み合わせる） */
export interface GrooveMix {
  name: string;
  style: Style;
  /** 選ばれやすさ（ふつうの曲・ゆっくりの曲） */
  usual: number;
  slow: number;
}
const mix = (name: string, usual: number, slow: number, parts: Partial<Style>): GrooveMix => ({ name, usual, slow, style: style(parts) });
/** 増やすときは、ここに 1 行足す。体の動き（sway〜march）と、手の動き（clap〜heart）を 1 つずつ選び、own で手のほうに付いている体の動きを弱める */
export const MIXES: readonly GrooveMix[] = [
  mix("足踏みしながら手拍子", 1, 0, { nod: 0.4, march: 0.9, clap: 1, own: 0.25, tension: [60, 88] }),
  mix("足踏みしながら指を鳴らす", 0.8, 0, { nod: 0.5, march: 0.9, snap: 1, own: 0.25, tension: [46, 74] }),
  mix("腰をひねりながら手拍子", 0.8, 0, { nod: 0.4, bounce: 0.4, twist: 0.9, clap: 1, own: 0.15, tension: [52, 82] }),
  mix("ゆったり揺れながら手拍子", 0, 1, { nod: 0.3, bounce: 0.25, drift: 1, clap: 1, own: 0.1, tension: [50, 80] }),
  mix("ゆったり揺れながら指を鳴らす", 0.3, 1, { nod: 0.35, bounce: 0.2, drift: 1, snap: 1, own: 0.15, tension: [40, 70] }),
  mix("腰に手を当てて、腰をひねる", 0.8, 0, { nod: 0.4, bounce: 0.35, twist: 0.8, akimbo: 1, own: 0.15, tension: [20, 42] }),
  mix("腰に手を当てて、左右に揺れる", 0.8, 0.3, { nod: 0.6, bounce: 0.4, sway: 1, akimbo: 1, own: 0.1, tension: [42, 78] }),
  mix("腰に手を当てて、全身で", 1, 0, { nod: 0.9, bounce: 0.9, sway: 0.7, akimbo: 1, own: 0.3, tension: [76, 100] }),
  mix("片手は腰に、もう片方で指を鳴らす", 1, 0.3, { nod: 0.6, snap: 1, akimbo: 1, split: 1, own: 0.6, tension: [56, 84] }),
  mix("片手を胸に当てて、小さく左右に", 0, 1, { nod: 0.3, bounce: 0.1, sway: 0.6, heart: 1, own: 0.2, tension: [22, 48] }),
  mix("片手を胸に当てて、ゆったり", 0, 1, { nod: 0.2, bounce: 0.2, drift: 1, heart: 1, own: 0.3, tension: [44, 76] }),
  mix("手を前で重ねて、ゆったり大きく", 0, 1, { nod: 0.15, bounce: 0.2, drift: 0.9, lull: 1, own: 0.35, tension: [44, 74] }),
  // テンションの足りない段に足したもの（本人の希望、2026-12-26：どの高さにも、合う動きがあるように）
  mix("腰に手を当てて、小さくうなずく", 1.5, 0.5, { nod: 1, bounce: 0.2, akimbo: 1, own: 0.25, tension: [20, 40] }),
  mix("その場で小さく足踏み", 1.2, 0.3, { nod: 0.4, march: 0.55, tension: [20, 48] }),
  mix("片手を胸に当てて、小さくうなずく", 0.5, 1, { nod: 0.8, bounce: 0.2, sway: 0.25, heart: 1, own: 0.2, tension: [20, 40] }),
  mix("腰に手を当てて、横にゆったり", 0.8, 1, { nod: 0.3, drift: 0.8, akimbo: 1, own: 0.1, tension: [24, 52] }),
  mix("小さくジャンプ", 1.5, 0, { nod: 0.3, jump: 0.5, tension: [76, 92] }),
  mix("両腕を大きく振る", 1.5, 0.5, { nod: 0.5, bounce: 0.7, swing: 1.35, tension: [64, 90] }),
  mix("大きく足踏みしながら手拍子", 1.5, 0, { nod: 0.5, bounce: 0.4, march: 1.08, clap: 1, own: 0.4, tension: [80, 100] }),
  mix("体全体で前後と上下に乗りながら、手拍子", 2, 1, { nod: 0.35, rock: 1, clap: 1, own: 0.3, tension: [90, 100] }),
  mix("ジャンプしながら手拍子", 3, 0, { nod: 0.2, jump: 1, clap: 1, own: 0.2, tension: [92, 100] }),
  mix("大きく横にゆったり、ひざも使って", 0, 2, { nod: 0.4, bounce: 1, drift: 1, tension: [70, 94] }),
  mix("片手を胸に当てて、大きく左右に", 0, 1.5, { nod: 0.3, bounce: 0.7, sway: 0.85, heart: 1, own: 0.1, tension: [74, 100] }),
  mix("手を前で重ねて、大きく左右に", 0, 1, { nod: 0.25, bounce: 0.7, sway: 0.8, lull: 1, own: 0.1, tension: [74, 100] }),
];
/** 見本で、組み合わせた乗り方を順に全部出すテンポと秒数（1 つ 8 拍。はじめに、鳴り始めの分を足す） */
export const MIXES_BPM = 112;
export const MIXES_SECONDS = Math.ceil(((MIXES.length + 1) * BAR * 60) / MIXES_BPM);
/** 手を動かす場所（体の左がプラス・上がプラス。characters/arm-reach.ts の長さ）と、大きさ（何倍か）。8 拍の区切りで、同じ乗り方のまま替える */
const PLACES: Record<"clap" | "snap", readonly { x: number; up: number }[]> = {
  clap: [{ x: 0, up: 0 }, { x: 0.24, up: 0.04 }, { x: -0.24, up: 0.04 }, { x: 0, up: -0.2 }, { x: 0.24, up: 0.28 }, { x: -0.24, up: 0.28 }],
  snap: [{ x: 0, up: 0 }, { x: 0.2, up: 0 }, { x: -0.2, up: 0 }, { x: 0, up: 0.28 }],
};
/** 盛り上がりごとの、8 拍ごとに替わる大きさ（何倍か）。サビがいちばん大きく見えるよう、サビでは小さくしすぎず、そこそこのところでは大きくしすぎない */
const GROWS = [[1, 0.75, 1.08], [1, 0.75, 1.08], [1, 0.97, 1.04]] as const;

/** 踊りから切り出した乗り方に足す、うなずき */
const PART_NOD = 0.35;
/** 踊りから切り出した乗り方を、元のテンポの何倍まで速くしてよいか */
const PART_HURRY = 1.15;
/**
 * 乗り方の候補と、選ばれやすさ（ふつうの曲・ゆっくりの曲）。tension は、どのテンションで出すか。どの高さにも、合う乗り方が 3 つ以上あるようにする（tests/groove.test.mjs で確かめる）
 */
const STYLES: [Style, number, number][] = [
  [style({ nod: 1, bounce: 0.25, sway: 0.15, tension: [20, 38] }), 3, 1], // うなずくだけ
  [style({ nod: 0.5, bounce: 0.2, sway: 0.6, tension: [22, 46] }), 2, 1], // 小さく左右に揺れる
  [style({ nod: 0.35, bounce: 0.1, drift: 1, tension: [24, 55] }), 2, 4], // 体を横にゆったり揺らす
  [style({ nod: 0.1, lull: 1, tension: [20, 50] }), 0, 1], // 体の前で手を重ねて、目を閉じて静かに左右へ
  [style({ nod: 0.4, bounce: 0.3, drift: 1, tension: [40, 68] }), 0, 3], // ゆっくりの曲で、ひざも使って横にゆったり
  [style({ nod: 0.3, bounce: 0.2, sway: 0.7, tension: [38, 74] }), 0, 2], // やわらかく左右に揺れる
  [style({ nod: 1, bounce: 0.75, tension: [28, 56] }), 1, 0], // 頭を大きく振る
  [style({ nod: 1, akimbo: 1, tension: [45, 70] }), 1, 0], // 腰に手を当てて、頭と足先で
  [style({ nod: 0.6, snap: 1, tension: [60, 86] }), 1.5, 0.5], // 指を鳴らす
  [style({ nod: 0.55, bounce: 0.35, sway: 1, tension: [45, 78] }), 3, 2], // 左右に揺れる
  [style({ nod: 0.4, bounce: 0.45, twist: 1, tension: [30, 58] }), 2, 0], // 腰をひねる
  [style({ nod: 0.5, bounce: 0.4, swing: 1, tension: [42, 72] }), 2, 1], // 腰を左右に出して、両腕を振る
  [style({ nod: 0.6, bounce: 0.3, march: 1, tension: [42, 72] }), 2, 0.5], // その場で足踏み
  [style({ nod: 0.45, clap: 1, tension: [70, 96] }), 2.5, 1], // 手拍子
  [style({ nod: 0.85, bounce: 1, sway: 0.75, tension: [76, 100] }), 2, 1], // 全身で
  [style({ nod: 0.6, bounce: 0.8, sway: 1, tension: [74, 100] }), 1, 3], // ひざを大きく使って、左右に
  [style({ nod: 0.25, jump: 1, tension: [86, 100] }), 2, 0], // 拍ごとにジャンプ
  [style({ nod: 0.4, rock: 1, tension: [82, 100] }), 2, 0.5], // 体全体で、前後と上下に
  [style({ nod: 0.1, heart: 1, tension: [36, 62] }), 0, 1.5], // 片手を胸に当てて、顔を上げてゆっくり左右に
  [style({ nod: 0.35, bounce: 0.55, drift: 1, tension: [48, 76] }), 0, 1.5], // ひざを大きく使って、横にゆったり
  ...MIXES.map((m): [Style, number, number] => [m.style, m.usual, m.slow]),
  ...PARTS.map((part): [Style, number, number] => [style({ nod: PART_NOD, part, tension: [40, 72] }), part.usual, part.slow]), // 踊りの振り付けの一部
];
/** 雰囲気に合う乗り方か */
const SUITS: Record<SongFeel, (s: Style) => boolean> = {
  bouncy: (s) => s.part?.feels.includes("bouncy") || s.sway >= 0.9 || s.twist + s.swing + s.march + s.jump > 0 || (s.clap > 0 && s.drift === 0),
  gentle: (s) => s.part?.feels.includes("gentle") || s.drift + s.lull + s.heart > 0 || (s.sway >= 0.6 && s.bounce <= 0.2),
  sad: (s) => s.part?.feels.includes("sad") || (s.lull + s.drift + s.heart > 0 && s.clap + s.snap === 0),
  intense: (s) => s.part?.feels.includes("intense") || (s.nod >= 0.85 && s.akimbo === 0) || s.march + s.jump + s.rock > 0,
  cool: (s) => s.part?.feels.includes("cool") || s.nod >= 0.85 || s.march + s.rock + s.snap + s.akimbo > 0,
};
/** 乗っている途中で、合う幅からこれだけ外れたら、次の区切りで選び直す（少しの上がり下がりで替えない） */
const TENSION_SLACK = 4;
/** 合う幅の端で、選ばれやすさをどれだけ下げるか（0〜1） */
const EDGE = 0.6;
/** 雰囲気に合う乗り方の、いちばん小さい選ばれやすさ */
const SUIT_LEAST = 1;
/** 見本で見せるときの高さ（合う幅のまん中）と、段階 */
const sampleHeight = (s: Style) => (s.tension[0] + s.tension[1]) / 200;
const sampleLevel = (s: Style): Level => (sampleHeight(s) >= 0.75 ? 2 : sampleHeight(s) >= 0.4 ? 1 : 0);
/** 高さ（0〜1）から、動きの大きさ・左右の揺れの大きさ・手を使う乗り方の大きさ（0〜1）を決める。[いちばん低い高さ, いちばん高い高さ] のあいだを、まっすぐつなぐ */
const HEIGHTS = [0.3, 0.96] as const;
const SIZES = [0.7, 1.1] as const;
/** サビのほかの場面の、いちばん大きい動き */
const OTHER_MOST = 0.95;
/** 左右の揺れだけに掛ける大きさ（何倍か）。サビの前から左右に大きく揺れると、激しすぎて見える（本人の講評、2026-12-26） */
const SWAY_SIZES = [0.55, 1] as const;
/** 曲の中の手拍子が聞こえるときに、手拍子の選ばれやすさを何倍にするか */
const CLAP_ALONG = 2;
/** 反対の拍で打っていると分かってから、これだけ続いたら合わせ直す（拍）。合わせ直すときに、1 拍でずらす量（拍） */
const CLAP_WRONG = 6;
const CLAP_SHIFT = 0.25;
/** 雰囲気ごとの、乗る大きさ（何倍か）。踊りには使わない */
const FEEL_SIZE: Record<SongFeel, number> = { bouncy: 1, gentle: 0.8, sad: 0.75, intense: 1.1, cool: 1 };
const INTRO = style({ nod: 0.9, bounce: 0.5, sway: 0.5 });
/** ゆっくりの曲の鳴り始めと、テンポがまだ分からないとき */
const INTRO_SLOW = style({ nod: 0.4, bounce: 0.15, drift: 1 });
/** 曲が静かなとき：控えめにうなずく */
const FAINT = style({ nod: 0.3, bounce: 0.1 });
const STILL = style({});
/**
 * 乗っているあいだの顔（characters/face.ts の表情。null は、ふだんの顔）。盛り上がりと、その場面の雰囲気（分からなければ usual）で決める。
 * その場面に入ったら、いちばん左の顔から。そのあとは FACE_BEATS 拍ごとに、ほかの顔へ替える（1 つだけなら替えない）。半目の顔（relaxed・sleepy。ジト目に見える）は使わない（本人、2026-12-26）。覚えた踊りのあいだは出さない（踊りの表情がある）
 */
const FACES: readonly Record<SongFeel | "usual", readonly (string | null)[]>[] = [
  { usual: [null, "cat"], bouncy: ["cat", null], gentle: ["cat", null], sad: [null], intense: [null, "cat"], cool: [null, "cat"] },
  { usual: ["cat", "happy", null], bouncy: ["happy", "cat"], gentle: ["cat", null], sad: [null], intense: ["cat", "sparkle"], cool: ["cat", null] },
  { usual: ["sparkle", "happy", "laugh"], bouncy: ["laugh", "sparkle", "happy"], gentle: ["cat", "happy"], sad: [null], intense: ["sparkle", "laugh", "squeeze"], cool: ["cat", "sparkle"] },
];
/** 顔を替えるまでの長さ（拍。盛り上がりごと）。場面が変わったときは、次の 4 拍の区切りで替える。切りかえすぎると落ち着かない（本人の感想、2026-12-25） */
const FACE_BEATS = [32, 16, 16] as const;
const HALF_BAR = 4;
/** これより速い曲の手拍子は、2 拍に 1 回にする（BPM）。毎拍だと、手だけが忙しく見える */
const CLAP_HALF = 132;
/** これより速い曲の、静かに揺れる動きは、1 往復を 8 拍にする（BPM）。4 拍だと、せわしなく見える */
const LONG_HALF = 104;
/** 話しているあいだ、踊りや手を大きく使う乗り方の代わりにする乗り方 */
const LISTENING = style({ nod: 0.4, bounce: 0.15 });

const between = ([a, b]: [number, number]) => a + Math.random() * (b - a);
const smooth = (x: number) => {
  const u = clamp(x, 0, 1);
  return u * u * (3 - 2 * u);
};
/** 差を、-period/2〜period/2 にする */
const wrap = (d: number, period: number) => d - period * Math.round(d / period);

/** 見本で、それだけを見せられる乗り方の名前 */
export type GrooveKind = "twist" | "swing" | "march" | "clap" | "jump" | "rock" | "lull" | "snap" | "akimbo" | "heart";

/**
 * ネムが会話の中で決めた、いまの曲での乗り方（dance-choice.ts。決定 093）。曲の設定（054）より強い。
 * dance：覚えている踊りを、いますぐ、曲の終わりまで踊る。groove：踊らずに曲に乗る。still：乗りもしない
 */
export type SongChoice = "dance" | "groove" | "still";

/** 曲にどれだけ乗るか（heed.ts。決定 094）。still：乗らない。faint：控えめにうなずくだけ。full：いつものように乗る */
export type Ride = "still" | "faint" | "full";

export class GrooveClock {
  /** ネムが、いまの曲をどうするか決めていれば、それ。決めていなければ null（曲の設定のとおり） */
  choice: SongChoice | null = null;
  /** ネムが気づいて選んだ、乗る強さ。null は、必ず乗る（前のまま）。会話の中で決めたこと（choice）と、曲に決めた踊りがあれば、そちらが勝つ */
  get ride(): Ride | null {
    return this.chosenRide;
  }
  set ride(how: Ride | null) {
    const was = this.held;
    this.chosenRide = how;
    // 流れている途中で乗ることにした：鳴り始めと同じに、気づいてから乗る
    if (was && !this.held && this.phase !== "off") this.notice();
  }
  private chosenRide: Ride | null = null;
  /** 選んだ強さを使うか（見本・会話で決めたこと・曲に決めた踊りがあれば、使わない） */
  private get rideNow(): Ride | null {
    return this.only || this.trial || this.choice !== null || this.assigned ? null : this.chosenRide;
  }
  /** 選んで、乗らないでいる */
  private get held(): boolean {
    return this.rideNow === "still";
  }
  /** 見本（「動きを見る」・検証画面）：鳴り始めを短くして、この乗り方だけをする。mixes は、組み合わせた乗り方を順に全部 */
  only: GrooveKind | Dance | GroovePart | GrooveMix | "mixes" | null = null;
  /** サビだけ・一部だけで踊る見本のとき、その踊り（曲に決めてある踊りの代わり） */
  trial: Dance | null = null;
  /** 曲が鳴り始めた（待機の動きをやめるのに使う） */
  onSongStart?: () => void;

  private music: Music | null = null;
  private heardAt = 0;
  private song = 0;
  private round: number | undefined;
  private phase: Phase = "off";
  /** いまの段階の残り（notice・rest は秒、intro・groove は拍） */
  private left = 0;
  /** intro・groove を始めてからの拍 */
  private into = 0;
  /** 拍の始まりを待ってから乗り始める */
  private waitBeat = false;
  private style: Style = STILL;
  private time = 0;
  private beat = 0;
  private tempo = FREE_BPM;
  /** 最後に届いたテンポ（体を揺らす速さにそろえたもの。tempo はこれに少しずつ寄る）と、拍のずれ */
  private heardTempo = 0;
  private beatOff = 0;
  /** 同じテンポでノっている長さ・別のテンポが送られ続けている長さ（秒） */
  private steadyFor = 0;
  private otherFor = 0;
  /** 最後に使った、送られてきたテンポと、体を揺らすテンポにするための倍率 */
  private lastBpm = 0;
  private lastScale = 1;
  private chorusDance: Dance | null = null;
  private chorusRate = 1;
  /** いまの踊りを、音の大きさでなく、サビの始まりの時刻で始めた */
  private byClock = false;
  private energy = 1;
  /** 曲の盛り上がり */
  private readonly songLevel = new SongLevel();
  private level: Level = 0;
  private levelSize: number = SIZES[0];
  private swaySize: number = SWAY_SIZES[0];
  private big = 0;
  /** 顔と、それを決めた場面・替えた拍 */
  private face: string | null = null;
  private faceFor = "";
  private faceAt = 0;
  /** 「一部だけ」の曲で、次に踊るかを決める拍。盛り上がりで乗り方を早めに替えても、踊る回数が増えないようにする */
  private danceTurn = -Infinity;
  private nod = 0;
  private bounce = 0;
  private sway = 0;
  private drift = 0;
  private twist = 0;
  private swing = 0;
  private march = 0;
  private clap = 0;
  private jump = 0;
  private rock = 0;
  private lull = 0;
  private snap = 0;
  private akimbo = 0;
  private heart = 0;
  private own = 1;
  private split = 0;
  /** 手を動かす場所・大きさ（いまと、向かっている先）と、見本で順に替えた回数 */
  private place = { x: 0, up: 0 };
  private placeTo = { x: 0, up: 0 };
  private grow = 1;
  private growTo = 1;
  private varied = 0;
  /** 手拍子を何拍に 1 回打つか。打っていないあいだに決める */
  private clapEvery: 1 | 2 = 1;
  /** 2 拍に 1 回打つとき、偶数・奇数のどちらの拍で打つか。曲の中の手拍子が聞こえていれば、それに合わせる */
  private clapOn = 1;
  /** 曲の中の手拍子が、打っているのと反対の拍で聞こえ続けている長さ（拍） */
  private clapOff = 0;
  /** 静かに揺れる動きの、1 往復の拍。揺れていないあいだに決める */
  private long: 4 | 8 = 4;
  private noticeT = -1;
  /** いまの場面の雰囲気と、それに合わせた大きさ */
  private feel: SongFeel | null = null;
  /** はっきり分けられないときの、もう 1 つの雰囲気。乗り方は、どちらかに合えばよい */
  private near: SongFeel | null = null;
  private feelSize = 1;
  /** 覚えた踊り */
  private dances: readonly Dance[] = [];
  /** いま体に出している踊り（part は、踊りから切り出した乗り方か）と、その度合い・始めた拍・1 拍に進める踊りの拍 */
  /** until は、抜けはじめたときの、1 回りの終わり（拍）。upper は、上半身だけで踊るか（踊り始めに決め、途中で替えない） */
  private dancing: { dance: Dance; from: number; rate: number; part: boolean; upper: boolean; until: number | null } | null = null;
  private danceK = 0;
  /** 最後に拍が分かっていた時刻 */
  private lockedAt = -Infinity;

  /** 曲が流れていて、乗るつもりでいる（ほかの動きが終わるのを待っているときも） */
  get wants(): boolean {
    return this.choice !== "still" && !this.held && (this.phase === "notice" || this.phase === "intro" || this.phase === "groove");
  }

  /** 控えめにうなずいているだけで、待機の動きに場所をゆずれる（曲が静かなとき） */
  get yields(): boolean {
    return this.choice !== "still" && !this.held && this.phase === "quiet";
  }

  /** 覚えた踊りを入れかえる。いま踊っているものがなくなったら、別の乗り方へ移る */
  setDances(dances: readonly Dance[]) {
    // 同じ踊りは、前のものを使い続ける（名前や曲を変えただけで、踊りが途中で切りかわらないように）
    this.dances = dances.map((next) => {
      const before = this.dances.find((d) => d.id === next.id);
      return before ? Object.assign(before, { name: next.name, songs: next.songs }) : next;
    });
    const now = this.style.dance;
    if (now && now !== this.only && !this.dances.includes(now)) [this.left, this.uncut] = [0, null];
  }

  /** 踊っているか（移る途中も）。踊りから切り出した乗り方は、「曲にノル」なので入れない */
  get inDance(): boolean {
    return this.danceShown && !this.dancing?.part;
  }

  private get danceShown(): boolean {
    return this.danceK > 0.02;
  }

  /** 曲のどこで踊る踊り方か（フル・サビだけ・一部だけ。試すときの踊りはフル）。踊っていなければ null */
  get dancePart(): DancePart | null {
    const now = this.dancing?.dance;
    if (!this.inDance || !now) return null;
    return now === this.full || now === this.only ? "full" : (this.music?.part ?? null);
  }

  /** この曲で踊ると決めてある踊り */
  private get assigned(): Dance | null {
    if (this.trial) return this.trial;
    return this.choice === "groove" || this.choice === "still" ? null : this.find(this.music?.dance);
  }

  /** 覚えている踊りを、id で探す */
  find(id: string | null | undefined): Dance | null {
    return (id && this.dances.find((d) => d.id === id)) || null;
  }

  /** この曲を、始まりから終わりまで踊ると決めてある踊り（ネムが踊ると決めたら、サビだけ・一部だけの曲でも） */
  private get full(): Dance | null {
    return this.music?.part && this.choice !== "dance" ? null : this.assigned;
  }

  /** サビの始まりが分かっている曲で、踊りの何拍めを踊るところか（始まる前は負）。分からない曲では null */
  private get chorusAt(): number | null {
    const { music, assigned } = this;
    if (!assigned || this.only || music?.part !== "hype" || typeof music.chorus !== "number" || this.heardTempo <= 0) return null;
    // 音で聞き分けた時刻は、踊りを覚えた動画と同じ録音のものなので、踊りの元のテンポで拍に直す（曲のテンポの測り違いに引きずられない）
    const perMinute = music.chorusHeard ? assigned.bpm : this.heardTempo * this.chorusRate;
    const at = ((music.chorus + this.time - this.heardAt) * perMinute) / 60;
    // ネムが踊ると決めた曲では、サビのほかでも踊る。サビでだけ、サビの頭に合わせる
    if (this.choice === "dance" && (at < (-CHORUS_LEAD * this.heardTempo * this.chorusRate) / 60 || at >= assigned.beats - CHORUS_OUT)) return null;
    return at;
  }

  /** サビの始まりが分かっている曲で、いま踊るところか。踊り始めるのは、テンポと拍が落ち着いていて、残りが短すぎないときだけ */
  private get inChorus(): boolean {
    const at = this.chorusAt;
    if (at === null || at < (-CHORUS_LEAD * this.heardTempo * this.chorusRate) / 60) return false;
    const end = this.assigned!.beats - CHORUS_OUT;
    if (this.style.dance === this.assigned) return at < end;
    return at < end - CHORUS_LEAST && Math.abs(this.tempo / this.heardTempo - 1) < 0.03 && Math.abs(this.beatOff) < 0.2;
  }

  /** 踊っている（移る途中も）か、決めた踊りのサビがもうすぐか */
  private get nearDance(): boolean {
    const at = this.chorusAt;
    return this.style.dance !== null || this.inDance || this.full !== null || (at !== null && at > -NEAR_CHORUS && at < this.assigned!.beats);
  }

  /** 決めた踊りを 1 拍に何拍進めるか。境目のテンポで行ったり来たりしないよう、大きく外れるまで選び直さない */
  private updateChorusRate() {
    const dance = this.assigned;
    if (!dance || this.heardTempo <= 0) return;
    const speed = (this.heardTempo * this.chorusRate) / dance.bpm;
    if (dance !== this.chorusDance || speed > 1.6 || speed < 0.6) this.chorusRate = danceRate(dance, this.heardTempo);
    this.chorusDance = dance;
  }

  /** いまの拍の数（体を揺らすテンポで。整数のところで拍ちょうど） */
  get beatNow(): number {
    return this.beat;
  }

  /** いま体が揺れているか */
  get moving(): boolean {
    return Math.max(this.nod, this.bounce, this.sway, this.drift, this.twist, this.swing, this.march, this.clap, this.jump, this.rock, this.lull, this.snap, this.akimbo, this.heart, this.danceK) > 0.02 || this.noticeT >= 0;
  }

  /** 手を決めた場所へ動かす乗り方をしているか（移る途中も） */
  get usesHands(): boolean {
    return Math.max(this.clap, this.jump, this.rock, this.lull, this.snap, this.akimbo, this.heart) > 0.02 || (this.danceShown && !!this.dancing?.part);
  }

  /** 拍ごとに跳んでいるか（移る途中も） */
  get hopping(): boolean {
    return this.jump > 0.05;
  }

  /** ゆっくりの曲か。雰囲気が分かっていれば、それで決める（速い曲のテンポを、半分に測ることがあるので）。テンポも分からないあいだは、体を揺らすテンポで見る */
  private get slow(): boolean {
    if (this.feel) return this.feel === "gentle" || this.feel === "sad";
    const m = this.music;
    return (m && m.bpm > 0 ? m.bpm : this.tempo) < SLOW_BPM;
  }

  /** 体を揺らすテンポ（BPM） */
  get bpm(): number {
    return this.tempo;
  }

  /** Rust から届いた曲の様子 */
  setMusic(music: Music) {
    // 同じ曲でも、語りや広告で止まったあとは、また乗り始める
    if (music.playing && (music.song !== this.song || !this.music?.playing)) {
      const again = music.round === undefined ? music.song === this.song : music.round === this.round;
      this.song = music.song;
      // 曲に決めた踊りがあるかは、新しい曲のほうで見る
      this.music = music;
      this.startSong(again);
    } else if (music.playing && music.round !== this.round) this.songLevel.start();
    if (music.playing) this.round = music.round;
    if (!music.playing) this.stopSong();
    const feel = music.feel ?? null;
    this.near = music.near ?? null;
    if (feel !== this.feel) {
      this.feel = feel;
      // 場面が変わった。合わない乗り方をしていたら、次の区切りで選び直す（踊っているときは続ける）
      if (feel && this.phase === "groove" && !this.style.dance && !suited(feel, this.near)(this.style)) [this.left, this.uncut] = [Math.min(this.left, BAR - (((this.beat % BAR) + BAR) % BAR)), null];
    }
    this.music = music;
    this.heardAt = this.time;
  }

  /** again は、同じ曲が途中で止まって、また鳴り始めたとき */
  private startSong(again: boolean) {
    this.heardTempo = 0;
    this.steadyFor = 0;
    this.otherFor = 0;
    this.placeTo = { x: 0, up: 0 };
    this.growTo = 1;
    this.songLevel.start(again);
    this.danceTurn = -Infinity;
    this.level = this.songLevel.level;
    this.notice();
  }

  /** 「お？」と気づいて、これから乗る。乗らないでいるあいだは、段階だけ進める */
  private notice() {
    this.phase = "notice";
    this.left = between(NOTICE);
    if (this.held) return;
    this.noticeT = 0;
    this.onSongStart?.();
  }

  private stopSong() {
    this.phase = "off";
    this.music = null;
  }

  /**
   * 1 コマ進める。allowed は、いま揺れてよいか（ほかの動きをしているあいだは揺れない）。free は、踊ってよいか（話しているあいだは踊らない）。
   * 揺れていなければ null
   */
  update(dt: number, allowed: boolean, free = true): Groove | null {
    this.time += dt;
    const m = this.music;
    if (m && this.time - this.heardAt > STALE) this.stopSong();
    const locked = !!m && m.bpm > 0 && m.confidence >= LOCK;
    // テンポ：体を揺らすのに合う速さにそろえる（倍・半分）
    let scale = 1;
    /** 送られてきたテンポを使わず、今のテンポのまま進むか */
    let hold = false;
    // 踊ると決めてある曲では、曲の決まった所に合わせるほうを先にする
    const settled = !this.assigned && !this.style.dance;
    if (locked) this.lockedAt = this.time;
    if (locked) {
      scale = m.bpm > TEMPO_MAX ? 0.5 : m.bpm < TEMPO_MIN ? 2 : 1;
      if (settled && this.heardTempo > 0) {
        const close = (k: number) => Math.abs((m.bpm * k) / this.heardTempo - 1) <= SAME_TEMPO && m.bpm * k > TEMPO_MIN * 0.94 && m.bpm * k < TEMPO_MAX * 1.06;
        // 境目のテンポで、倍・半分を行ったり来たりしない。しばらくノっていた曲で倍・半分に数え直されただけなら、今の速さのまま揺れる
        // （近い倍率を選ぶのではなく、ほぼ同じ速さになるときだけ。3 分の 2 に数え直されたときに、違う速さを選んでしまうので）
        if (this.steadyFor >= STEADY) scale = [0.5, 1, 2].find(close) ?? scale;
        else if (Math.abs(m.bpm / this.lastBpm - 1) <= SAME_TEMPO && close(this.lastScale)) scale = this.lastScale;
        const other = !close(scale);
        this.otherFor = other ? this.otherFor + dt : 0;
        hold = other && this.steadyFor >= STEADY && this.otherFor < HOLD;
        if (other && !hold) this.steadyFor = 0;
      } else this.otherFor = 0;
      if (!hold) {
        this.lastBpm = m.bpm;
        this.lastScale = scale;
        this.heardTempo = m.bpm * scale;
        this.steadyFor += dt;
        const most = settled && this.moving ? dt * SHIFT_MOST * this.tempo : Infinity;
        this.tempo += clamp((this.heardTempo - this.tempo) * Math.min(1, dt * TEMPO_FOLLOW), -most, most);
      }
    }
    const beatBefore = this.beat;
    this.beat += (dt * this.tempo) / 60;
    if (locked && !hold) {
      // 送られてきた拍の位置（送られてから進んだ分も足す）に、少しずつ寄せる。半分の速さで揺れるときは、近いほうの拍にそろえる
      const heard = m.phase + ((this.time - this.heardAt) * m.bpm) / 60 + AHEAD / scale;
      const step = Math.min(scale, 1);
      this.beatOff = wrap(heard * scale - this.beat, step);
      // テンポを変えている途中は、寄せる向きが何度も入れかわるので、だいたいそろってから寄せる
      const shifting = settled && this.moving && Math.abs(this.tempo / this.heardTempo - 1) > SAME_TEMPO;
      const pull = shifting ? 0 : this.beatOff * Math.min(1, dt * PULL);
      const most = !this.nearDance && this.moving && !this.waitBeat ? (dt * this.tempo * PULL_MOST) / 60 : Infinity;
      this.beat += clamp(pull, -most, most);
    }
    if (m) this.energy += (m.energy - this.energy) * Math.min(1, dt);
    const beats = this.beat - beatBefore;
    if (m) this.updateLevel(dt, m.energy);
    // サビの始まりが分かっている曲では、そこで踊り始め、1 回り踊ったら曲に乗るへ戻る
    this.updateChorusRate();
    const chorusAt = this.chorusAt;
    if (this.phase !== "off" && this.phase !== "notice" && chorusAt !== null) {
      if (this.inChorus) {
        // 何秒目かが途中で分からなくなっても終わるように、残りの拍を入れておく
        const left = (this.assigned!.beats - CHORUS_OUT - chorusAt) / this.chorusRate;
        if (this.style.dance !== this.assigned) this.begin("groove", style({ dance: this.assigned }), left, false, true);
        else this.left = left;
      } else if (this.style.dance) this.left = 0;
    }
    const crossed = (at: number) => Math.floor(beatBefore - at) !== Math.floor(this.beat - at);

    switch (this.phase) {
      case "notice":
        this.left -= dt;
        if (this.left <= 0) this.begin("intro", INTRO, this.only ? 4 : this.full ? DANCE_INTRO : between(INTRO_BEATS));
        break;
      case "intro":
      case "groove":
        if (!this.waitBeat) {
          this.into += beats;
          this.left -= beats;
        }
        // 踊ると決めてある曲だと、あとから分かった（曲名は遅れて届く）・設定で選ばれた
        if (this.full && this.style.dance !== this.full && !this.only) this.left = Math.min(this.left, DANCE_INTRO);
        // 「サビだけ」の曲は、盛り上がってきたら、いまの乗り方を切り上げて踊る
        if (this.phase === "groove" && this.music?.part === "hype" && this.chorusAt === null && this.assigned && !this.style.dance && !this.only && this.energy > CHORUS && this.into >= BAR) this.left = 0;
        // 踊っている途中で、この曲から外された・別の踊りに替えられたら、早めに切り上げる
        if (this.style.dance && !this.only && this.style.dance !== this.assigned) this.left = Math.min(this.left, DANCE_INTRO);
        // 曲が静かになったら、しばらく控えめにうなずくだけにする
        if (this.phase === "groove" && !this.style.dance && !this.only && this.level === 0 && this.energy < CALM && Math.random() < dt * CALM_CHANCE) this.quiet();
        // 止まらずに、次の乗り方へ移る
        else if (this.left <= 0) this.next(false);
        break;
      case "quiet":
        this.left -= dt;
        if (this.level > 0 || (this.choice === "dance" && this.full)) this.left = 0;
        if (this.left <= 0) this.next(false);
        break;
      case "off":
        break;
    }
    // 乗り始めは、拍の少し前（タメ）から
    if (this.waitBeat && crossed(-0.35)) this.waitBeat = false;

    // 鳴り始めの乗り方は、テンポが分かってから決める（分かるまでは、横にゆったり揺れる）
    if (this.phase === "intro") this.style = locked && !this.slow ? INTRO : INTRO_SLOW;
    const on = this.phase !== "off" && this.phase !== "notice" && !this.waitBeat && allowed && this.choice !== "still" && !this.held;
    const chosen = !on ? STILL : this.rideNow === "faint" ? FAINT : this.style;
    const s = !free && (chosen.dance || chosen.part || chosen.clap + chosen.jump + chosen.lull + chosen.snap + chosen.akimbo + chosen.heart > 0) ? LISTENING : chosen;
    // 拍に合わせられないときは、うなずきとひざを控えめに
    const sure = locked ? 1 : 0.4;
    this.feelSize += ((this.feel ? FEEL_SIZE[this.feel] : 1) - this.feelSize) * Math.min(1, dt);
    const level = this.only ? sampleLevel(this.style) : this.level;
    const height = this.only ? sampleHeight(this.style) : this.songLevel.height;
    const high = clamp((height - HEIGHTS[0]) / (HEIGHTS[1] - HEIGHTS[0]), 0, 1);
    // 急に変わるか、だんだん変わるかは、高さのほうで決めてある（song-level.ts）。ここでは、角を丸めるだけ
    const follow = Math.min(1, dt * 4);
    this.levelSize += (SIZES[0] + (SIZES[1] - SIZES[0]) * high - this.levelSize) * follow;
    this.swaySize += (SWAY_SIZES[0] + (SWAY_SIZES[1] - SWAY_SIZES[0]) * high - this.swaySize) * follow;
    this.big += (high - this.big) * follow;
    if (this.phase === "groove" && Math.floor(beatBefore / BAR) !== Math.floor(this.beat / BAR)) this.vary();
    // サビは、順番で決めた大きさを越えない（越えると、どのサビも同じ大きさになる）。ほかの場面は、1 番のサビを越えない
    const most = this.only ? SIZES[1] : level === 2 ? this.levelSize : OTHER_MOST;
    const loud = clamp(this.levelSize * this.feelSize * this.grow, 0.5, most * Math.min(1, this.feelSize));
    // 鳴り始めは、頭から入り、ひざ・左右の揺れがあとから加わる
    const layer = this.phase === "intro" ? this.into : Infinity;
    // 拍に合わせられないときは、拍で揺れる代わりに、横にゆったり揺れる
    const sway = locked ? s.sway : 0;
    const drift = locked ? s.drift : Math.min(1, Math.max(s.drift, s.sway, s.twist, s.swing, s.march, s.clap, s.jump, s.rock, s.lull, s.snap, s.akimbo, s.heart, (s.dance || s.part) && !this.danceShown ? 1 : 0));
    const whole = locked ? loud * smooth((layer - 3) / 3) : 0;
    // 手を決めた場所へ持っていく乗り方は、途中で止めると形がくずれる。大きさは big で変える
    const shape = locked ? smooth((layer - 3) / 3) : 0;
    const want = {
      nod: s.nod * loud * (locked ? 1 : 0.6),
      bounce: s.bounce * loud * sure * smooth((layer - 1.5) / 2),
      sway: sway * loud * this.swaySize * smooth((layer - 3) / 3),
      drift: drift * loud * smooth((layer - 1) / 3),
      twist: s.twist * whole,
      swing: s.swing * whole,
      march: s.march * whole,
      clap: s.clap * shape,
      jump: s.jump * shape,
      rock: s.rock * shape,
      lull: s.lull * shape,
      snap: s.snap * shape,
      akimbo: s.akimbo * shape,
      heart: s.heart * shape,
    };
    const perBeat = (this.tempo / 60) * dt;
    const ease = (now: number, target: number, speed = 1) =>
      now +
      (target - now) *
        Math.min(1, target > now ? perBeat * EASE_IN * speed : allowed ? perBeat * EASE_OUT * speed : dt * EASE_AWAY);
    this.nod = ease(this.nod, want.nod);
    this.bounce = ease(this.bounce, want.bounce);
    this.sway = ease(this.sway, want.sway);
    this.twist = ease(this.twist, want.twist);
    this.swing = ease(this.swing, want.swing);
    this.march = ease(this.march, want.march);
    // 手を使っていないあいだに変わるものは、すぐ替える
    const settle = Math.min(1, perBeat * 0.7);
    const hands = Math.max(this.clap, this.snap, this.akimbo, this.heart, this.lull);
    if (chosen !== STILL) {
      this.own += (s.own * (s.clap > 0 ? this.swaySize : 1) - this.own) * (hands < 0.02 ? 1 : settle);
      this.split += (s.split - this.split) * (Math.max(this.snap, this.akimbo) < 0.02 ? 1 : settle);
    }
    this.place.x += (this.placeTo.x - this.place.x) * settle;
    this.place.up += (this.placeTo.up - this.place.up) * settle;
    this.grow += (this.growTo - this.grow) * settle;
    if (want.clap > 0 && this.clap < 0.02) {
      const heard = this.heardClap;
      this.clapEvery = heard !== null || this.tempo > CLAP_HALF || s.drift > 0 ? 2 : 1;
      this.clapOn = heard ?? 1;
      this.clapOff = 0;
    } else this.matchClap(perBeat);
    this.clap = ease(this.clap, want.clap);
    this.jump = ease(this.jump, want.jump);
    this.rock = ease(this.rock, want.rock);
    if (want.lull + want.heart > 0 && Math.max(this.lull, this.heart) < 0.02) this.long = this.tempo > LONG_HALF && !s.drift ? 8 : 4;
    this.lull = ease(this.lull, want.lull, want.lull > this.lull ? 0.6 : 1);
    this.heart = ease(this.heart, want.heart, want.heart > this.heart ? 0.6 : 1);
    this.snap = ease(this.snap, want.snap);
    this.akimbo = ease(this.akimbo, want.akimbo, want.akimbo > this.akimbo ? 0.6 : 1);
    // 横にゆったり揺れるのは、入りも収まりもゆっくり
    this.drift = ease(this.drift, want.drift, 0.6);
    if (this.noticeT >= 0) {
      this.noticeT += dt;
      if (this.noticeT > 1.4 || !allowed) this.noticeT = -1;
    }
    this.updateDance(s.dance ?? s.part?.dance ?? null, s.part !== null, perBeat, dt, allowed);
    const notice = this.noticeT >= 0 ? Math.sin(Math.PI * smooth(this.noticeT / 1.4)) : 0;
    this.updateFace(on && free, beatBefore);
    if (!this.moving) return null;
    return {
      beat: this.beat,
      bpm: this.tempo,
      nod: this.nod,
      bounce: this.bounce,
      sway: this.sway,
      drift: this.drift,
      twist: this.twist,
      swing: this.swing,
      march: this.march,
      clap: this.clap,
      jump: this.jump,
      rock: this.rock,
      lull: this.lull,
      snap: this.snap,
      akimbo: this.akimbo,
      heart: this.heart,
      own: this.own,
      split: this.split,
      place: { ...this.place },
      grow: this.grow,
      clapEvery: this.clapEvery,
      clapOn: this.clapOn,
      long: this.long,
      big: this.big,
      dance: this.dancing && this.danceShown ? { stay: this.dancing.part, dance: this.dancing.dance, k: smooth(this.danceK), at: this.danceAt, ...(this.dancing.upper && { upper: true }) } : null,
      notice,
      face: this.face,
      legs: 1,
    };
  }

  /** 曲の中の手拍子が、偶数・奇数のどちらの拍で鳴っているか。聞こえない・倍や半分の速さで揺れているときは null */
  private get heardClap(): 0 | 1 | null {
    const m = this.music;
    if (!m || m.claps == null || this.lastScale !== 1) return null;
    const at = this.beat - m.claps - ((this.time - this.heardAt) * m.bpm) / 60;
    return Math.round(at) % 2 === 0 ? 0 : 1;
  }

  /** 打っているあいだに、曲の中の手拍子が反対の拍だと分かったら、数拍かけて少しずつずらして合わせる */
  private matchClap(beats: number) {
    const on = Math.round(this.clapOn);
    if (this.clapOn !== on) {
      const next = this.clapOn + beats * CLAP_SHIFT;
      this.clapOn = next >= Math.ceil(this.clapOn) ? Math.ceil(this.clapOn) % 2 : next;
      return;
    }
    const heard = this.clapEvery === 2 ? this.heardClap : null;
    if (heard === null) return;
    this.clapOff = heard === on ? 0 : this.clapOff + beats;
    if (this.clapOff < CLAP_WRONG) return;
    this.clapOff = 0;
    this.clapOn += beats * CLAP_SHIFT;
  }

  /** テンションが外れて早く替えることにしたときの、もとの終わりの拍。区切りまでに合うところへ戻ったら、そこまで続ける */
  private uncut: number | null = null;

  /** 曲の盛り上がりを見て、いまの乗り方が合わなくなったら、次の区切りで選び直す（曲が急に変わったときは、早めに） */
  private updateLevel(dt: number, energy: number) {
    const before = this.level;
    this.level = this.songLevel.update(dt, energy, this.feel, this.music ?? {});
    if (this.only || this.style.dance || this.waitBeat) return;
    if ((this.phase === "groove" && !fitsTension(this.style, this.songLevel.aim, TENSION_SLACK)) || (this.level !== before && this.phase === "intro" && this.into >= BAR)) {
      // 覚えている曲の区切りでは、区切りにいちばん近い拍で替える
      const grid = this.songLevel.turn ? 1 : this.songLevel.sudden || this.level > before ? HALF_BAR : BAR;
      if (this.phase === "groove") this.uncut ??= this.beat + this.left;
      this.left = Math.min(this.left, grid - (((this.beat % grid) + grid) % grid));
    } else if (this.uncut !== null) {
      this.left = Math.max(this.left, this.uncut - this.beat);
      this.uncut = null;
    }
  }

  /** 顔を決める。替えるのは拍の区切りだけ。話しているあいだは出さない（話す顔にまかせる） */
  private updateFace(on: boolean, beatBefore: number) {
    if (!on || this.inDance) {
      this.face = null;
      this.faceFor = "";
      return;
    }
    if (Math.floor(beatBefore / HALF_BAR) === Math.floor(this.beat / HALF_BAR)) return;
    const level = this.only ? sampleLevel(this.style) : this.level;
    const scene = `${level}${this.feel}`;
    const faces = FACES[level]![this.feel ?? "usual"];
    const held = this.beat - this.faceAt;
    if (scene !== this.faceFor && (this.faceFor === "" || held > HALF_BAR - 0.5)) this.face = faces[0]!;
    else if (scene === this.faceFor && held > FACE_BEATS[level] - 0.5) {
      const others = faces.filter((f) => f !== this.face);
      if (others.length > 0) this.face = others[Math.floor(Math.random() * others.length)]!;
    } else return;
    this.faceFor = scene;
    this.faceAt = this.beat;
  }

  /** 踊りの何拍めか。骨ごとの動きのある踊りは、はじめのコマまでは、その形で待つ（終わりの形を混ぜない）。終わりまで踊って抜けるあいだは、終わりの形のままにする */
  private get danceAt(): number {
    const { dance, from, rate, until } = this.dancing!;
    const at = (this.beat - from) * rate;
    if (!dance.take) return at;
    return Math.max(dance.take.first, until !== null ? Math.min(at, until - LAST) : at);
  }

  /** 踊りの度合いを進める。別の踊りへは、いまの踊りから抜けてから移る。拍が分からないあいだは始めない */
  private updateDance(want: Dance | null, part: boolean, perBeat: number, dt: number, allowed: boolean) {
    const sure = this.time - this.lockedAt < DANCE_HOLD;
    // サビの始まりが分かっている曲では、サビの頭が踊りのはじめの拍になるようにする
    const at = part || want !== this.assigned ? null : this.chorusAt;
    if (want && sure && this.dancing?.dance !== want && !this.danceShown) {
      // 拍ちょうどが、踊りのはじめの拍になるように始める
      let rate = at === null ? danceRate(want, this.tempo) : this.chorusRate;
      // 「曲にノル」はどのテンポの曲でも出るので、元の振り付けより急がせない（半分の速さで乗る）
      if (part && this.tempo * rate > want.bpm * PART_HURRY) rate /= 2;
      // サビのどこかを音で聞き分けた曲では、拍に丸めず、聞き分けたとおりに合わせる
      const snap = (v: number) => (this.music?.chorusHeard ? v : Math.round(v));
      this.dancing = { dance: want, from: at === null ? Math.round(this.beat) : snap(this.beat * Math.max(1, rate) - at / Math.min(1, rate)) / Math.max(1, rate), rate, part, upper: !part && at !== null && !!this.music?.upper && (!!want.upper || !want.take), until: null };
    }
    const now = this.dancing;
    const apart = at === null || !now ? 0 : (this.beat - now.from) * now.rate - at;
    const off = now ? apart - Math.round(apart / now.dance.beats) * now.dance.beats : 0;
    const slipped = !!now && Math.abs(off) > CHORUS_SLIP + Math.max(0, at ?? 0) * CHORUS_DRIFT;
    // 音で聞き分けているあいだは、聞き分けた所へ少しずつ寄せる（踊っている途中で聞き分けられたとき・曲のテンポを測り違えているとき。大きくずれていれば、下で合わせ直す）
    if (now && at !== null && !slipped && this.music?.chorusHeard) now.from += (off / now.rate) * Math.min(1, dt * PULL);
    const on = want !== null && sure && now?.dance === want && !slipped;
    // 抜けはじめたら、いまの 1 回りの終わりを覚えておく（終わりを少し過ぎてから抜けるときは、その終わり）
    if (now && on) now.until = null;
    else if (now) now.until ??= Math.max(1, Math.ceil(((this.beat - now.from) * now.rate) / now.dance.beats - END_LATE)) * now.dance.beats;
    const step = on ? perBeat * DANCE_IN : allowed ? perBeat * DANCE_OUT : dt * EASE_AWAY * 0.6;
    this.danceK = clamp(this.danceK + (on ? step : -step), 0, 1);
    if (this.danceK <= 0 && !on) this.dancing = null;
  }

  /** 同じ乗り方のまま、手の場所と大きさを替える。見本では順に、ふだんは気まぐれに（替えないこともある） */
  private vary() {
    const places = this.style.clap > 0 ? PLACES.clap : this.style.snap > 0 && !this.style.split ? PLACES.snap : null;
    const turn = <T>(all: readonly T[]) => all[this.only ? this.varied % all.length : Math.floor(Math.random() * all.length)]!;
    this.placeTo = places ? turn(places) : { x: 0, up: 0 };
    this.growTo = turn(GROWS[this.level]);
    this.varied++;
  }

  /** wait は、拍の始まりを待ってから乗り始めるか（鳴り始め）。乗り方を変えるだけのときは、待たずに少しずつ移る */
  private begin(phase: "intro" | "groove", style: Style, beats: number, wait = true, byClock = false) {
    this.byClock = byClock;
    this.phase = phase;
    this.style = style;
    this.left = beats;
    this.uncut = null;
    this.into = 0;
    this.waitBeat = wait;
  }

  /** 次の乗り方へ。いまと違う乗り方を選び、8 拍の区切りで変わるように長さを決める */
  private next(wait: boolean) {
    // 区切りまでの残りを足して、次に変わるのも区切りのところにする
    const toBar = BAR - (((this.beat % BAR) + BAR) % BAR);
    const rest = toBar < BAR / 2 ? toBar : toBar - BAR;
    // 見本：踊りから切り出した乗り方を 1 つだけ
    const part = this.only && typeof this.only === "object" && "feels" in this.only ? this.only : null;
    if (part) {
      this.begin("groove", style({ nod: PART_NOD, part }), BAR + rest, wait);
      return;
    }
    const only = this.only;
    // 見本：組み合わせた乗り方を 8 拍ずつ順に、または 1 つだけ
    const mixed = only === "mixes" ? MIXES[(MIXES.findIndex((m) => m.style === this.style) + 1) % MIXES.length]! : only && typeof only === "object" && "style" in only ? only : null;
    if (mixed) {
      this.begin("groove", mixed.style, BAR + rest, wait);
      return;
    }
    const dance = only && typeof only === "object" ? (only as Dance) : this.pickDance();
    if (dance) {
      // フルの踊り・見本は続けて踊る。ほかは、1 回りして（短い踊りはくり返して）から次の乗り方へ
      const turns = Math.max(1, Math.round(GROOVE_BEATS[1] / 2 / dance.beats));
      this.begin("groove", style({ dance }), (dance.beats * turns) / danceRate(dance, this.tempo) + rest, wait);
      return;
    }
    let usual = BAR * Math.max(2, Math.round(between(this.level === 2 ? CHORUS_BEATS : GROOVE_BEATS) / BAR));
    if (this.music?.part === "some") usual = Math.min(usual, Math.max(BAR, BAR * Math.round((this.danceTurn - this.beat) / BAR)));
    const kind = only as GrooveKind | null;
    const next = (kind && STYLES.find((e) => e[0][kind] === 1)?.[0]) || pick(this.style, { height: this.songLevel.aim, slow: this.slow, feel: this.feel, near: this.near, claps: this.heardClap !== null });
    this.begin("groove", next, (next.jump > 0 ? Math.min(usual, JUMP_BEATS) : usual) + rest, wait);
  }

  /** 次に踊る踊り。踊るのは、この曲に決めてあるときだけ（覚えていない曲では踊らない）。サビだけなら盛り上がっているあいだ、一部だけならところどころ。踊らないなら null */
  private pickDance(): Dance | null {
    if (this.only) return null;
    if (this.choice === "dance") return this.full;
    if (this.chorusAt !== null) return this.inChorus ? this.assigned : null;
    if (this.music?.part === "hype") return this.energy > (this.style.dance && !this.byClock ? CHORUS_KEEP : CHORUS) ? this.assigned : null;
    if (this.music?.part === "some") {
      if (!this.style.dance && this.beat < this.danceTurn - 1) return null;
      this.danceTurn = this.beat + BAR * Math.max(2, Math.round(between(GROOVE_BEATS) / BAR));
      return !this.style.dance && (this.trial || Math.random() < DANCE_CHANCE) ? this.assigned : null;
    }
    return this.full;
  }

  private quiet() {
    this.phase = "quiet";
    this.left = between(QUIET);
    this.style = FAINT;
    this.waitBeat = false;
  }
}

/** 雰囲気（どちらとも言えるときは、2 つのどちらか）に合う乗り方か。悲しい曲では、もう片方が何でも、手をたたいたり指を鳴らしたりしない */
const suited = (feel: SongFeel, near: SongFeel | null) => (s: Style) => !!(SUITS[feel](s) || (near && SUITS[near](s))) && !(feel === "sad" && s.clap + s.snap > 0);

/** このテンションに合う乗り方か（height は 0〜1） */
const fitsTension = (s: Style, height: number, slack = 0) => height * 100 >= s.tension[0] - slack && height * 100 <= s.tension[1] + slack;

export interface Scene {
  /** テンション（0〜1） */
  height: number;
  slow: boolean;
  feel: SongFeel | null;
  near: SongFeel | null;
  /** 曲の中の手拍子が聞こえるか */
  claps: boolean;
}

/** いまのテンションに合う乗り方と、選ばれやすさ。ゆっくりの曲では、横にゆったり揺れる乗り方が選ばれやすい。雰囲気が分かっていれば、合うものだけにする（1 つもなければ、テンションのほうを先にする） */
export function choices({ height, slow, feel, near, claps }: Scene): [Style, number][] {
  const fits = STYLES.filter(([s]) => fitsTension(s, height));
  const suits = feel ? fits.filter(([s]) => suited(feel, near)(s)) : [];
  return (suits.length > 0 ? suits : fits)
    .map(([s, usual, unhurried]): [Style, number] => {
      const weight = (slow ? unhurried : usual) * (claps && s.clap > 0 ? CLAP_ALONG : 1);
      // 合う幅のまん中に近いほど、選ばれやすい
      const [low, high] = s.tension;
      const off = Math.abs(height * 200 - low - high) / (high - low);
      return [s, (suits.length > 0 ? Math.max(weight, SUIT_LEAST) : weight) * (1 - off * EDGE)];
    })
    .filter(([, weight]) => weight > 0);
}

/** 次の乗り方を選ぶ。いまの乗り方（not）は、ほかに合うものがあれば選ばない */
function pick(not: Style, scene: Scene): Style {
  const all = choices(scene);
  const others = all.filter(([s]) => s !== not);
  const from = others.length > 0 ? others : all;
  let r = Math.random() * from.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [s, weight] of from) {
    r -= weight;
    if (r <= 0) return s;
  }
  return from[0]?.[0] ?? STYLES[0]![0];
}
