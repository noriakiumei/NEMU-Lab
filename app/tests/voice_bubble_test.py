"""The bubbles on the desktop are said aloud too (NEMU-Lab #74): never over an answer, never cutting a sentence.
Against the stand-ins of voice_silence_test.py: no model, no sound.

Run with Python 3.12 or later:  python -B -m unittest tests/voice_bubble_test.py   (in app/)"""
import importlib.util
from pathlib import Path
from threading import Event
import unittest

spec = importlib.util.spec_from_file_location("voice_stand_ins", Path(__file__).with_name("voice_silence_test.py"))
stand_ins = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stand_ins)
FakeEngine, FakeOutput, wait_until = stand_ins.FakeEngine, stand_ins.FakeOutput, stand_ins.wait_until


def bubble(text, queue="next"):
    return {"type": "bubble", "text": text, "style": "neutral", "queue": queue}


class HeldEngine(FakeEngine):
    """Makes a line only when it is let go."""

    def __init__(self):
        super().__init__()
        self.go = Event()

    def render(self, text, style):
        self.go.wait(5)
        return super().render(text, style)


class BubbleTests(unittest.TestCase):
    setUp = stand_ins.SilenceTests.setUp
    reader = stand_ins.SilenceTests.reader
    lines = stand_ins.SilenceTests.lines

    def both(self, engine=None):
        return self.reader(engine=engine, loops=("play", "render"))

    def finish(self):
        FakeOutput.hold = False
        for output in list(FakeOutput.played):
            output.header.flags = 1

    def test_a_bubble_is_said(self):
        self.both().handle(bubble("ねえねえ、ちょっと休もうよ。"))
        self.assertTrue(wait_until(lambda: len(FakeOutput.played) == 1))
        self.assertEqual(self.engine.made, ["ねえねえ、ちょっと休もうよ。"])

    def test_a_newer_bubble_waits_for_the_sentence_and_replaces_the_one_waiting(self):
        FakeOutput.hold = True
        reader = self.both()
        reader.handle(bubble("ひとつめ。"))
        self.assertTrue(wait_until(lambda: reader.output is not None))
        reader.handle(bubble("ふたつめ。"))
        self.assertTrue(wait_until(lambda: len(reader.clips) == 1))
        reader.handle(bubble("みっつめ。"))
        self.assertEqual(len(FakeOutput.played), 1)  # the first still sounds
        self.assertFalse(self.lines("played"))
        self.finish()
        self.assertTrue(wait_until(lambda: len(self.lines("played")) == 2))
        self.assertTrue(all("end=whole" in line for line in self.lines("played")))
        self.assertIn("reason=newer_bubble", self.lines("dropped")[0])

    def test_the_lines_of_one_talk_follow_each_other(self):
        FakeOutput.hold = True
        reader = self.both()
        reader.handle(bubble("ひとつめ。"))
        self.assertTrue(wait_until(lambda: reader.output is not None))
        reader.handle(bubble("ふたつめ。", "more"))
        reader.handle(bubble("みっつめ。", "more"))
        self.finish()
        self.assertTrue(wait_until(lambda: len(self.lines("played")) == 3))
        self.assertFalse(self.lines("dropped"))

    def test_a_pat_is_only_said_into_the_quiet(self):
        FakeOutput.hold = True
        reader = self.both()
        reader.handle(bubble("ひとつめ。"))
        self.assertTrue(wait_until(lambda: reader.output is not None))
        reader.handle(bubble("えへへ。", "light"))
        self.assertIn("reason=already_talking", self.lines("dropped")[0])
        self.finish()
        self.assertTrue(wait_until(lambda: reader.output is None and not reader.playing))
        reader.handle(bubble("えへへ。", "light"))
        self.assertTrue(wait_until(lambda: len(FakeOutput.played) == 2))

    def test_a_bubble_while_an_answer_is_thought_of_is_not_a_part_of_the_answer(self):
        reader = self.both()
        reader.handle({"type": "chatStart"})
        reader.handle(bubble("ん、何？"))
        reader.handle({"type": "chatNext", "answer": 7})
        self.assertTrue(wait_until(lambda: len(self.lines("played")) == 1))
        self.assertTrue(reader.chat)
        self.assertEqual((reader.played, reader.feelings), (0, []))
        reader.handle({"type": "chatFinish", "text": "おかえり。今日は何をしてたの？"})
        self.assertTrue(wait_until(lambda: len(self.lines("played")) == 3 and not reader.chat))

    def test_a_bubble_that_cannot_be_made_does_not_end_the_answer_or_mark_it(self):
        reader = self.both(stand_ins.StuckEngine())
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatNext", "answer": 7})
        reader.handle(bubble("ん、何？"))
        self.assertTrue(wait_until(lambda: self.lines("failed") and not reader.jobs and reader.rendering is None))
        self.assertEqual(reader.played, 0)
        self.assertNotIn("skipped", self.out.getvalue())

    # not one of the recordings, so that it is made
    LISTEN = {"type": "bubble", "text": "聞き比べの一文です。", "style": "neutral"}

    def test_listen_is_not_stopped_while_made_or_sounding_by_what_the_app_hears(self):
        for by in ("heard", "talked_over"):
            FakeOutput.hold = True
            engine = HeldEngine()
            reader = self.both(engine)
            made = len(FakeOutput.played)
            reader.handle(self.LISTEN)
            reader.handle({"type": "stop", "by": by})  # while it is made
            engine.go.set()
            self.assertTrue(wait_until(lambda: len(FakeOutput.played) == made + 1 and reader.output is not None), by)
            reader.handle({"type": "hush", "on": True})
            reader.handle({"type": "stop", "by": by})  # while it sounds
            self.assertIsNotNone(reader.output)
            self.assertEqual(reader.hushed_until, 0.0)
            turn = reader.turn
            self.finish()
            self.assertTrue(wait_until(lambda: reader.output is None and not reader.playing))
            self.assertEqual(reader.turn, turn)
        self.assertFalse(self.lines("dropped"))
        self.assertTrue(any("by=talked_over" in line for line in self.lines("kept")))

    def test_the_key_stops_listen_and_what_the_app_hears_stops_a_bubble(self):
        for message, by in ((self.LISTEN, "key"), (self.LISTEN, None), (bubble("ねえねえ。"), "heard")):
            FakeOutput.hold = True
            reader = self.both()
            made = len(FakeOutput.played)
            reader.handle(message)
            self.assertTrue(wait_until(lambda: len(FakeOutput.played) == made + 1 and reader.output is not None), by)
            turn = reader.turn
            reader.handle({"type": "stop", "by": by} if by else {"type": "stop"})
            self.assertEqual(reader.turn, turn + 1, by)
            self.finish()
        self.assertTrue(any("by=heard" in line for line in self.lines("dropped")))

    def test_an_answer_that_has_begun_is_never_touched(self):
        for queue in ("next", "more", "light"):
            engine = HeldEngine()
            reader = self.both(engine)
            reader.handle({"type": "chatStart"})
            reader.handle({"type": "chatNext"})
            reader.handle({"type": "chatDelta", "text": "おかえり。"})
            turn = reader.turn
            reader.handle(bubble("ひとつめ。", queue))
            reader.handle({"type": "chatFinish", "text": "おかえり。今日は何をしてたの？"})
            reader.handle(bubble("ふたつめ。", queue))
            self.assertEqual(reader.turn, turn)
            engine.go.set()
            self.assertTrue(wait_until(lambda: not reader.chat))
            self.assertEqual(engine.made, ["おかえり。", "今日は何をしてたの？"])

    def test_a_bubble_still_being_made_gives_way_to_a_newer_one(self):
        engine = HeldEngine()
        reader = self.both(engine)
        reader.handle(bubble("ひとつめ。"))
        self.assertTrue(wait_until(lambda: reader.rendering is not None))
        reader.handle(bubble("ふたつめ。"))
        engine.go.set()
        self.assertTrue(wait_until(lambda: self.lines("played")))
        self.assertFalse(wait_until(lambda: len(self.lines("played")) > 1, 0.2))
        self.assertIn(" id=2.", self.lines("play")[0])

    def test_a_bubble_made_behind_one_that_sounds_gives_way_too(self):
        for chat in (False, True):  # beside an answer that is thought of, the answer must stay whole
            self.log.seek(0)
            self.log.truncate()
            FakeOutput.played, FakeOutput.hold = [], True
            engine = HeldEngine()
            engine.go.set()
            reader = self.both(engine)
            if chat:
                reader.handle({"type": "chatStart"})
            reader.handle(bubble("ひとつめ。"))
            self.assertTrue(wait_until(lambda: reader.output is not None))
            engine.go.clear()
            reader.handle(bubble("ふたつめ。"))
            self.assertTrue(wait_until(lambda: reader.rendering is not None))
            reader.handle(bubble("みっつめ。"))
            self.assertIsNotNone(reader.output)  # the first still sounds
            engine.go.set()
            self.assertTrue(wait_until(lambda: len(reader.clips) == 1))
            self.finish()
            self.assertTrue(wait_until(lambda: len(self.lines("played")) == 2))
            if chat:
                reader.handle({"type": "chatNext"})
                reader.handle({"type": "chatFinish", "text": "おかえり。"})
                self.assertTrue(wait_until(lambda: not reader.chat))
            self.assertEqual(len(FakeOutput.played), 3 if chat else 2)
            self.assertTrue(all("end=whole" in line for line in self.lines("played")))

    def test_a_bubble_is_said_while_an_answer_works_in_silence(self):
        """The brain said "I'll try" and now uses a tool: a question in a bubble is not lost."""
        reader = self.both()
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatNext"})
        reader.handle({"type": "chatDelta", "text": "やってみるね。"})
        self.assertTrue(wait_until(lambda: len(self.lines("played")) == 1 and not reader.playing))
        reader.handle(bubble("送ってもいい？"))
        self.assertTrue(wait_until(lambda: len(self.lines("played")) == 2 and not reader.playing))
        self.assertTrue(reader.chat)
        reader.handle({"type": "chatFinish", "text": "やってみるね。できたよ。"})
        self.assertTrue(wait_until(lambda: not reader.chat))
        self.assertEqual(self.engine.made, ["やってみるね。", "送ってもいい？", "できたよ。"])

    def test_every_sentence_of_a_bubble_waits_for_the_model(self):
        now = [stand_ins.voice.time.monotonic()]
        reader = self.reader()
        clock = stand_ins.types.SimpleNamespace(**{name: getattr(stand_ins.time, name) for name in ("sleep", "strftime", "localtime", "time")},
                                                monotonic=lambda: now[0])
        self.addCleanup(setattr, stand_ins.voice, "time", stand_ins.voice.time)
        stand_ins.voice.time = clock

        def load(_root):
            now[0] += 20  # longer than a bubble waits
            return self.engine

        reader.load_engine = load
        reader.handle(bubble("ひとつめ。ふたつめ。"))
        stand_ins.Thread(target=reader.render_loop, args=(self.root,), daemon=True).start()
        self.assertTrue(wait_until(lambda: len(self.lines("played")) == 2))
        self.assertFalse(self.lines("dropped"))

    def test_an_answer_takes_over_from_a_bubble(self):
        FakeOutput.hold = True
        reader = self.both()
        reader.handle(bubble("ひとつめ。"))
        self.assertTrue(wait_until(lambda: reader.output is not None))
        reader.handle({"type": "chatStart"})
        self.assertTrue(wait_until(lambda: reader.output is None))
        self.assertIn("end=stopped", self.lines("played")[0])


if __name__ == "__main__":
    unittest.main()
