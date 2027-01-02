// 設定の「見せるもの」（see.ts）の、名前と文だけの部分。中身は src-tauri/src/see/
export type Kind = "video" | "others" | "titles" | "screen" | "voice" | "work" | "touch" | "pc" | "own" | "song" | "around" | "tone" | "camera" | "face";
export type Why = "asked" | "wanted" | "talked";
export type Seen = { seen: "show" | "talking" | "hidden"; why?: string };
export type View = {
  on: Kind[];
  ready: Kind[];
  /** 「ちょっと見ないで」が終わる時刻（1970 年からの秒）。止めていなければ null */
  pausedUntil: number | null;
  apps: string[];
  unknown: string[];
  sent: { at: number; kind: Kind; why: Why; took?: [number, number] }[];
  /** いまの頭脳では中身を見せられないわけ。見せられるなら null */
  brain: string | null;
  /** いま、通話の相手の声を聞いているか */
  listening: boolean;
};

/** 「ほかの人の声・通話」をオンにする前に読む文 */
export const AGREE = "相手のことばが、文字になって外の AI の会社へ送られます。相手に了解を取ってから使ってください";

/** いま通話していそうなところ */
export interface Caller {
  key: string;
  name: string;
}

export function callersText(callers: Caller[]): string {
  return callers.length === 0
    ? "いま聞ける通話が見つかりません。相手の声が聞こえているときに、もう一度探してください"
    : "聞くのは、選んだ通話だけです。通話が終わるか、しばらく音がないと、オフに戻ります";
}

type Text = { label: string; note: string; leaks?: string };

/** 中身を渡すもの。道具を持たず、会話を残さない、1 回だけの呼び出しに渡す */
export const CONTENTS: [Kind, Text][] = [
  ["screen", { label: "画面", note: "いま使っているウィンドウの画像 1 枚。ファイルには残しません。", leaks: "ページの中の DM の小窓、重なって出た通知、配信のコメント、ファイルに書いたパスワードは、写ることがあります。" }],
  ["titles", { label: "アプリやタブの題名", note: "いま使っているものと、そのすぐ前のもの。", leaks: "題名やファイルの名前に入っている人の名前は、そのまま渡ります。" }],
  ["video", { label: "動画の話し声", note: "直近 2 分を、この PC の中で文字にしたことば。拡張をつないだ Chrome で YouTube などの動画のサイトを再生していて、通話中でなく、シークレットウィンドウもないと分かるときだけ、Chrome の音だけを聞きます。音はメモリにだけ置き、送りません。", leaks: "動画の中で話している人のことばは、名前や番号もそのまま渡ります。" }],
  ["others", { label: "ほかの人の声・通話", note: "直近 2 分を、この PC の中で文字にした、通話の相手のことば。Discord や LINE などのアプリか、Chrome で開いた会議のページの音だけを聞きます。通話が終わるか、「ちょっと見ないで」で止めると、オフに戻ります。渡すのは、「通話の相手なんて言ってた？」とたずねたときと、「見せる」を押したときだけです。音はメモリにだけ置き、送りません。そばにいる人の声は聞きません。", leaks: "通話アプリで流れたほかの音声や、相手の後ろにいる人の声も、文字になることがあります。同じアプリですぐ次の通話を始めると、続きとみて聞きます。" }],
];
CONTENTS.push(["camera", { label: "カメラ", note: "チャットの「カメラで見せる」を押すか、「カメラで見て」と頼むと、この PC のカメラの映りを出します。「撮って見せる」を押した 1 枚だけを、外の AI の会社へ送ります。写真はファイルに残さず、チャットの記録にも残しません。カメラは、映りを出しているあいだだけ開きます。", leaks: "後ろにいる人や、部屋の中の物も、そのまま写ります。撮る前に、映りを確かめてください。" }]);
/** 決まった形の短い情報。いつもの頭脳に渡す */
export const SIGNS: [Kind, Text][] = [
  ["face", { label: "表情と顔の向き（カメラ）", note: "オンのあいだ PC のカメラを開き、この PC の中で顔の動きを読みます。映像は残さず、送りません。「口角が上がった」「うなずいた」「横を向いた」のような短いことばだけを、話しかけたときに外の AI の会社へ送ります。気持ちは決めつけません。通話中は閉じます。", leaks: "暗い部屋や横向き、眼鏡などで、読み違えることがあります。2 人以上の顔が映ると読むのをやめますが、映った 1 人があなたかどうかは見分けません。" }],
  ["voice", { label: "あなたの笑い・歌", note: "登録した声が、笑っている・歌っているとはっきり分かったときだけ、短い文で伝えます。声は送りません。気持ちの名前は付けません。「声の聞き分け」で「声の調子に、表情と話し方を合わせる」をオンにし、見分けるモデルを用意すると使えます。返事が少し遅くなることがあります。" }],
  ["tone", { label: "声の高さや速さの違い（試し）", note: "登録した声が、ふだんより高い・低い・大きい・小さい・速い・ゆっくりとはっきり分かったときだけ、聞こえ方だけを短い文で伝えます。数字も気持ちの名前も付けず、声は送りません。「声の聞き分け」で「声の調子に、表情と話し方を合わせる」をオンにすると使えます。返事が少し遅くなることがあります。" }],
  ["around", { label: "時刻と、通話中・まわりの様子", note: "いまの時刻、通話中か、まわりで人の声がするかを、変わったときだけ伝えます。相手の声やことば、アプリの名前は渡しません。" }],
  ["work", { label: "打っている・離れている", note: "始まりと長さ、アプリの種類。どのキーかは読みません。" }],
  ["touch", { label: "なでる・つかむ・クリック", note: "種類と回数、長さ、場所。" }],
  ["pc", { label: "PC の様子", note: "音量、空き容量、電池。" }],
  ["own", { label: "ネムが自分で気づいた好み・習慣", note: "いまは、聞かれたときだけ渡しています。オンにすると、聞かれなくても渡します。" }],
  ["song", { label: "曲の名前", note: "ネムが曲を気にしたときは、いまの 1 曲の名前と歌手を、曲のことをたずねたときは、いまの曲と最近の曲を渡します。はじめはオンです。", leaks: "「アプリやタブの題名」もオンなら、タブの題名に入った曲名は、そちらで渡ります。" }],
];

