"""How the words of a line are read by the voice made on this PC: English in katakana, symbols and numbers in words.

The model reads Japanese well but guesses at English spelling and drops or mumbles symbols. `spoken` turns a line into
one it can read as written. Only what goes to the model (and the mouth's vowels) changes: the screen, the log and the
clips' keys keep the line as it is. Everything is decided here from the words alone; nothing is asked of a service.

- WORDS and PHRASES: the way Japanese says a word (Google → グーグル). A wrong reading is mended by one more entry here.
- english.tsv.gz: other English words, made from the CMU Pronouncing Dictionary by tools/voice/english_reading.py.
- Kanji are left to the model (NEMU-Lab #108 measures those)."""
from functools import lru_cache
import gzip
from pathlib import Path
import re
import unicodedata

LETTERS = dict(zip("ABCDEFGHIJKLMNOPQRSTUVWXYZ", (
    "エー ビー シー ディー イー エフ ジー エイチ アイ ジェー ケー エル エム エヌ オー ピー キュー アール エス ティー ユー ブイ "
    "ダブリュー エックス ワイ ゼット").split()))


def table(text):
    """"word 読み" pairs, two or more spaces or a line end apart."""
    return dict(pair.split(" ", 1) for pair in re.split(r"\s{2,}|\n", text.strip()) if pair)


