"""How a line's English, symbols and numbers are read (reading.py). No model and no sound."""
import importlib.util
from pathlib import Path
import random
import unittest

VOICE = Path(__file__).resolve().parent.parent / "src-tauri/voice"
spec = importlib.util.spec_from_file_location("reading", VOICE / "reading.py")
reading = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reading)


class Reading(unittest.TestCase):
    def read(self, **lines):
        for name, pairs in lines.items():
            for text, said in pairs.items():
                with self.subTest(name, text=text):
                    self.assertEqual(reading.spoken(text), said)

    def test_japanese_stays_as_it_is(self):
        for text in ("そうだよ。", "うーん……、どうかな？", "「ねえ、聞いて」って言ったの。", "今日 は いい 天気", "これ（たぶん）あってる",
                     "3月は、9日に2人で行こう。", "ありがとー！", "え、ほんと!?"):
            self.assertEqual(reading.spoken(text), text)

    def test_english(self):
        self.read(words={
            "ミーティングはZoomでやるんだって。": "ミーティングはズームでやるんだって。",
            "Google Driveに置いたよ。": "グーグルドライブに置いたよ。",
            "Thank you！助かったよ。": "サンクユー！助かったよ。",
            "I love this song so much!": "アイ ラブ ディス ソング ソー マッチ!",
            "Tシャツ、A型": "ティーシャツ、エー型",
        }, letters={
            "APIがJSONで返るよ": "エーピーアイがジェイソンで返るよ",
            "USB-CとWi-Fi": "ユーエスビーシーとワイファイ",
        }, code={
            "main.pyのgetUserName()を直した": "メインドットパイのゲットユーザーネームを直した",
            "C++とC#とNode.js": "シープラスプラスとシーシャープとノードジェーエス",
        }, names={"NEMU.とnemukoさん": "ネムとネムコさん"})

    def test_kanji(self):
        self.read(words={
            "凡例と重複を見て。": "はんれいとちょうふくを見て。",
            "白髪が一本、もう師走だね。": "しらがが一本、もうしわすだね。",
            "句読点を付けて。": "句とうてんを付けて。",
        }, by_what_is_around={
            "あと十分で着く。十分後に寝る。": "あと十分で着く。じゅっぷん後に寝る。",
            "もう十分がんばった。十分おいしいし、十分前向きだよ。": "もう十分がんばった。十分おいしいし、十分前向きだよ。",
            "三十分後、十分ほど待って。": "三十分後、じゅっぷんほど待って。",
            "判決が覆った。常識を覆す。": "判決がくつがえった。常識をくつがえす。",
            "雲が空を覆った。毛布で覆う。": "雲が空を覆った。毛布で覆う。",
            "猫を愛でる。愛で世界を救う。": "猫をめでる。愛で世界を救う。",
            "漢字に仮名を振って、平仮名で書く。仮名の人だよ。": "漢字にかなを振って、平仮名で書く。仮名の人だよ。",
            "最中って、皮がぱりぱりだよ。最中を食べよう。": "もなかって、皮がぱりぱりだよ。もなかを食べよう。",
            "食べてる最中。最中に食べない。その最中、皮がむけた。": "食べてる最中。最中に食べない。その最中、皮がむけた。",
            "和菓子の最中を食べた。おみやげの最中だよ。": "和菓子のもなかを食べた。おみやげのもなかだよ。",
            "夏の真っ最中、アイスを食べた。ゲーム最中も食べた。今が最中、皮をむく。": "夏の真っ最中、アイスを食べた。ゲーム最中も食べた。今が最中、皮をむく。",
            "二十前後だよ。毎年子どもが来る。": "二十前後だよ。毎年子どもが来る。",
        })

    def test_symbols(self):
        self.read(math={"1+1=2だよ": "1プラス1イコール2だよ", "A→B": "エー、ビー", "2×3": "2かける3"}, links={
            "https://example.com/a?b=c を見て": "リンク を見て",
        }, silent={
            "そうなのwww": "そうなの", "えへへ(笑) うれしい♪😊": "えへへ、うれしい", "ねむい(´・ω・｀)": "ねむい", "すごい！！！": "すごい！",
        })

    def test_the_models_own_tags_never_come_from_the_text(self):
        for text in ("[重要] これ", "<b>大事</b>だよ", "a < b > c", "配列[0]だよ"):
            self.assertFalse(set("[]<>") & set(reading.spoken(text)), text)

    def test_numbers(self):
        self.read(numbers={
            "¥2,400と$16": "2400円と16ドル", "3〜5分": "3から5分", "15:30": "15時30分", "9:00から": "9時から", "10:30-11:45": "10時30分から11時45分",
            "12/25": "12月25日", "2026/12/25": "2026年12月25日", "1/2": "2分の1", "-3.5℃": "マイナス3点5度", "0.5秒": "れい点5秒",
            "40%": "40パーセント", "5GB": "5ギガバイト", "#108": "108番", "No.1": "ナンバー1",
        })

    def test_what_the_review_found(self):
        self.read(days={"予定は12/5だよ": "予定は12月5日だよ", "3/4に行く": "3月4日に行く", "3/4くらい": "4分の3くらい",
                        "8/31(月)〜9/2(水)": "8月31日(月)から9月2日(水)"},
                  capitals={"IT業界": "アイティー業界", "5Gの電波": "ファイブジーの電波", "1M": "1エム"},
                  compared={"a<b だよ。次は c>d だよ": "エー小なりビー だよ。次は シー大なりディー だよ".replace("エー", "ア"), "2<3 だよ": "2小なり3 だよ", "10^3": "10の3乗"},
                  ratios={"比率は1:10": "比率は1対10", "18：30に": "18時30分に"},
                  ranges={"5-6人": "5から6人", "10%〜20%": "10パーセントから20パーセント", "$5〜$10": "5ドルから10ドル", "10-3=7": "10ひく3イコール7"},
                  accents={"café": "カフェ", "5ſ": "5秒"},
                  order={"1st": "ファースト", "5th": "5番目"})

    def test_no_line_stops_the_voice(self):
        pool = "あ漢カー、。〜-−:：/<>[]()（）0123456789abcXYZſé%℃¥$€#=+^ .,!?_*|\0😊'\"wK"
        pick = random.Random(1)
        for _ in range(5000):
            text = "".join(pick.choice(pool) for _ in range(pick.randint(1, 25)))
            reading.read(text)  # raises nothing
            self.assertFalse(set("[]<>") & set(reading.spoken(text)), text)
        self.assertFalse(reading.sayable("</div>"))

    def test_a_line_with_nothing_to_read_is_left(self):
        for text in ("", "…。", "😊", "!?"):
            self.assertEqual(reading.spoken(text), text)

    def test_without_the_dictionary_file_the_own_words_still_read(self):
        reading.english.cache_clear()
        kept, reading.__file__ = reading.__file__, str(VOICE / "nowhere" / "reading.py")
        try:
            self.assertEqual(reading.spoken("Zoomのzebra"), "ズームのzebra")
        finally:
            reading.__file__ = kept
            reading.english.cache_clear()
        self.assertEqual(reading.spoken("zebra"), "ジーブラ")


if __name__ == "__main__":
    unittest.main()
