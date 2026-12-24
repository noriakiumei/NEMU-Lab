"""No voice was heard and the log said nothing (NEMU-Lab #74). Against stand-ins: no model, no sound, no Windows.

Run with Python 3.12 or later:  python -B -m unittest tests/voice_silence_test.py   (in app/)"""
from array import array
from contextlib import redirect_stderr, redirect_stdout
import importlib.util
import io
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory
from threading import Thread
import time
import types
import unittest
import wave as wav

spec = importlib.util.spec_from_file_location(
    "irodori_voice", Path(__file__).resolve().parents[1] / "src-tauri/voice/irodori_voice.py",
)
voice = importlib.util.module_from_spec(spec)
sys.modules.setdefault(spec.name, voice)
spec.loader.exec_module(voice)

RECORDED = "さっきの作業、終わったよ。"  # the line of the settings' "listen" button
SECRET = "ひみつのことば"
LONG = "今日はね、朝からずっとひなたにいて、雲が流れていくのを見ていたら、眠っちゃってたんだ。"


def wave_of(level, seconds=0.2, rate=48000):
    """A 16-bit mono wave whose samples are all `level` (0 is silence)."""
    out = io.BytesIO()
    with wav.open(out, "wb") as clip:
        clip.setnchannels(1)
        clip.setsampwidth(2)
        clip.setframerate(rate)
        clip.writeframes(array("h", [level] * int(rate * seconds)).tobytes())
    return out.getvalue()


def wait_until(check, seconds=5):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if check():
            return True
        time.sleep(0.01)
    return False


class FakeOutput:
    """Stands in for WindowsOutput: every clip "plays" at once and is remembered."""
    played = []
    error = None
    hold = False  # True: a clip keeps sounding until it is stopped

    def __init__(self, data, volume=1.0):
        if FakeOutput.error:
            raise OSError(FakeOutput.error)
        self.volume, self.rate = volume, 48000
        self.header = types.SimpleNamespace(flags=0)
        self.length = voice.wave_seconds(data)
        self.fed = []  # the pieces of a clip that was still arriving (#78)

    def feed(self, pcm):
        self.fed.append(pcm)

    def finished(self):
        return bool(self.header.flags & 1)

    def start(self):
        FakeOutput.played.append(self)
        self.header.flags = 0 if FakeOutput.hold else 1  # WHDR_DONE

    def stop(self):
        pass

    def close(self):
        pass

    def seconds(self):
        return self.length

    def app_volume(self):
        return 1.0

    def at_sound(self):
        return True


class FakeEngine:
    def __init__(self, level=8000):
        self.level, self.made = level, []

    def render(self, text, style):
        self.made.append(text)
        return wave_of(self.level)

    def close(self):
        pass


class StyleEngine(FakeEngine):
    """Keeps the way each line was asked to be said."""

    def render(self, text, style):
        self.made.append((text, style))
        return wave_of(self.level)


class StuckEngine(FakeEngine):
    """A speech.cpp that never answers a line."""

    def render(self, text, style):
        raise TimeoutError("speech.cpp did not answer")


PIECE = array("h", [8000] * 4800).tobytes()  # 0.1 s


class StreamingEngine:
    """Stands in for speech.cpp on a GPU: a line's sound comes in pieces, and the first one comes early."""
    streams = True

    def __init__(self, pieces=3, fail_after=None, wait=None):
        self.pieces, self.fail_after, self.wait, self.made = pieces, fail_after, wait, []

    def render(self, text, style, early=None, piece_of_sentence=False):
        self.made.append(text)
        stream = None
        for index in range(self.pieces):
            if index == 0:
                stream = early() if early else None
            if stream:
                stream.feed(PIECE)
            if self.fail_after == index:
                if stream:
                    stream.close()
                raise RuntimeError("speech.cpp stopped")
            if self.wait:
                self.wait()
        whole = voice.pcm_wave(PIECE * self.pieces)
        if stream:
            stream.close(whole)
        return whole

    def close(self):
        pass