# As Japanese says them, where the English sound is not what people say (or no dictionary has the word). Lower case.
WORDS = table("""
nemu ネム  nelka ネルカ  ai エーアイ  ok オーケー  okay オーケー  hello ハロー  hi ハイ  hey ヘイ  thank サンク  thanks サンクス  you ユー
sorry ソーリー  yes イエス  no ノー  please プリーズ  good グッド  bad バッド  nice ナイス  morning モーニング  night ナイト  love ラブ
welcome ウェルカム  bye バイ  happy ハッピー  birthday バースデー  merry メリー  christmas クリスマス  new ニュー  year イヤー  world ワールド
the ザ  a ア  i アイ  an アン  of オブ  to トゥ  is イズ  are アー  was ワズ  and アンド  or オア  for フォー  in イン  on オン  at アット  it イット
this ディス  that ザット  with ウィズ  my マイ  your ユア  me ミー  we ウィー  he ヒー  she シー  they ゼイ  not ノット  do ドゥー  don't ドント
what ワット  how ハウ  why ホワイ  who フー  when ウェン  where ウェア  let's レッツ  i'm アイム  it's イッツ  go ゴー  can キャン  be ビー
google グーグル  youtube ユーチューブ  apple アップル  amazon アマゾン  microsoft マイクロソフト  windows ウィンドウズ  mac マック  macbook マックブック
iphone アイフォン  ipad アイパッド  ios アイオーエス  android アンドロイド  linux リナックス  ubuntu ウブントゥ  chrome クローム  safari サファリ
firefox ファイアフォックス  edge エッジ  twitter ツイッター  instagram インスタグラム  tiktok ティックトック  facebook フェイスブック  line ライン
discord ディスコード  slack スラック  zoom ズーム  teams チームズ  notion ノーション  figma フィグマ  github ギットハブ  gitlab ギットラボ  git ギット
netflix ネットフリックス  spotify スポティファイ  steam スチーム  switch スイッチ  nintendo ニンテンドー  playstation プレイステーション
minecraft マインクラフト  pokemon ポケモン  vocaloid ボーカロイド  pixiv ピクシブ  gmail ジーメール  excel エクセル  word ワード  powerpoint パワーポイント
outlook アウトルック  photoshop フォトショップ  blender ブレンダー  unity ユニティ  unreal アンリアル  live2d ライブツーディー  vrm ブイアールエム
claude クロード  anthropic アンソロピック  opus オーパス  sonnet ソネット  haiku ハイク  openai オープンエーアイ  chatgpt チャットジーピーティー
gemini ジェミニ  copilot コパイロット  codex コーデックス  gpt ジーピーティー  llm エルエルエム  irodori イロドリ  elevenlabs イレブンラボ
python パイソン  javascript ジャバスクリプト  typescript タイプスクリプト  java ジャバ  rust ラスト  ruby ルビー  swift スウィフト  kotlin コトリン
react リアクト  vue ビュー  vite ヴィート  node ノード  npm エヌピーエム  docker ドッカー  tauri タウリ  three スリー  html エイチティーエムエル
css シーエスエス  json ジェイソン  yaml ヤムル  toml トムル  csv シーエスブイ  sql エスキューエル  sqlite エスキューライト  mysql マイエスキューエル
null ヌル  true トゥルー  false フォルス  int イント  bool ブール  string ストリング  boolean ブーリアン  array アレイ  object オブジェクト
function ファンクション  class クラス  import インポート  export エクスポート  return リターン  error エラー  debug デバッグ  bug バグ  log ログ
commit コミット  push プッシュ  pull プル  merge マージ  branch ブランチ  issue イシュー  issues イシューズ  request リクエスト  review レビュー  main メイン
build ビルド  test テスト  tests テスト  release リリース  version バージョン  update アップデート  install インストール  download ダウンロード
upload アップロード  file ファイル  folder フォルダー  data データ  database データベース  server サーバー  client クライアント  browser ブラウザー
web ウェブ  site サイト  page ページ  link リンク  mail メール  email イーメール  chat チャット  message メッセージ  app アプリ  apps アプリ
code コード  program プログラム  programming プログラミング  computer コンピューター  pc ピーシー  cpu シーピーユー  gpu ジーピーユー  usb ユーエスビー
wifi ワイファイ  bluetooth ブルートゥース  keyboard キーボード  mouse マウス  monitor モニター  display ディスプレイ  camera カメラ  video ビデオ
image イメージ  photo フォト  audio オーディオ  voice ボイス  sound サウンド  music ミュージック  song ソング  dance ダンス  live ライブ  game ゲーム
movie ムービー  anime アニメ  manga マンガ  character キャラクター  model モデル  design デザイン  color カラー  size サイズ  style スタイル
team チーム  meeting ミーティング  schedule スケジュール  project プロジェクト  task タスク  todo トゥードゥー  list リスト  memo メモ  note ノート
report レポート  presentation プレゼンテーション  business ビジネス  service サービス  system システム  network ネットワーク  internet インターネット
cloud クラウド  security セキュリティ  password パスワード  account アカウント  login ログイン  logout ログアウト  id アイディー  user ユーザー
plus プラス  pro プロ  max マックス  mini ミニ  air エアー  ultra ウルトラ  lite ライト  free フリー  premium プレミアム  drive ドライブ  store ストア
coffee コーヒー  tea ティー  cake ケーキ  chocolate チョコレート  ice アイス  cream クリーム  pizza ピザ  curry カレー  lunch ランチ  dinner ディナー
event イベント  party パーティー  hotel ホテル  bus バス  taxi タクシー  station ステーション  news ニュース  sports スポーツ  tennis テニス
soccer サッカー  baseball ベースボール  energy エナジー  virus ウイルス  vitamin ビタミン  theme テーマ  idea アイデア  level レベル
label ラベル  native ネイティブ  open オープン  close クローズ  start スタート  stop ストップ  end エンド  on オン  off オフ  up アップ  down ダウン
one ワン  two ツー  four フォー  five ファイブ  six シックス  seven セブン  eight エイト  nine ナイン  ten テン
water ウォーター  button ボタン  buttons ボタン  window ウィンドウ  orange オレンジ  favorite フェイバリット  interesting インタレスティング
question クエスチョン  restaurant レストラン  library ライブラリー  monkey モンキー  hospital ホスピタル  mountain マウンテン  weather ウェザー
make メイク  script スクリプト  terminal ターミナル  editor エディター  setting セッティング
settings セッティングズ  error エラー  errors エラー  warning ワーニング  screen スクリーン  desktop デスクトップ  laptop ラップトップ  menu メニュー
icon アイコン  tab タブ  copy コピー  paste ペースト  delete デリート  undo アンドゥ  save セーブ  load ロード  cache キャッシュ  token トークン
prompt プロンプト  agent エージェント  plugin プラグイン  refactor リファクター  framework フレームワーク  algorithm アルゴリズム  deploy デプロイ
py パイ  js ジェーエス  ts ティーエス  md エムディー  cpp シーピーピー  kubernetes クバネティス
dev デヴ  run ラン  tokyo トウキョウ  sushi スシ  didn't ディドント  doesn't ダズント  can't キャント  won't ウォント  isn't イズント
you're ユア  that's ザッツ  i'll アイル  i've アイブ
readme リードミー  toeic トーイック  toefl トーフル  sim シム  zip ジップ  http エイチティーティーピー  https エイチティーティーピーエス  asap エーサップ
covid コビッド  vercel バーセル  mario マリオ  kyoto キョウト  osaka オオサカ  fukuoka フクオカ  nagoya ナゴヤ  sony ソニー  toyota トヨタ  honda ホンダ
host ホスト  localhost ローカルホスト  nvidia エヌビディア  intel インテル  here ヒア  january ジャニュアリー  february フェブラリー  qiita キータ
suica スイカ  redis レディス  ollama オラマ  splatoon スプラトゥーン  ryzen ライゼン  numpy ナムパイ  grep グレップ  stdout エスティーディーアウト
hololive ホロライブ  async エイシンク  await アウェイト  postgresql ポストグレスキューエル  cafe カフェ  resume レジュメ  naive ナイーブ  vol ボリューム
nasa ナサ  gif ジフ  png ピング  jpeg ジェイペグ  jpg ジェイペグ  ram ラム  rom ロム  led エルイーディー  vtuber ブイチューバー  vs バーサス
etc エトセトラ  feat フィーチャリング  ver バージョン  mr ミスター  ms ミズ  dr ドクター  bgm ビージーエム  bpm ビーピーエム
""")
# Said as one, whatever stands between: looked for before anything else.
ACRONYMS = {"IT", "WHO", "US"}  # in capitals these are not the words it, who, us
PHRASES = [(re.compile(rf"(?<![A-Za-z0-9]){words}(?![A-Za-z0-9])", re.I), said) for words, said in (
    (r"wi-?fi", "ワイファイ"), (r"node\.js", "ノードジェーエス"), (r"three\.js", "スリージェーエス"), (r"next\.js", "ネクストジェーエス"),
    (r"vs ?code", "ブイエスコード"), (r"c\+\+", "シープラスプラス"), (r"c#", "シーシャープ"), (r"f#", "エフシャープ"), (r"\.net", "ドットネット"),
    (r"speech\.cpp", "スピーチシーピーピー"), (r"q ?& ?a", "キューアンドエー"), (r"r ?& ?b", "アールアンドビー"), (r"e-?mail", "イーメール"),
    (r"24/7", "24時間いつでも"), (r"5g", "ファイブジー"), (r"4g", "フォージー"), (r"1st", "ファースト"), (r"2nd", "セカンド"), (r"3rd", "サード"), (r"a\.?m\.", "エーエム"), (r"p\.m\.", "ピーエム"), (r"nemu\.", "ネム"),
    (r"nemu-lab", "ネムラボ"),
)]
UNITS = table("""
km キロメートル  cm センチ  mm ミリ  m メートル  kg キログラム  mg ミリグラム  g グラム  ml ミリリットル  l リットル  gb ギガバイト  mb メガバイト
kb キロバイト  tb テラバイト  ghz ギガヘルツ  mhz メガヘルツ  khz キロヘルツ  hz ヘルツ  ms ミリ秒  s 秒  sec 秒  min 分  h 時間  w ワット  kw キロワット
db デシベル  px ピクセル  fps エフピーエス  km/h キロ  m/s メートル毎秒  mbps メガビーピーエス  gbps ギガビーピーエス
""")
UNIT = re.compile(rf"(?<=\d) ?({'|'.join(sorted(map(re.escape, UNITS), key=len, reverse=True))})(?![A-Za-z0-9])", re.I)
JAPANESE = "ぁ-ゖァ-ヺー一-龠々"
# Words written in kanji that the model reads wrong, and how they are said. Each was heard wrong in NEMU._voice_3
# (docs/voice.md): the model reads most words right and with a better melody than their kana would have, so only
# these are changed. A word with two readings is here only with the words around it that settle which one it is.
KANJI = table("""
凡例 はんれい  一段落 いちだんらく  閾値 しきいち  重複 ちょうふく  冗長 じょうちょう  乖離 かいり
貼付 ちょうふ  出納 すいとう  月極 つきぎめ  漸く ようやく  烏賊 いか  回向 えこう  東海林 しょうじ  白髪 しらが  師走 しわす  時雨 しぐれ
海女 あま  海士 あま  母家 おもや  五月闇 さつきやみ  伝馬船 てんません  投網 とあみ
二十歳 はたち  逓信 ていしん  読本 とくほん  読点 とうてん  返戻 へんれい  庫裡 くり  庫裏 くり  生一本 きいっぽん
緑青 ろくしょう  猿人 えんじん
""")
KANJI_PHRASES = [(re.compile(words), said) for words, said in (
    ("|".join(sorted(map(re.escape, KANJI), key=len, reverse=True)), lambda found: KANJI[found[0]]),
    (r"(?<![\d〇一二三四五六七八九十百])十分(?=前(?!向)|[後間]|おき|ごと|ほど|くらい|ぐらい|だけ待)", "じゅっぷん"),  # 十分がんばった is じゅうぶん
    (r"覆(?=[さしすせそらりるれろ])|(?<=[決識想果定価提説論][がはも])覆(?=っ)", "くつがえ"),  # 雲が覆った is おおった
    (r"愛(?=で(?:る|て|たい))", "め"),
    (r"(?<![平片])仮名(?=[をがは]?[ふ振付]|で書|遣|文字)", "かな"),  # 仮名の人物 is かめい
    (r"二十(?=前(?!後))", "はたち"),
    (r"(?<![一-龠])上せ", "のぼせ"),
    # 和菓子の話のとき。食べている最中・会議の最中に is さいちゅう
    (r"(?<=和菓子の)最中|(?<=みやげの)最中|(?<=土産の)最中|(?<=おいしい)最中|(?<=美味しい)最中"
     r"|(?<![るただのなっがァ-ヺー一-龠])最中(?![にだで])(?=[^。！？!?\n]{0,12}(?:食べ|おいし|美味し|皮|あんこ|餡|アイス))", "もなか"),
)]
SYMBOLS = {"&": "アンド", "@": "アット", "℃": "度", "%": "パーセント", "×": "かける", "÷": "わる", "±": "プラスマイナス", "°": "度",
           "≒": "ニアリーイコール", "≠": "ノットイコール"}
