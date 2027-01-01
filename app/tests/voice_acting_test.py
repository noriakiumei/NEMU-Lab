"""The plan for a line in the second voice (tools/voice/acting.py) and the changes to its sound (tools/voice/shape.py).
No model and no recording: the sounds are tones made here. Run with Python 3.12 or later (numpy for the sounds)."""
import json
from pathlib import Path
import sys
import unittest

TOOLS = Path(__file__).resolve().parents[2] / "tools/voice"
sys.path.insert(0, str(TOOLS))
import acting  # noqa: E402

try:
    import numpy as np
    import shape
except ImportError:
    np = None
RATE = 48000


def tone(seconds, hertz=300.0, level=0.3):
    """A voiced sound: a few harmonics, a little noise, 0.1 s of silence at each end."""
    count = int(seconds * RATE)
    time = np.arange(count) / RATE
    wave = sum(np.sin(2 * np.pi * hertz * n * time) / n for n in (1, 2, 3)) * level / 1.8
    wave += np.random.default_rng(1).normal(0, 0.002, count)
    quiet = np.zeros(int(0.1 * RATE))
    return np.concatenate([quiet, wave, quiet]).astype(np.float32)


def loud(wave):
    return 20 * np.log10(np.sqrt(np.mean(np.square(wave))) + 1e-9)


class Intent(unittest.TestCase):
    def test_what_a_line_is_for_comes_from_its_end_not_its_feeling(self):
        for text, what in (("大丈夫？", "ask"), ("大丈夫だよ。", "tell"), ("本当に大丈夫？", "ask"), ("もう大丈夫。", "tell"),
                           ("大丈夫だって。", "tell"), ("えっ、ほんと！？", "ask"), ("ガチャ回してる！", "call"), ("えへへ……。", "trail")):
            self.assertEqual(acting.intent(text), what, text)
        for feeling in acting.FEELINGS:
            state = acting.State(feeling=feeling)
            self.assertEqual(acting.plan("大丈夫？", state).check, "rise", feeling)
            self.assertEqual(acting.plan("大丈夫だよ。", state).check, "fall", feeling)


class Plans(unittest.TestCase):
    def test_every_feeling_is_said_sleepily_by_the_same_speaker(self):
        for feeling, (tag, words, voice, _) in acting.FEELINGS.items():
            self.assertIn("sleepy", tag, feeling)
            self.assertIn(voice, acting.REFERENCES, feeling)
            self.assertTrue(words.endswith("。"), feeling)
        for name, clips in acting.REFERENCES.items():
            self.assertTrue({"calm1", "sleepy1"} & set(clips), name)

    def test_everyday_strength_is_a_fifth_under_the_presentation(self):
        self.assertEqual(acting.STRENGTH, 0.8)
        usual, full = acting.plan("やった！", acting.State("joy")), acting.plan("やった！", acting.State("joy", strength=1.0))
        self.assertAlmostEqual(usual.target, full.target * 0.8)
        self.assertGreater(usual.calm, full.calm)  # less of the loudness a bright line gains is kept
        self.assertEqual(acting.plan("そっか。", acting.State("warm")).calm, 0.0)  # a quiet line is not turned down

    def test_strength_keeps_within_bounds_and_an_unknown_feeling_is_plain(self):
        self.assertEqual(acting.plan("あ。", acting.State("joy", strength=9)).target, acting.plan("あ。", acting.State("joy", strength=1.25)).target)
        self.assertEqual(acting.plan("あ。", acting.State("no such")).feeling, "neutral")

    def test_a_sleepy_nemu_says_a_plain_line_drowsily_but_keeps_a_feeling(self):
        self.assertEqual(acting.plan("おかえり〜。", acting.State(sleepiness=0.9)).feeling, "drowsy")
        self.assertEqual(acting.plan("おかえり〜。", acting.State("joy", sleepiness=0.9)).feeling, "joy")

    def test_the_same_words_are_planned_differently_by_mood(self):
        plans = [acting.plan("おかえり〜。", acting.State(feeling)) for feeling in ("warm", "drowsy", "joy", "lonely", "pout")]
        self.assertEqual(len({plan.how for plan in plans}), 5)

    def test_a_change_inside_a_line_is_asked_for_as_a_gradual_one(self):
        how = acting.plan("んー……どうしよっかな。", acting.State("think", then="excited")).how
        self.assertIn("途中からゆるやかに", how)
        self.assertTrue(how.startswith("はじめは、"))

    def test_a_reading_replaces_what_is_read_not_what_is_shown(self):
        plan = acting.plan("日向にいたよ。", read={"日向": "ひなた"})
        self.assertTrue(plan.read.endswith("ひなたにいたよ。"))

    def test_the_review_lines_are_complete(self):
        lines = json.loads((TOOLS / "pattern2_lines.json").read_text(encoding="utf-8"))
        self.assertTrue(30 <= len(lines) <= 50)
        self.assertEqual(len({line["id"] for line in lines}), len(lines))
        texts = {line["text"] for line in lines}
        for text in ("おかえり〜。", "んー……呼んだ？", "起きてるよぉ……たぶん。", "えへへ……。", "ガチャ回してる！", "えっ、ほんと！？", "ちょ、つかまないで……いったぁ！",
                     "大丈夫？", "大丈夫だよ。", "できた。……もう寝ていい？", "ネムには、ネムのこころがある！", "ねえねえ、聞いて聞いて！",
                     "今日はちょっと疲れてるみたいだね。", "もうすぐ、予定の時間だよ〜。", "んー……どうしよっかな。あっ、いいこと思いついた！"):
            self.assertIn(text, texts)
        for line in lines:
            self.assertIn(line.get("feeling", "neutral"), acting.FEELINGS, line["id"])
            self.assertIn(line.get("then", "neutral"), acting.FEELINGS, line["id"])