class SilenceTests(unittest.TestCase):
    def setUp(self):
        assets = TemporaryDirectory()
        self.addCleanup(assets.cleanup)
        self.root = Path(assets.name)
        (self.root / "presets.json").write_text(
            '[{"text":"%s","style":"neutral","file":"finished.wav"}]' % RECORDED, encoding="utf-8",
        )
        (self.root / "finished.wav").write_bytes(wave_of(6000))
        FakeOutput.played, FakeOutput.error, FakeOutput.hold = [], None, False
        self.device = (0.5, False)
        for name, stand_in in (("WindowsOutput", FakeOutput), ("device_volume", lambda: self.device)):
            self.addCleanup(setattr, voice, name, getattr(voice, name))
            setattr(voice, name, stand_in)
        self.addCleanup(setattr, voice, "notes_written", 0)
        self.log, self.out = io.StringIO(), io.StringIO()
        for redirect in (redirect_stderr(self.log), redirect_stdout(self.out)):
            redirect.__enter__()
            self.addCleanup(redirect.__exit__, None, None, None)

    def reader(self, speech=None, engine=None, loops=("play",)):
        reader = voice.Reader(self.root, self.root / "reference.pt", speech)
        self.engine = engine or FakeEngine()
        reader.load_engine = lambda _root: self.engine
        if "play" in loops:
            Thread(target=reader.play_loop, daemon=True).start()
        if "render" in loops:
            Thread(target=reader.render_loop, args=(self.root,), daemon=True).start()
        return reader

    def lines(self, event, least=0):
        """`least`: wait for so many lines first. A thread changes its state a moment before it writes the line."""
        if least:
            wait_until(lambda: len(self.lines(event)) >= least)
        return [line for line in self.log.getvalue().splitlines() if line.split()[2:3] == [event]]

    # --- the "listen" button ----------------------------------------------------------------------------------

    def test_the_listen_button_sounds_while_an_answer_is_being_prepared(self):
        """Before: the first answer took a minute to load the model, and every press was dropped without a word."""
        reader = self.reader()
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "bubble", "text": RECORDED, "style": "neutral"})
        self.assertTrue(wait_until(lambda: len(FakeOutput.played) == 1))
        self.assertTrue(wait_until(lambda: reader.output is None))
        # the answer is still expected, and the recorded line was not counted as a part of it
        self.assertTrue(reader.chat)
        self.assertEqual(reader.played, 0)
        reader.handle({"type": "chatNext"})
        reader.handle({"type": "chatFinish", "text": "おかえり。"})
        self.assertEqual([job.key[0] for job in reader.jobs], ["おかえり。"])
        self.assertTrue(reader.chat)
        self.assertFalse(self.lines("dropped"))

    def test_the_answer_ends_as_before_after_a_listen_in_the_middle(self):
        reader = self.reader(loops=("play", "render"))
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "bubble", "text": RECORDED, "style": "neutral"})
        reader.handle({"type": "chatNext"})
        reader.handle({"type": "chatFinish", "text": "おかえり。今日は何をしてたの？"})
        self.assertTrue(wait_until(lambda: len(FakeOutput.played) == 3 and not reader.chat))
        self.assertEqual(self.engine.made, ["おかえり。", "今日は何をしてたの？"])
        # afterwards the button is an ordinary bubble again
        reader.handle({"type": "bubble", "text": RECORDED, "style": "neutral"})
        self.assertTrue(wait_until(lambda: len(FakeOutput.played) == 4))

    def test_a_line_that_must_be_made_is_still_dropped_during_an_answer_but_the_log_says_so(self):
        reader = self.reader()
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "bubble", "text": "録音にない文だよ。", "style": "neutral"})
        time.sleep(0.1)
        self.assertFalse(FakeOutput.played)
        self.assertFalse(reader.jobs)
        self.assertIn("reason=answer_in_progress", self.lines("dropped")[0])

    def test_the_listen_button_does_not_cut_into_a_clip_that_sounds(self):
        reader = self.reader(loops=())
        reader.handle({"type": "chatStart"})
        reader.output = object()  # a clip of the answer is sounding
        reader.handle({"type": "bubble", "text": RECORDED, "style": "neutral"})
        self.assertFalse(reader.clips)
        self.assertIn("reason=answer_in_progress", self.lines("dropped")[0])

    def test_a_chat_that_never_answers_does_not_leave_the_button_dead(self):
        """The app sends chatStop when the AI could not start (chat/mod.rs): after it the button is a bubble again."""
        reader = self.reader()
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatStop"})
        self.assertFalse(reader.chat)
        reader.handle({"type": "bubble", "text": RECORDED, "style": "neutral"})
        self.assertTrue(wait_until(lambda: len(FakeOutput.played) == 1))

    # --- the first answer ---------------------------------------------------------------------------------------

    def test_warm_makes_the_speech_cpp_voice_file_before_the_first_answer(self):
        """Before: it was made inside the first answer, which stayed silent for a minute or more."""
        made = []
        self.addCleanup(setattr, voice, "speech_voice_file", voice.speech_voice_file)
        voice.speech_voice_file = lambda exe, model, recording, cache, name=None: made.append((exe, model, cache)) or recording
        reader = self.reader({"exe": "speech.exe", "model": "m.gguf", "device": "cpu", "cache": "c"}, loops=("render",))
        loaded = []
        reader.load_engine = lambda _root: loaded.append(list(made)) or self.engine
        reader.handle({"type": "warm"})
        self.assertTrue(wait_until(lambda: made))
        self.assertEqual(made, [("speech.exe", "m.gguf", "c")])
        # #78: the model loads at the start too (9-28 s on the GPU), after the voice file, and stays loaded
        self.assertTrue(wait_until(lambda: reader.engine is self.engine))
        self.assertEqual(loaded, [[("speech.exe", "m.gguf", "c")]])
        self.assertIsNone(voice.SPEECH_IDLE_SECONDS)

    def test_rest_lets_the_speech_cpp_model_go_after_a_quiet_time_and_loads_it_again(self):
        """NEMU-Lab #155: the settings choose how long a quiet time lets the model (about 2 GB) go. Not chosen: kept."""
        self.addCleanup(setattr, voice, "speech_voice_file", voice.speech_voice_file)
        voice.speech_voice_file = lambda exe, model, recording, cache, name=None: recording
        reader = self.reader({"exe": "speech.exe", "model": "m.gguf", "device": "cpu", "cache": "c"}, loops=("render",))
        loads = []
        reader.load_engine = lambda _root: loads.append(1) or self.engine
        reader.handle({"type": "warm"})
        self.assertTrue(wait_until(lambda: reader.engine is self.engine))
        time.sleep(0.3)
        self.assertIs(reader.engine, self.engine)  # kept while nothing was chosen
        reader.handle({"type": "rest", "seconds": 0.2})
        self.assertTrue(wait_until(lambda: reader.engine is None))
        self.assertIn("reason=idle", self.lines("engine", least=3)[-1])  # loading, ready, unloaded
        # changing a setting sends "warm" again: that alone does not bring the 2 GB back
        reader.handle({"type": "rest", "seconds": None})
        reader.handle({"type": "warm"})
        time.sleep(0.3)
        self.assertIsNone(reader.engine)
        self.assertEqual(len(loads), 1)
        # the next line loads it again and is made; a slow loading is not counted against the bubble's 15 s
        def slow(_root):
            time.sleep(0.4)
            loads.append(1)
            return self.engine
        reader.load_engine = slow
        asked = time.monotonic()
        reader.handle({"type": "bubble", "text": "ひさしぶりに話すよ。", "style": "neutral"})
        self.assertTrue(wait_until(lambda: reader.clips))
        self.assertEqual(len(loads), 2)
        self.assertGreater(reader.clips[0][0].expiry, asked + 15 + 0.3)
        self.assertEqual(self.engine.made, ["ひさしぶりに話すよ。"])
        time.sleep(0.3)
        self.assertIs(reader.engine, self.engine)  # "do not let it go" again

    def test_warm_prepares_nothing_for_irodori(self):
        reader = self.reader(loops=())
        voice.GPU = False
        reader.handle({"type": "warm"})
        self.assertFalse(reader.prepare)
        self.assertFalse(reader.preload)

    # --- the first words of an answer (#78) ----------------------------------------------------------------------

    def answer(self, reader, text):
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatNext"})
        reader.handle({"type": "chatFinish", "text": text})

    def test_a_long_first_sentence_sounds_its_head_first_and_the_answer_ends_after_the_rest(self):
        engine = FakeEngine()
        reader = self.reader({"exe": "s", "model": "m", "device": "cpu", "cache": ""}, engine, loops=("play", "render"))
        self.answer(reader, LONG + "またね。")
        self.assertTrue(wait_until(lambda: len(FakeOutput.played) == 3 and not reader.chat))
        self.assertEqual(engine.made, ["今日はね、朝からずっとひなたにいて、", "雲が流れていくのを見ていたら、眠っちゃってたんだ。", "またね。"])

    # --- a GPU that stops answering (#80) --------------------------------------------------------------------------

    def stuck_then_fine(self, stalls):
        """A reader whose first `stalls` engines never answer (as a stuck GPU), and the ones after them do."""
        loaded = []

        def load(_root):
            engine = StuckEngine() if len(loaded) < stalls else StyleEngine()
            engine.device = "gpu" if reader.speech["device"] != "cpu" else "cpu"
            loaded.append(engine)
            return engine

        reader = self.reader({"exe": "s", "model": "m", "device": "auto", "cache": ""}, loops=("play", "render"))
        reader.load_engine = load
        return reader, loaded

    def test_a_line_the_gpu_never_answered_is_made_again_and_not_lost(self):
        reader, loaded = self.stuck_then_fine(1)
        self.answer(reader, "おかえり。またね。")
        self.assertTrue(wait_until(lambda: len(FakeOutput.played) == 2 and not reader.chat))
        self.assertEqual([text for text, _ in loaded[1].made], ["おかえり。", "またね。"])
        self.assertEqual(len(self.lines("retry")), 1)
        self.assertEqual(reader.speech["device"], "auto")  # once is not a reason to leave the GPU

    def test_the_cpu_makes_the_voice_after_the_gpu_got_stuck_twice(self):
        reader, loaded = self.stuck_then_fine(2)
        self.answer(reader, "おかえり。")
        self.assertTrue(wait_until(lambda: not reader.chat))
        self.assertEqual(len(FakeOutput.played), 0)  # this line was tried twice: it is skipped, the text is on the screen
        self.answer(reader, "またね。")
        self.assertTrue(wait_until(lambda: len(FakeOutput.played) == 1 and not reader.chat))
        self.assertEqual((reader.speech["device"], loaded[2].device), ("cpu", "cpu"))
        self.assertIn("step=gpu error=stalled", self.log.getvalue())

    # --- the feeling of a sentence (#82) ------------------------------------------------------------------------

    def styles(self, text, **said_by_the_app):
        engine = StyleEngine()
        reader = self.reader({"exe": "s", "model": "m", "device": "cpu", "cache": ""}, engine, loops=("play", "render"))
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatNext", **said_by_the_app})
        reader.handle({"type": "chatFinish", "text": text})
        self.assertTrue(wait_until(lambda: not reader.chat))
        return engine.made

    def test_each_sentence_of_an_answer_is_said_in_the_feeling_its_words_show(self):
        self.assertEqual(self.styles("やった、できたね！おかえり。ふふ、それおもしろいね。"), [
            ("やった、できたね！", "joy"), ("おかえり。", "neutral"), ("ふふ、それおもしろいね。", "laugh")])

    def test_an_answer_does_not_swing_from_a_bright_feeling_to_a_quiet_one(self):
        self.assertEqual([style for _, style in self.styles("やった、できたね！それは悲しいね。")], ["joy", "neutral"])

    def test_the_pieces_of_a_cut_sentence_share_its_feeling(self):
        made = self.styles("えっ、そんなにたくさん、ひとりで全部やってくれたの、すごいね！")
        self.assertGreater(len(made), 1)
        self.assertEqual({style for _, style in made}, {"surprise"})

    def test_the_app_can_say_how_she_feels_and_a_new_answer_starts_afresh(self):
        self.assertEqual(self.styles("おかえり。", sleepiness=0.8), [("おかえり。", "drowsy")])
        self.assertEqual(self.styles("おかえり。", mood="sad"), [("おかえり。", "sad")])
        self.assertEqual(self.styles("おかえり。"), [("おかえり。", "neutral")])

    def test_a_recorded_line_and_nelka_keep_their_own_way(self):
        self.assertEqual(self.styles(RECORDED + "やった！"), [("やった！", "joy")])  # the recorded one is played, not made
        self.assertEqual(len(FakeOutput.played), 2)
        # Nelka's line is no feeling of NEMU.'s, and the model on this PC (which has NEMU.'s voices alone) never makes it:
        # before, a model loading for the answer was given her line, failed on it and was closed
        self.assertEqual(self.styles("やった！", nelka=True), [])
        self.assertTrue(wait_until(lambda: any("no_voice_for_nelka" in line for line in self.lines("dropped"))))

    def test_only_the_first_sentence_of_an_answer_is_cut(self):
        engine = FakeEngine()
        reader = self.reader({"exe": "s", "model": "m", "device": "cpu", "cache": ""}, engine, loops=("play", "render"))
        self.answer(reader, "うん。" + LONG)
        self.assertTrue(wait_until(lambda: len(FakeOutput.played) == 2 and not reader.chat))
        self.assertEqual(engine.made, ["うん。", LONG])

    def test_irodori_lines_are_not_cut(self):
        engine = FakeEngine()
        reader = self.reader(None, engine, loops=("play", "render"))
        self.answer(reader, LONG)
        self.assertTrue(wait_until(lambda: len(FakeOutput.played) == 1 and not reader.chat))
        self.assertEqual(engine.made, [LONG])

    # --- a line starts at its first sound (#78) --------------------------------------------------------------------

    def test_a_line_starts_at_its_first_piece_and_gets_the_rest(self):
        engine = StreamingEngine(pieces=3)
        reader = self.reader({"exe": "s", "model": "m", "device": "auto", "cache": ""}, engine, loops=("play", "render"))
        self.answer(reader, "おかえり。")
        self.assertTrue(wait_until(lambda: len(FakeOutput.played) == 1 and not reader.chat))
        output = FakeOutput.played[0]
        self.assertAlmostEqual(output.length, 0.1, places=2)  # it started with the first piece alone
        self.assertEqual(output.fed, [PIECE, PIECE])  # and was given the other two, once each
        self.assertIn("stream=yes", self.lines("play", least=1)[0])
        # the whole line is remembered: said again, it plays from memory as one clip
        self.answer(reader, "おかえり。")
        self.assertTrue(wait_until(lambda: len(FakeOutput.played) == 2 and not reader.chat))
        self.assertAlmostEqual(FakeOutput.played[1].length, 0.3, places=2)
        self.assertEqual(engine.made, ["おかえり。"])

    def test_the_next_line_waits_as_a_stream_behind_the_one_that_sounds(self):
        FakeOutput.hold = True
        gate = []
        engine = StreamingEngine(pieces=3, wait=lambda: wait_until(lambda: gate, 5))
        reader = self.reader({"exe": "s", "model": "m", "device": "auto", "cache": ""}, engine, loops=("play", "render"))
        self.answer(reader, "おかえり。今日は何をしてたの？")
        gate.append(1)  # the first line arrives whole, and still sounds
        self.assertTrue(wait_until(lambda: len(engine.made) == 2 and len(reader.clips) == 1))
        self.assertEqual(len(FakeOutput.played), 1)
        # the second joined at its first piece: it starts the moment the first ends, not when all of it is made
        self.assertIsInstance(reader.clips[0][1], voice.Stream)
        FakeOutput.hold = False
        FakeOutput.played[0].header.flags = 1  # the first ends
        self.assertTrue(wait_until(lambda: len(FakeOutput.played) == 2 and not reader.chat))
        self.assertEqual(reader.played, 0)  # both counted once, then the answer ended
        self.assertEqual(len(self.lines("played", least=2)), 2)

    def test_a_line_that_fails_after_it_started_ends_and_the_answer_goes_on(self):
        engine = StreamingEngine(pieces=3, fail_after=1)
        reader = self.reader({"exe": "s", "model": "m", "device": "auto", "cache": ""}, engine, loops=("play", "render"))
        self.answer(reader, "おかえり。")
        self.assertTrue(wait_until(lambda: len(FakeOutput.played) == 1 and not reader.chat))
        self.assertEqual(reader.played, 0)  # counted once, then the answer ended and the counts were cleared
        self.assertTrue(self.lines("failed", least=1))
        engine.fail_after = None
        self.answer(reader, "つぎの返事だよ。")
        self.assertTrue(wait_until(lambda: len(FakeOutput.played) == 2 and not reader.chat))

    def test_a_stop_ends_a_line_that_is_still_arriving(self):
        FakeOutput.hold = True
        gate = []
        engine = StreamingEngine(pieces=3, wait=lambda: wait_until(lambda: gate, 5))
        reader = self.reader({"exe": "s", "model": "m", "device": "auto", "cache": ""}, engine, loops=("play", "render"))
        self.answer(reader, "おかえり。")
        self.assertTrue(wait_until(lambda: len(FakeOutput.played) == 1))
        reader.handle({"type": "chatStop"})
        gate.append(1)
        self.assertTrue(wait_until(lambda: reader.output is None and not reader.clips))
        self.assertIn("end=stopped", self.lines("played", least=1)[0])
        FakeOutput.hold = False
        engine.wait = None
        self.answer(reader, "つぎの返事だよ。")
        self.assertTrue(wait_until(lambda: len(FakeOutput.played) == 2 and not reader.chat))

    # --- the log ------------------------------------------------------------------------------------------------

    def test_the_log_follows_a_line_from_the_request_to_the_end_without_its_words(self):
        reader = self.reader(loops=("play", "render"))
        reader.handle({"type": "cloud", "key": "sk-secret-key", "voice": "voiceid", "nelka": ""})
        reader.handle({"type": "cloud", "key": "", "voice": "", "nelka": ""})
        reader.handle({"type": "volume", "volume": 0.5})
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatNext"})
        reader.handle({"type": "chatDelta", "text": SECRET})
        reader.handle({"type": "chatFinish", "text": SECRET + "。"})
        self.assertTrue(wait_until(lambda: self.lines("played")))
        log = self.log.getvalue()
        for event in ("request", "queued", "engine", "made", "play", "played"):
            self.assertTrue(self.lines(event), event)
        self.assertNotIn(SECRET, log)
        self.assertNotIn("sk-secret-key", log)
        self.assertNotIn("voiceid", log)
        name = self.lines("queued")[0].split("id=")[1].split()[0]
        made, play, played = self.lines("made")[0], self.lines("play")[0], self.lines("played")[0]
        for line in (made, play, played):
            self.assertIn(f"id={name} ", line + " ")
        self.assertIn("source=live", made)
        self.assertIn("length=0.2", made)
        self.assertIn("peak=0.2441", made)  # 8000 / 32768
        self.assertIn("volume=0.5 peak=0.1221", play)  # what goes to Windows, after the app's own volume
        self.assertIn("device=0.5 muted=no", play)
        self.assertIn("end=whole", played)
        self.assertIn("pieces=1", [line for line in self.lines("request") if "type=chatFinish" in line][0])

    def test_a_muted_or_zero_device_is_named_in_the_log(self):
        for device in ((0.0, False), (0.4, True)):
            self.device = device
            reader = self.reader()
            reader.handle({"type": "bubble", "text": RECORDED, "style": "neutral"})
            self.assertTrue(wait_until(lambda: self.lines("played")))
            self.assertTrue(self.lines("quiet_device"), device)
            self.log.truncate(0)
            self.log.seek(0)

    def test_a_silent_clip_from_the_engine_is_named_in_the_log(self):
        reader = self.reader(engine=FakeEngine(level=0), loops=("play", "render"))
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatFinish", "text": "おかえり。"})
        self.assertTrue(wait_until(lambda: self.lines("played")))
        self.assertEqual(["step=made" in line or "step=play" in line for line in self.lines("silent")], [True, True])

    def test_volume_zero_is_named_as_silent(self):
        reader = self.reader()
        reader.handle({"type": "volume", "volume": 0})
        reader.handle({"type": "bubble", "text": RECORDED, "style": "neutral"})
        self.assertTrue(wait_until(lambda: self.lines("played")))
        self.assertIn("volume=0.0", self.lines("silent")[0])

    def test_a_windows_error_is_logged_with_its_number_and_the_answer_still_ends(self):
        FakeOutput.error = "Windows wave output error 2 (waveOutOpen)"
        reader = self.reader(loops=("play", "render"))
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatFinish", "text": "おかえり。"})
        self.assertTrue(wait_until(lambda: not reader.chat))
        self.assertIn("error_2_(waveOutOpen)", self.lines("play_error", least=1)[0])

    def test_a_stop_while_a_clip_sounds_is_logged_as_stopped(self):
        FakeOutput.hold = True
        reader = self.reader()
        reader.handle({"type": "bubble", "text": RECORDED, "style": "neutral"})
        self.assertTrue(wait_until(lambda: reader.output is not None))
        reader.handle({"type": "stop"})
        self.assertTrue(wait_until(lambda: self.lines("played")))
        self.assertIn("end=stopped", self.lines("played", least=1)[0])
        self.assertNotIn("heard=", self.lines("played")[0])
        self.assertIn("reason=stop", self.lines("dropped")[0])
        self.assertEqual(len(FakeOutput.played), 1)  # and it is not played again

    def test_dropped_lines_say_why(self):
        reader = self.reader(loops=())
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatFinish", "text": "おかえり。今日は何をしてたの？"})
        reader.handle({"type": "stop"})
        self.assertIn("lines=2 reason=stop", self.lines("dropped")[0])
        # a bubble that waited too long for its voice (15 s) is dropped by the play loop
        reader = self.reader()
        job = voice.Job(reader.turn, (RECORDED, "neutral"), time.monotonic() - 20, time.monotonic() - 5, "9.9")
        with reader.changed:
            reader.clips.append((job, wave_of(6000), "live"))
            reader.changed.notify_all()
        self.assertTrue(wait_until(lambda: any("id=9.9" in line for line in self.lines("dropped"))))
        self.assertIn("reason=too_late", self.lines("dropped")[-1])
        self.assertFalse(FakeOutput.played)

    def test_a_long_run_does_not_fill_the_disk(self):
        voice.notes_written = voice.NOTE_LIMIT
        voice.note("queued", id="1.1")
        voice.note("queued", id="1.2")
        voice.note("dropped", id="1.3", reason="stop")
        log = self.log.getvalue()
        self.assertEqual(log.count("queued"), 0)
        self.assertEqual(log.count("only what goes wrong"), 1)
        self.assertIn("dropped id=1.3", log)

    def test_loudness_is_the_peak_and_the_rms(self):
        self.assertEqual(voice.loudness(wave_of(16384)), (0.5, 0.5))
        self.assertEqual(voice.loudness(wave_of(0)), (0.0, 0.0))
        self.assertIsNone(voice.loudness(b"not a wave"))