HALF = {code: code - 0xFEE0 for code in range(0xFF01, 0xFF5F) if chr(code) not in "！？，．（）～：；"} | {ord("￥"): ord("¥")}
GONE = "\0"  # where a face or an emoji stood: a breath when words go on after it
FACE = re.compile(rf"[（(][^（()）\n]{{1,20}}[)）]")
EMOJI = re.compile("[\U0001F000-\U0001FAFF\u2600-\u27BF\u2B00-\u2BFF\uFE0F\u200D\u20E3\U000E0000-\U000E007F♪♫♬♡♥★☆※]")

# Kana for a word written in romaji that no English dictionary has (names, mostly).
TAG = re.compile(r"</?(?:a|b|i|u|s|p|br|hr|div|span|code|pre|em|strong|small|sub|sup|img|h[1-6]|ul|ol|li|table|tr|td|th|details|summary|think|kbd|mark)"
                 r"(?:\s[ -;=?-~]*)?/?>", re.I)
COUNTER = r"(?=\s?(?:[人個回日月年時分秒枚本件度歳才円点冊台匹番ページ週か%％℃]|[a-zA-Z]))"
ROMAJI = {}
for row, kana in {
    "": "アイウエオ", "k": "カキクケコ", "s": "サシスセソ", "t": "タチツテト", "n": "ナニヌネノ", "h": "ハヒフヘホ", "m": "マミムメモ",
    "r": "ラリルレロ", "g": "ガギグゲゴ", "z": "ザジズゼゾ", "d": "ダヂヅデド", "b": "バビブベボ", "p": "パピプペポ",
}.items():
    ROMAJI.update({row + vowel: sound for vowel, sound in zip("aiueo", kana)})