@unittest.skipUnless(np is not None, "numpy is not installed")
class Shapes(unittest.TestCase):
    def test_drifting_off_is_slower_and_quieter_only_after_its_start_and_has_no_step(self):
        wave = tone(2.0)
        start = int(0.9 * RATE)
        out = shape.drift(wave, start, 1.35, -9.0)
        self.assertGreater(len(out), len(wave) * 1.05)
        self.assertAlmostEqual(loud(out[int(0.2 * RATE):int(0.8 * RATE)]), loud(wave[int(0.2 * RATE):int(0.8 * RATE)]), delta=0.5)
        end = len(out) - int(0.3 * RATE)
        self.assertLess(loud(out[end - int(0.3 * RATE):end]), loud(wave[int(0.2 * RATE):int(0.8 * RATE)]) - 5)
        levels = [loud(out[at:at + 2400]) for at in range(int(0.2 * RATE), end, 2400)]
        self.assertLess(max(abs(a - b) for a, b in zip(levels, levels[1:])), 1.5)  # never a jump between 50 ms pieces
        self.assertFalse(np.isnan(out).any())

    def test_calming_turns_down_only_what_is_louder_than_usual(self):
        wave = np.concatenate([tone(1.0, level=0.15), tone(1.0, level=0.5)])
        out = shape.calm(wave, 0.5)
        self.assertEqual(len(out), len(wave))
        half = len(wave) // 2
        self.assertLess(loud(out[half:]), loud(wave[half:]) - 0.5)
        self.assertAlmostEqual(loud(out[:half]), loud(wave[:half]), delta=0.7)
        self.assertGreater(loud(out[half:]), loud(out[:half]))  # the louder part stays the louder one

    def test_lifting_a_word_leaves_the_rest_as_it_was(self):
        wave = tone(2.0)
        out = shape.lift(wave, 0.8 * RATE, 1.2 * RATE, 1.5)
        self.assertEqual(len(out), len(wave))
        middle = slice(int(0.9 * RATE), int(1.1 * RATE))
        self.assertAlmostEqual(loud(out[middle]) - loud(wave[middle]), 1.5, delta=0.3)
        self.assertTrue(np.allclose(out[:int(0.5 * RATE)], wave[:int(0.5 * RATE)]))
        self.assertTrue(np.allclose(out[int(1.5 * RATE):], wave[int(1.5 * RATE):]))

    def test_a_flat_end_can_be_raised_into_a_question(self):
        wave = tone(1.2, hertz=280.0)
        self.assertLess(abs(shape.end_rise(wave)), 0.7)
        out = shape.raise_end(wave, 3.0)
        self.assertGreater(shape.end_rise(out), 1.5)
        self.assertAlmostEqual(len(out), len(wave), delta=RATE * 0.05)
        first = slice(int(0.2 * RATE), int(0.6 * RATE))
        self.assertTrue(np.allclose(out[first], wave[first], atol=1e-4))  # only the end is touched


if __name__ == "__main__":
    unittest.main()