class DeviceVolumeTests(unittest.TestCase):
    def test_it_reads_a_volume_and_a_mute_flag_or_nothing(self):
        found = voice.device_volume()
        if found is not None:
            level, muted = found
            self.assertTrue(0.0 <= level <= 1.0)
            self.assertIsInstance(muted, bool)

    def test_it_only_calls_the_two_reading_places_of_the_table(self):
        """9 and 15 read. 7 and 14 would set the volume and the mute of the whole PC: they must never appear."""
        source = Path(voice.__file__).read_text(encoding="utf-8")
        body = source[source.index("def device_volume"):source.index("class Reader")]
        calls = {int(slot) for slot in re.findall(r"com_call\(\w+, (\d+)", body)}
        self.assertEqual(sorted(calls), [2, 3, 4, 9, 15])



class QuickStartTests(unittest.TestCase):
    """#78, #84: where a long first sentence is made in two."""

    def test_a_long_first_sentence_is_cut_once_at_the_end_of_a_clause(self):
        # not after every comma: the head is as long as still starts in time, and the rest is made while it sounds
        self.assertEqual(voice.quick_start(LONG), ["今日はね、朝からずっとひなたにいて、", "雲が流れていくのを見ていたら、眠っちゃってたんだ。"])

    def test_short_sentences_and_sentences_without_a_comma_stay_whole(self):
        for text in ("おかえり。今日は何をしてたの？", "それ、私も一緒に考えてみたいな。", "あ" * 40 + "。",
                     "そっか、今日はたくさんがんばったんだね、えらいなあ。"):
            self.assertEqual(voice.quick_start(text), [text])

    def test_what_is_said_in_one_breath_is_not_cut(self):
        for text, head in [
            ("えへへ、そんなふうに言ってもらえると、なんだかすごく照れちゃうな。", "えへへ、そんなふうに言ってもらえると、"),  # a laugh
            ("あ、" + "い" * 30 + "。", None),  # a syllable
            ("りんご、みかん、ぶどう、それからバナナも買ってきたから、あとでいっしょに食べようね。", "りんご、みかん、ぶどう、それからバナナも買ってきたから、"),  # a list
            ("会議は3、15、30日の3回あって、どれも午後からだから、午前中はゆっくりできるよ。", "会議は3、15、30日の3回あって、"),  # numbers
            ("さっき「あとで、ちゃんと見るね」って言ってたやつ、もう見てくれたのかなって気になってたんだ。", "さっき「あとで、ちゃんと見るね」って言ってたやつ、"),  # a quotation
        ]:
            pieces = voice.quick_start(text)
            self.assertEqual("".join(pieces), text)
            self.assertEqual(pieces[0] if len(pieces) > 1 else None, head, text)

    def test_a_slow_feeling_is_cut_less(self):
        text = "んー、まだねむいから、もうちょっとだけ寝ててもいいかな……。"
        self.assertEqual(len(text), 30)
        self.assertEqual(len(voice.quick_start(text, "neutral")), 2)
        self.assertEqual(voice.quick_start(text, "drowsy"), [text])

    def test_a_very_long_rest_is_cut_again_only_when_it_would_not_be_ready(self):
        # a 5-character head sounds for a second: 84 characters after it would not be ready, 41 are
        text = "今日はね、" + "え" * 40 + "から、" + "お" * 40 + "。"
        self.assertEqual(voice.quick_start(text), ["今日はね、", "え" * 40 + "から、", "お" * 40 + "。"])
        self.assertEqual(len(voice.quick_start("今日はね、" + "え" * 40 + "。")), 2)

    def test_a_sentence_with_no_place_to_cut_is_made_whole_and_counted_as_late(self):
        text = "あ" * 50 + "。"
        self.assertEqual(voice.quick_start(text), [text])
        self.assertTrue(voice.delivery.late(text))
        self.assertFalse(voice.delivery.late("おかえり。"))
        self.assertFalse(voice.delivery.late(LONG))


if __name__ == "__main__":
    unittest.main()