for row, kana in {"ky": "キ", "sh": "シ", "ch": "チ", "ny": "ニ", "hy": "ヒ", "my": "ミ", "ry": "リ", "gy": "ギ", "j": "ジ", "by": "ビ", "py": "ピ"}.items():
    ROMAJI.update({row + vowel: kana + small for vowel, small in zip("auo", "ャュョ")})
ROMAJI.update({"ya": "ヤ", "yu": "ユ", "yo": "ヨ", "wa": "ワ", "wo": "ヲ", "shi": "シ", "chi": "チ", "tsu": "ツ", "fu": "フ", "ji": "ジ"})


def romaji(word):
    """The word in kana when all of it reads as romaji, else None."""
    out, at = "", 0
    while at < len(word):
        size = next((n for n in (3, 2, 1) if word[at:at + n] in ROMAJI), 0)
        if size:
            out, at = out + ROMAJI[word[at:at + size]], at + size
        elif word[at] == "n":
            out, at = out + "ン", at + 1
        elif at + 1 < len(word) and word[at] == word[at + 1] and word[at] not in "aiueo":
            out, at = out + "ッ", at + 1
        else:
            return None
    return out


@lru_cache(maxsize=1)
def english():
    """The other English words: read once, at the first word WORDS does not have. Empty when the file is not there."""
    try:
        with gzip.open(Path(__file__).with_name("english.tsv.gz"), "rt", encoding="utf-8") as lines:
            return dict(line.rstrip("\n").split("\t") for line in lines if "\t" in line)
    except (OSError, EOFError, ValueError):
        return {}