const LABELS = new Map([...CONTENTS, ...SIGNS].map(([kind, text]) => [kind, text.label]));
const WHYS: Record<Why, string> = { asked: "あなたがたずねたから", wanted: "ネムが見たいと思ったから", talked: "話しかけられたから" };
const HIDES: Record<string, string> = {
  unread: "どのアプリか読めなかった",
  own: "NEMU. のウィンドウ",
  blocked: "触らせないアプリ",
  secret: "パスワードを扱うアプリ",
  browser: "ふつうのタブだと確かめられないブラウザ",
  page: "Web のページではない",
  payment: "支払いや銀行の画面とみた",
  login: "ログインの画面か、鍵やパスワードを書いたファイルとみた",
  password: "パスワードの欄が見えている",
  passwordUnknown: "パスワードの欄があるか、確かめられなかった",
  unknownApp: "種類を知らないアプリ",
};

/** 見分けの結果の文 */
export function lookText({ app, seen }: { app: string; seen: Seen }): string {
  const name = app || "前にあるウィンドウ";
  if (seen.seen === "show") return `${name}：見せてよい画面とみました。`;
  if (seen.seen === "talking") return `${name}：見せません。「だれかと話している」とだけ分かります。`;
  return `${name}：見せません（${HIDES[seen.why ?? ""] ?? "見分けられなかった"}）。`;
}

function clock(seconds: number): string {
  return new Date(seconds * 1000).toLocaleTimeString("ja-JP", { hour: "numeric", minute: "2-digit" });
}

export function sentText({ at, kind, why, took }: View["sent"][number]): string {
  const day = new Date(at * 1000).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" });
  return `${day} ${clock(at)}　${LABELS.get(kind) ?? kind}（${WHYS[why] ?? why}）${took ? `　返事まで ${took[0].toFixed(1)} 秒・${Math.max(1, Math.round(took[1] / 1024))} KB` : ""}`;
}

/** 中身を見せる種類が 1 つでもオンで、止めていなければ、チャットに「見せる」を出す */
export function canShow(view: Pick<View, "on" | "pausedUntil">): boolean {
  return view.pausedUntil === null && (["screen", "titles", "video", "others"] as const).some((kind) => view.on.includes(kind));
}

/** カメラがオンで、止めていなければ、チャットに「カメラで見せる」を出す */
export function canCamera(view: Pick<View, "on" | "pausedUntil">): boolean {
  return view.pausedUntil === null && view.on.includes("camera");
}

/** チャットの上の印。何もオンでなければ出さない。押すと、止める・やめるが 1 回で替わる */
export function mark(view: Pick<View, "on" | "pausedUntil" | "listening">, camera = false): { text: string; title: string } | null {
  // 「曲の名前」は、はじめからオンなので、それだけでは印を出さない
  const on = view.on.filter((kind) => kind !== "song");
  if (on.length === 0) return null;
  if (view.pausedUntil !== null) {
    return { text: `${clock(view.pausedUntil)} まで見ない`, title: "押すと、また見せる" };
  }
  if (view.listening) return { text: "通話を聞いている", title: "通話の相手のことばを、AI に見せられるようにしている。押すと、やめてオフに戻す" };
  const names = on.map((kind) => LABELS.get(kind)).join("・");
  return { text: camera ? "カメラで見ている" : "見ている", title: `ネムに見せているもの：${names}。押すと、1 時間止める` };
}

export function stateText(view: Pick<View, "on" | "pausedUntil">): string {
  if (view.pausedUntil !== null) return `${clock(view.pausedUntil)} まで、何も見せません。スイッチはそのまま残ります。`;
  return view.on.length === 0 ? "いまは、どれも見せていません。" : `${view.on.length} 種類を見せています。`;
}
