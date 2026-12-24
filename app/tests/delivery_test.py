"""How NEMU. says a sentence (#82): the feeling chosen from its words, and the sound's last moments. No model, no sound."""
from array import array
import importlib.util
from pathlib import Path
import sys
import unittest

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("delivery", HERE.parent / "src-tauri/voice/delivery.py")
delivery = importlib.util.module_from_spec(spec)
sys.modules.setdefault(spec.name, delivery)
spec.loader.exec_module(delivery)
Context = delivery.Context
RATE = 48000


def sound(seconds, level=8000):
    return array("h", [level, -level] * int(seconds * RATE / 2)).tobytes()


def silence(seconds):
    return bytes(int(seconds * RATE) * 2)


def said(tail, pieces):
    out = b"".join(tail.feed(piece) for piece in pieces) + tail.finish()
    return array("h", out)


class Choose(unittest.TestCase):
    def test_the_words_show_the_feeling(self):
        for text, feeling in [
            ("やった、できたね！", "joy"), ("それは、ちょっと悲しいな……。", "sad"), ("えっ、ほんと？", "surprise"),
            ("ええっ、もうそんな時間！？", "surprise"), ("ふふ、それおもしろいね。", "laugh"), ("そ、そんなにほめないでよ。", "shy"),
            ("えへへ、ほめられると照れちゃうな。", "shy"), ("んー……まだ、ねむい……。", "drowsy"), ("もう、聞いてなかったでしょ。", "pout"),
            ("それ、さっきも言ったのに……。", "pout"), ("ちょっと疲れてない？無理しないでね。", "worry"), ("ほっとした。無事でよかった。", "relief"),
            ("だいじょうぶ、できるよ。", "cheer"),
        ]:
            self.assertEqual(delivery.choose(text), feeling, text)

    def test_a_sentence_without_such_words_is_plain(self):
        for text in ["おかえり。", "そのファイル、Google Driveに置いておいたよ。", "あと3分で、15時30分になるよ。",
                     "よかったら、あとで見てね。", "だめ！", "さっきまで机の上でうとうとしてたんだけど、目が覚めちゃった。", "きのうはよく眠れた？", "TypeScriptの型が合ってないみたいだよ。"]:
            self.assertEqual(delivery.choose(text), "neutral", text)

    def test_an_answer_never_swings_from_bright_to_quiet_or_back(self):
        self.assertEqual(delivery.choose("それは悲しいね。", Context(previous=("joy",))), "neutral")
        self.assertEqual(delivery.choose("やった、できたね！", Context(previous=("neutral", "sad"))), "neutral")
        # feelings of one side, or with neither side, follow each other freely
        self.assertEqual(delivery.choose("ふふ、それおもしろいね。", Context(previous=("joy",))), "laugh")
        self.assertEqual(delivery.choose("ほっとした。", Context(previous=("sad",))), "relief")
        self.assertEqual(delivery.choose("だいじょうぶ、できるよ。", Context(previous=("worry",))), "cheer")

    def test_the_mood_is_how_plain_sentences_are_said(self):
        self.assertEqual(delivery.choose("おかえり。", Context(mood="sad")), "sad")
        self.assertEqual(delivery.choose("おかえり。", Context(sleepiness=0.8)), "drowsy")
        self.assertEqual(delivery.choose("おかえり。", Context(mood="no such feeling")), "neutral")
        # a bright sentence in a quiet mood is neither at full strength
        self.assertEqual(delivery.choose("やった、できたね！", Context(sleepiness=0.8)), "neutral")
        self.assertEqual(delivery.choose("やった、できたね！", Context(mood="joy")), "joy")

    def test_every_feeling_has_a_tag_a_way_and_a_length_near_one(self):
        for feeling, (tag, how, length) in delivery.FEELINGS.items():
            self.assertTrue(tag and how, feeling)
            self.assertTrue(0.9 <= length <= 1.2, feeling)
        self.assertTrue(all(feeling in delivery.FEELINGS for feeling, _ in delivery.RULES))


class TailTest(unittest.TestCase):
    def test_a_long_silence_at_the_end_is_made_a_breath(self):
        out = said(delivery.Tail(RATE), [sound(0.5), silence(1.0)])
        self.assertAlmostEqual(len(out) / RATE, 0.5 + 0.4, places=2)

    def test_a_short_silence_at_the_end_is_made_longer(self):
        out = said(delivery.Tail(RATE), [sound(0.5), silence(0.1)])
        self.assertAlmostEqual(len(out) / RATE, 0.5 + 0.25, places=2)

    def test_a_piece_of_a_sentence_ends_with_less(self):
        out = said(delivery.Tail(RATE, "piece"), [sound(0.5), silence(0.5)])
        self.assertAlmostEqual(len(out) / RATE, 0.5 + 0.14, places=2)

    def test_sound_that_stops_mid_word_is_faded_and_followed_by_a_breath(self):
        tail = delivery.Tail(RATE)
        out = said(tail, [sound(0.3), sound(0.2)])
        self.assertTrue(tail.cut)
        self.assertAlmostEqual(len(out) / RATE, 0.5 + 0.25, places=2)
        end = int(0.5 * RATE)
        self.assertLess(abs(out[end - 1]), 100)  # the last sample of the voice is near zero
        self.assertEqual(abs(out[end - int(0.03 * RATE)]), 8000)  # 30 ms before it, nothing was touched

    def test_the_voice_is_passed_on_as_it_comes_and_silence_inside_is_kept(self):
        tail = delivery.Tail(RATE)
        first = tail.feed(sound(0.5))
        self.assertGreater(len(first) / 2 / RATE, 0.47)  # all but the last 20 ms goes on at once
        rest = tail.feed(silence(0.3)) + tail.feed(sound(0.2) + silence(0.3)) + tail.finish()
        self.assertFalse(tail.cut)
        self.assertAlmostEqual((len(first) + len(rest)) / 2 / RATE, 0.5 + 0.3 + 0.2 + 0.3, places=2)

    def test_a_line_of_nothing_but_silence_stays_short(self):
        tail = delivery.Tail(RATE)
        out = said(tail, [silence(1.0)])
        self.assertFalse(tail.cut)
        self.assertAlmostEqual(len(out) / RATE, 0.4, places=2)


if __name__ == "__main__":
    unittest.main()