def spelled(word):
    return "".join(LETTERS.get(char.upper(), "") for char in word)


def known(word):
    return WORDS.get(word) or english().get(word)


def word_reading(word):
    """One run of letters in katakana, or as it is when nothing tells how to say it."""
    lower = word.lower()
    if len(word) == 1 and word.isupper() or word in ACRONYMS or len(word) > 1 and len(set(lower)) == 1:
        return spelled(word)  # A型, aaa
    if lower in WORDS:
        return WORDS[lower]
    if len(word) == 1 or word.isupper() and (len(word) <= 3 or not known(lower)) and len(word) <= 6:
        return spelled(word)  # API, USB
    if found := known(lower):
        return found
    if lower.endswith("'s") and (found := known(lower[:-2])):
        return found + "ズ"
    parts = re.findall(r"[A-Z]+(?![a-z])|[A-Z]?[a-z']+", word)
    if len(parts) > 1:  # getUserName
        return "".join(word_reading(part) for part in parts)
    if found := romaji(lower):
        return found
    for cut in range(len(lower) - 3, 2, -1):  # two words in one: screenshot
        if lower[:cut] not in ("ver", "vol", "etc") and (head := known(lower[:cut])) and (rest := known(lower[cut:])):
            return head + rest
    return spelled(word) if len(word) <= 3 or not re.search(r"[aeiouy]", lower) else word


def clock(match):
    hour, minute, second = match.groups()
    return f"{int(hour)}時" + (f"{int(minute)}分" if int(minute) or second else "") + (f"{int(second)}秒" if second else "")


def ratio(match):
    """1:10 beside a word for a ratio or a score, which is not a time."""
    return re.sub(r"(?<=\d):(?=\d)", "対", match[0])


def fraction(match):
    """12/5 and 3/4に are days; 3/4 alone is three quarters."""
    first, second, after = match.groups()
    day = len(second) == 2 or int(first) >= int(second) or after
    if 1 <= int(first) <= 12 and 1 <= int(second) <= 31 and day:
        return f"{int(first)}月{int(second)}日"
    return f"{second}分の{first}"


def face(match):
    """A face made of symbols says nothing, and neither does （笑）; a real aside stays."""
    inside = match[0][1:-1]
    words = re.search(rf"[{JAPANESE}]{{2,}}|[A-Za-z0-9]{{2,}}|^[{JAPANESE}A-Za-z0-9]+$", inside)
    return match[0] if words and inside not in ("笑", "汗", "泣", "爆笑") else GONE


def numbers(text):
    text = re.sub(r"(?<=\d),(?=\d{3}(?!\d))", "", text)
    text = re.sub(r"(?<=\d)：(?=\d)", ":", text)
    text = re.sub(r"(?:比|率|スコア|対戦|得点)[^\d。、]{0,6}\d+:\d+(?::\d+)*", ratio, text)
    text = re.sub(r"(\d+)h ?(\d+)m(?:in)?(?![A-Za-z])", r"\1時間\2分", text)
    # ranges first, while the marks that tell them are still there
    text = re.sub(r"(?<=[\d%℃円度)）]) ?[〜～~] ?(?=[\d¥$€])", "から", text)
    text = re.sub(r"(?<=[%℃円度]) ?[-−] ?(?=[\d¥$€])|(?<=\d) ?[-−] ?(?=[¥$€])", "から", text)
    text = re.sub(r"([¥$€]\d+(?:\.\d+)?) ?[-−] ?(?=\d)", r"\1から", text)
    text = re.sub(r"(?<![\d-])(\d{1,4})[-−](\d{1,4})(?![\d-])" + COUNTER, r"\1から\2", text)
    text = re.sub(r"(?<=\d) ?[-−] ?(?=\d+ ?=)", "ひく", text)
    text = re.sub(r"(\d)\^(\d+)", r"\1の\2乗", text)
    text = re.sub(r"(\d+)th(?![A-Za-z])", r"\1番目", text)
    text = re.sub(r"[¥]\s?(\d+(?:\.\d+)?)", r"\1円", text)
    text = re.sub(r"\$\s?(\d+(?:\.\d+)?)", r"\1ドル", text)
    text = re.sub(r"€\s?(\d+(?:\.\d+)?)", r"\1ユーロ", text)
    text = re.sub(r"(?<![\d:])([01]?\d|2[0-4]):([0-5]\d)(?::([0-5]\d))?(?![\d:])", clock, text)
    text = re.sub(r"(?<![\d/])(\d{4})[/-](0?[1-9]|1[0-2])[/-](0?[1-9]|[12]\d|3[01])(?![\d/])",
                  lambda found: f"{found[1]}年{int(found[2])}月{int(found[3])}日", text)
    text = UNIT.sub(lambda found: UNITS.get(found[1].lower(), found[0]) if len(found[1]) > 1 or found[1].islower() or found[1] in "LW" else found[0], text)
    text = re.sub(r"(?<![\d/A-Za-z])(\d{1,3})/(\d{1,3})(?![\d/])(?=(に|は|から|まで|頃|ごろ|[(（][月火水木金土日][)）])?)", fraction, text)
    text = re.sub(r"(?<=[時分日]) ?[-−〜～~] ?(?=\d)", "から", text)
    text = re.sub(r"(?<![\dA-Za-z)])[-−](?=\d)", "マイナス", text)
    text = re.sub(r"(?<=\d)[-−](?=\d)", "の", text)
    text = re.sub(r"#(\d+)", r"\1番", text)
    text = re.sub(r"(?<![\d.])0\.(?=\d)", "れい点", text)
    return re.sub(r"(?<=\d)\.(?=\d)", "点", text)


def words(text):
    """English in katakana. Two or three words are said in one breath; a longer run keeps its spaces."""
    def run(match):
        found = [word_reading(part) for part in re.findall(r"[A-Za-z]+(?:'[A-Za-z]+)?", match[0])]
        left = any(char.isascii() for word in found for char in word)  # a word nobody knew stays apart
        return ("" if len(found) <= 3 and not left else " ").join(found)

    text = re.sub(r"(?<=[A-Za-z0-9])\.(?=[A-Za-z])", "ドット", text)  # main.py
    text = re.sub(r"(?<=[A-Za-z])[-_/](?=[A-Za-z])", " ", text)
    text = re.sub(r"(?<=[A-Za-z])[-_](?=\d)", "", text)
    return re.sub(r"[A-Za-z]+(?:'[A-Za-z]+)?(?: +[A-Za-z]+(?:'[A-Za-z]+)?)*", run, text)


def plain_letter(match):
    """é as e, ß as ss."""
    base = "".join(char for char in unicodedata.normalize("NFKD", match[0]) if char.isascii())
    return base or {"ß": "ss", "æ": "ae", "Æ": "Ae", "ø": "o", "Ø": "O", "œ": "oe"}.get(match[0], match[0])


def bare(text):
    """The line without what the model would take as its own tags."""
    return re.sub(r"[\[\]<>]", "", TAG.sub("", text))


def sayable(text):
    """Whether anything of the line is read at all."""
    return any(char.isalnum() for char in spoken(text))


def spoken(text):
    """The line as the voice reads it. A line this cannot handle is read as it was: the voice never stops for it."""
    try:
        out = read(text)
    except Exception:
        out = ""
    return out if any(char.isalnum() for char in out) else bare(text)


def read(text):
    out = re.sub("[\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u024f\u212a]", plain_letter, text.translate(HALF)).replace("’", "'")
    out = re.sub(r"https?://[^\s、。」』）)]+|www\.[^\s、。」』）)]+", "リンク", out)
    out = re.sub(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+", "メールアドレス", out, flags=re.A)
    out = re.sub(r"\(\)", "", TAG.sub("", out))
    out = EMOJI.sub(GONE, FACE.sub(face, out))
    out = re.sub(rf"(?<=[{JAPANESE}A-Za-z0-9])[\0\s]*\0[\0\s]*(?=[{JAPANESE}A-Za-z0-9])", "、", out).replace(GONE, "")
    out = re.sub(rf"(?<=[{JAPANESE}。！？!?…])[wW]+(?![A-Za-z0-9'])", "", out)  # laughter: そうなのwww
    out = re.sub(r"(?<![A-Za-z])(?:[A-Za-z]\.){2,}(?![A-Za-z])", lambda found: spelled(found[0]), out)  # U.S.
    out = re.sub(r"(?<![A-Za-z])p\. ?(\d+)", r"\1ページ", out)
    out = re.sub(r"(?<![A-Za-z])(mr|ms|mrs|dr|vol|ver)\. ?(?=\w)", r"\1 ", out, flags=re.I)
    out = re.sub(r"°\s?C(?![A-Za-z])", "度", out)
    for pattern, said in PHRASES:
        out = pattern.sub(said, out)
    out = re.sub(r"(?<![A-Za-z])no\. ?(?=\d)", "ナンバー", out, flags=re.I)
    for pattern, said in KANJI_PHRASES:
        out = pattern.sub(said, out)
    out = numbers(out)
    out = re.sub(r"\s*(?:->|=>|[→⇒➡])\s*", "、", out)
    out = re.sub(r"(?<=\w)\s*<(=?)\s*(?=[\w-])", lambda found: "小なり" + ("イコール" if found[1] else ""), out)
    out = re.sub(r"(?<=\w)\s*>(=?)\s*(?=[\w-])", lambda found: "大なり" + ("イコール" if found[1] else ""), out)
    out = re.sub(r"(?<=\w)\s*\+\s*(?=\w)", "プラス", out)
    out = re.sub(r"(?<=\w)\s*={1,3}\s*(?=\w)", "イコール", out)
    out = "".join(SYMBOLS.get(char, char) for char in out)
    out = words(out)
    out = re.sub(r"\s*[:：;；|/／]+\s*", "、", out)
    out = re.sub(r"\]\s*(?=\w)", "、", out)
    out = re.sub(r"[`\[\]<>{}*#_^~\\=+←↑↓\"]", "", out)  # [ ] and < > would be taken as the model's own tags
    out = re.sub(r"[〜～]", "ー", out)
    out = re.sub(r"ー{3,}", "ーー", out)
    out = re.sub(r"([！？!?])\1+", r"\1", out)
    out = re.sub(r"、{2,}", "、", out)
    out = re.sub(r"、(?=[。！？!?」』）)])|^[、\s]+|[、\s]+$", "", out)
    return out
