"""speech.cpp as the local voice (#12), against a stand-in worker: no model, no sound. Run with Python 3.12 or later."""
import importlib.util
import io
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Event, Thread
import time
import types
import unittest
import wave as wav

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("irodori_voice", HERE.parent / "src-tauri/voice/irodori_voice.py")
voice = importlib.util.module_from_spec(spec)
sys.modules.setdefault(spec.name, voice)
spec.loader.exec_module(voice)

FAKE = HERE / "fake_speech_worker.py"
LINE = "おかえり。今日は何をしてたの？"


def fake(mode="ok", step=0.01, seen=None):
    """A popen that starts the stand-in instead of speech.exe, with the same arguments."""
    def popen(command, **options):
        if seen is not None:
            seen.append(command)
        options["env"] = dict(options["env"], FAKE_SPEECH_MODE=mode, FAKE_SPEECH_STEP=str(step))
        options["stderr"] = subprocess.DEVNULL
        return subprocess.Popen([sys.executable, "-X", "utf8", str(FAKE), *command[1:]], **options)
    return popen


def wait_until(check, seconds=10):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if check():
            return True
        time.sleep(0.01)
    return False


class EngineTests(unittest.TestCase):
    def start(self, **options):
        seen = []
        engine = voice.SpeechCppProcess("speech.exe", "model.gguf", "sample.wav", popen=fake(seen=seen, **options.pop("fake", {})), **options)
        self.addCleanup(engine.close)
        return engine, seen

    def test_a_line_comes_back_as_a_48k_wave_and_the_text_is_not_on_the_command_line(self):
        engine, seen = self.start()
        data = engine.render(LINE, "neutral")
        with wav.open(io.BytesIO(data)) as clip:
            self.assertEqual((clip.getnchannels(), clip.getsampwidth(), clip.getframerate()), (1, 2, 48000))
            # 0.5 s of sound that stops mid-word, and the breath put after it (#82)
            self.assertAlmostEqual(clip.getnframes() / 48000, 0.5 + 0.25, places=2)
        command = seen[0]
        self.assertEqual(command[:3], ["speech.exe", "worker", "model.gguf"])
        self.assertIn("nemu=sample.wav", command)
        self.assertEqual(command[command.index("--device") + 1], "cpu")
        self.assertEqual(command[command.index("--codec-decoder") + 1], "w384-48k")
        self.assertEqual(command[command.index("--threads") + 1], str(voice.speech_threads()))
        self.assertIn("--no-warmup", command)
        self.assertFalse(any("おかえり" in part for part in command))

    def test_the_feeling_goes_to_the_worker_as_a_tag_a_way_and_a_length(self):
        engine, _ = self.start()
        sent = []
        send = engine.send
        engine.send = lambda message: sent.append(message) or send(message)
        engine.render("もうちょっとだけ、寝ててもいい……？", "drowsy")
        tag, how, length = voice.delivery.FEELINGS["drowsy"]
        self.assertEqual(sent[0]["text"], f"[{tag}]もうちょっとだけ、寝ててもいい……？")
        self.assertEqual(sent[0]["instructions"], how)
        self.assertEqual(sent[0]["duration_scale"], round(length * voice.delivery.LENGTH, 3))

    def test_a_line_can_start_at_its_first_piece(self):
        """#78: the caller gets a Stream at the first sound; every piece goes into it, and the whole clip at the end."""
        engine, _ = self.start()
        engine.device = "gpu"
        streams = []
        data = engine.render(LINE, "neutral", early=lambda: streams.append(voice.Stream()) or streams[0])
        parts, closed = streams[0].since(0)
        self.assertTrue(closed)
        self.assertEqual(len(parts), 6)  # the five pieces, and the last moments with the breath after them
        self.assertEqual(b"".join(parts), data[44:])
        self.assertEqual(streams[0].whole, data)
        # a caller that does not want the line early gets it whole, as before
        self.assertEqual(len(engine.render(LINE, "neutral", early=lambda: None)), len(data))

    def test_on_the_cpu_a_line_starts_when_the_rest_will_come_in_time(self):
        """#69: the pieces are 0.1 s of sound each. Made in 0.02 s they start it early, made in 0.4 s it waits."""
        for step, early in ((0.02, True), (0.4, False)):
            with self.subTest(step=step):
                engine, _ = self.start(fake={"step": step})
                self.assertEqual(engine.device, "cpu")
                asked = []

                def start():
                    asked.append(engine.current)
                    return voice.Stream()

                data = engine.render(LINE, "neutral", early=start)
                self.assertEqual(len(asked), 1 if early else 0)
                self.assertGreater(len(data), 44)

    def test_every_piece_held_back_is_in_the_stream(self):
        engine, _ = self.start(fake={"step": 0.02})
        stream = voice.Stream()
        data = engine.render(LINE, "neutral", early=lambda: stream)
        self.assertEqual(b"".join(stream.since(0)[0]), data[44:])
        self.assertEqual(stream.whole, data)

    def test_when_a_line_may_start(self):
        enough = voice.enough_to_start
        self.assertFalse(enough(0.5, 0, 0, 9))  # the first piece alone
        self.assertTrue(enough(1.0, 0.5, 0.3, 9))  # made well faster than it plays
        self.assertFalse(enough(1.0, 0.5, 0.5, 9))  # as fast as it plays: no room for a slower moment
        self.assertTrue(enough(3.5, 3.0, 3.0, 9))  # the same speed, and the rest comes while this plays
        self.assertFalse(enough(4.0, 3.5, 7.0, 9))  # half as fast
        self.assertFalse(enough(9.0, 8.5, 34.0, 9))  # far too slow, and longer than expected: the whole of it first
        # whatever says yes never runs dry, at the speed seen so far
        for speed in (0.4, 0.7, 1.0, 1.5):
            for total in (2.0, 5.0, 9.0):
                held, since = 0.5, 0.0
                while held < total and not enough(held, held - 0.5, since, total):
                    held, since = held + 0.5, since + 0.5 / speed
                left = max(total - held, 0)
                self.assertGreaterEqual(held + left + 1e-9, left / speed if speed < 1 else 0)

    def test_a_stopped_line_closes_its_stream_without_a_whole_clip(self):
        engine, _ = self.start(fake={"step": 0.3})
        engine.device = "gpu"
        streams = []
        Thread(target=lambda: (wait_until(lambda: streams), time.sleep(0.1), engine.cancel()), daemon=True).start()
        with self.assertRaises(voice.Cancelled):
            engine.render(LINE, "neutral", early=lambda: streams.append(voice.Stream()) or streams[0])
        self.assertTrue(streams[0].since(0)[1])
        self.assertIsNone(streams[0].whole)

    def test_the_model_stays_for_the_next_lines(self):
        engine, seen = self.start()
        for _ in range(3):
            engine.render(LINE, "neutral")
        self.assertEqual(len(seen), 1)
        self.assertIsNone(engine.child.poll())

    def test_cancel_stops_the_line_and_keeps_the_engine(self):
        engine, _ = self.start(fake={"step": 0.3})
        Thread(target=lambda: (wait_until(lambda: engine.current), time.sleep(0.05), engine.cancel()), daemon=True).start()
        started = time.monotonic()
        with self.assertRaises(voice.Cancelled):
            engine.render(LINE, "neutral")
        self.assertLess(time.monotonic() - started, 1.0)
        self.assertIsNone(engine.child.poll())
        self.assertTrue(engine.render("つぎの返事。", "neutral"))

    def test_a_worker_that_cannot_start_or_speaks_another_protocol_is_refused(self):
        for mode in ("fatal", "old"):
            with self.assertRaises(RuntimeError):
                voice.SpeechCppProcess("speech.exe", "model.gguf", "sample.wav", popen=fake(mode))

    def test_a_stuck_line_times_out_and_close_leaves_no_process(self):
        engine, _ = self.start(fake={"mode": "hang"}, line_seconds=0.3)
        with self.assertRaises(TimeoutError):
            engine.render(LINE, "neutral")
        engine.close()
        self.assertIsNotNone(engine.child.poll())

    def test_on_the_gpu_a_line_is_given_seconds_not_a_minute(self):
        engine, _ = self.start()
        self.assertEqual(engine.patience(20, False), 60)  # the CPU is slow, not stuck
        engine.device = "gpu"
        self.assertEqual(engine.patience(20, False), 7)  # to the first sound: 5 s and 0.1 s a character
        self.assertEqual(engine.patience(200, False), 25)
        self.assertEqual(engine.patience(200, True), 5)  # between the pieces
        engine.line_seconds = 2
        self.assertEqual(engine.patience(200, False), 2)

    def busy(self, share):
        """Make the PC look this busy (0 to 1) for as long as the test runs."""
        self.addCleanup(setattr, voice, "cpu_times", voice.cpu_times)
        clock = iter(range(1, 1000))
        voice.cpu_times = lambda: (lambda at: (at * (1 - share) * 100, at * 100))(next(clock))

    def test_a_slow_line_on_the_gpu_gets_more_time_only_while_other_programs_fill_the_cores(self):
        """#75: a busy PC is not a stuck GPU. The first piece comes after 0.6 s here, and 0.3 s is the patience."""
        for share, made in ((0.99, True), (0.2, False)):
            with self.subTest(busy=share):
                self.busy(share)
                engine, _ = self.start(fake={"step": 0.6})
                engine.device = "gpu"
                engine.patience = lambda chars, sounding: 0.3
                if made:
                    self.assertTrue(engine.render(LINE, "neutral"))
                else:
                    with self.assertRaises(TimeoutError):
                        engine.render(LINE, "neutral")

    def test_a_stuck_gpu_is_still_found_on_a_busy_pc(self):
        self.busy(0.99)
        engine, _ = self.start(fake={"mode": "hang"})
        engine.device = "gpu"
        engine.patience = lambda chars, sounding: 0.2
        started = time.monotonic()
        with self.assertRaises(TimeoutError):
            engine.render(LINE, "neutral")
        self.assertGreater(time.monotonic() - started, 0.5)  # 0.2 s and then two more of them

    @unittest.skipUnless(os.name == "nt", "Windows priorities")
    def test_the_voice_goes_before_programs_that_fill_the_cores_unless_it_is_turned_off(self):
        import ctypes
        kept = os.environ.pop("NEMU_SPEECH_PRIORITY", None)
        self.addCleanup(lambda: os.environ.pop("NEMU_SPEECH_PRIORITY", None) if kept is None
                        else os.environ.update(NEMU_SPEECH_PRIORITY=kept))
        ask = ctypes.windll.kernel32.GetPriorityClass
        ask.argtypes = [ctypes.c_void_p]
        self.assertEqual(ask(int(self.start()[0].child._handle)), voice.ABOVE_NORMAL)
        os.environ["NEMU_SPEECH_PRIORITY"] = "normal"
        self.assertNotEqual(ask(int(self.start()[0].child._handle)), voice.ABOVE_NORMAL)

    def test_how_busy_the_pc_was_comes_from_two_readings(self):
        self.assertEqual(voice.cpu_busy((100, 1000), (150, 2000)), 0.95)
        self.assertEqual(voice.cpu_busy(None, (1, 2)), 0.0)
        self.assertEqual(voice.cpu_busy((1, 2), (1, 2)), 0.0)

    def test_a_worker_that_dies_during_a_line_is_an_error(self):
        engine, _ = self.start(fake={"mode": "crash"})
        with self.assertRaises(voice.WorkerEnded) as caught:
            engine.render(LINE, "neutral")
        self.assertTrue(caught.exception.making)

    def test_a_worker_that_ended_while_it_waited_is_told_apart(self):
        engine, _ = self.start()
        self.assertFalse(engine.gone())
        engine.child.kill()
        engine.child.wait()
        self.assertTrue(engine.gone())
        with self.assertRaises(voice.WorkerEnded) as caught:
            for _ in range(2):  # Windows may take the first write after the end
                engine.render(LINE, "neutral")
        self.assertIsNone(engine.current)


class ReaderTests(unittest.TestCase):
    """The chat's queue with speech.cpp as the engine (the play loop is not started: no sound)."""

    def reader(self, *modes, step=0.01):
        """`modes` are those of the worker's first start, its second and so on; the last one stays."""
        modes = modes or ("ok",)
        assets = TemporaryDirectory()
        self.addCleanup(assets.cleanup)
        root = Path(assets.name)
        (root / "presets.json").write_text("[]", encoding="utf-8")
        reader = voice.Reader(root, root / "reference.pt", {"exe": "speech.exe", "model": "model.gguf", "device": "cpu"})
        self.started = []

        def popen(command, **options):
            return fake(modes[min(len(self.started), len(modes) - 1)], step, self.started)(command, **options)

        reader.load_engine = lambda _root: voice.SpeechCppProcess("speech.exe", "model.gguf", "sample.wav", popen=popen, line_seconds=2)
        self.addCleanup(reader.close_engine)
        Thread(target=reader.render_loop, args=(root,), daemon=True).start()
        return reader

    def test_the_mock_answer_is_made_once_per_sentence_in_order(self):
        reader = self.reader()
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatNext"})
        reader.handle({"type": "chatFinish", "text": LINE})
        self.assertTrue(wait_until(lambda: reader.clips))
        job, data, source = reader.clips[0]
        self.assertEqual((job.key[0], source), ("おかえり。", "live"))
        # the next sentence is made while the first one would play (one clip ahead)
        with reader.changed:
            reader.clips.popleft()
            reader.changed.notify_all()
        self.assertTrue(wait_until(lambda: reader.clips))
        self.assertEqual(reader.clips[0][0].key[0], "今日は何をしてたの？")
        self.assertEqual(len(self.started), 1)

    def test_stop_while_a_line_is_made_drops_it_and_the_next_answer_is_read(self):
        reader = self.reader(step=0.3)
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatFinish", "text": LINE})
        self.assertTrue(wait_until(lambda: reader.engine is not None and reader.engine.current))
        reader.handle({"type": "chatStop"})
        self.assertTrue(wait_until(lambda: reader.rendering is None, 2))
        time.sleep(0.4)
        self.assertFalse(reader.clips)
        self.assertFalse(reader.jobs)
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatFinish", "text": "つぎの返事。"})
        self.assertTrue(wait_until(lambda: reader.clips))
        self.assertEqual(reader.clips[0][0].key[0], "つぎの返事。")
        self.assertEqual(len(self.started), 1)  # the model was not loaded again

    def test_a_newer_answer_replaces_the_old_one(self):
        reader = self.reader(step=0.2)
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatFinish", "text": "古い返事。"})
        self.assertTrue(wait_until(lambda: reader.engine is not None and reader.engine.current))
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatFinish", "text": "新しい返事。"})
        self.assertTrue(wait_until(lambda: reader.clips))
        time.sleep(0.3)
        self.assertEqual([clip[0].key[0] for clip in reader.clips], ["新しい返事。"])

    def say(self, reader, text):
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatFinish", "text": text})

    def test_the_first_sentence_is_read_after_the_worker_ended_between_two_answers(self):
        """#96: it was skipped (the words were only on the screen) and the voice came back from the second one."""
        reader = self.reader()
        self.say(reader, "さいしょの返事。")
        self.assertTrue(wait_until(lambda: reader.clips))
        reader.engine.child.kill()
        reader.engine.child.wait()
        self.say(reader, LINE)
        self.assertTrue(wait_until(lambda: reader.clips))
        self.assertEqual(reader.clips[0][0].key[0], "おかえり。")
        self.assertEqual(len(self.started), 2)

    def test_a_sentence_is_made_again_when_the_worker_ends_while_making_it(self):
        reader = self.reader("crash", "ok")
        self.say(reader, LINE)
        self.assertTrue(wait_until(lambda: reader.clips))
        self.assertEqual(reader.clips[0][0].key[0], "おかえり。")
        self.assertEqual(len(self.started), 2)

    def test_the_worker_is_loaded_again_when_the_chat_starts_not_at_the_first_sentence(self):
        reader = self.reader()
        self.say(reader, "さいしょの返事。")
        self.assertTrue(wait_until(lambda: reader.clips))
        first = reader.engine
        first.child.kill()
        first.child.wait()
        reader.handle({"type": "chatStart"})  # the AI is still thinking: nothing to read yet
        self.assertTrue(wait_until(lambda: reader.engine not in (None, first)))
        self.assertEqual(len(self.started), 2)

    def skips(self, reader, text, finished, nelka=False):
        told = []
        self.addCleanup(setattr, voice, "skipped", voice.skipped)
        voice.skipped = lambda answer, busy: told.append((answer, busy))
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatNext", "nelka": nelka, "answer": 7})
        reader.handle({"type": "chatFinish", "text": text})
        self.assertTrue(wait_until(finished))
        return told

    def test_the_app_is_told_when_a_sentence_stays_without_a_voice(self):
        """#75: the words are on the screen and nothing is heard: the chat says so under the answer."""
        self.addCleanup(setattr, voice, "cpu_busy", voice.cpu_busy)
        for used in (0.1, 1.0):  # says whether the PC was busy, and which answer it was
            voice.cpu_busy = lambda *_: used
            reader = self.reader("crash")
            self.assertEqual(self.skips(reader, "つぎの返事。", lambda: not reader.chat), [(7, used == 1.0)])

    def test_the_app_is_told_when_a_sentence_stops_in_the_middle(self):
        reader = self.reader("late", "ok")
        load = reader.load_engine

        def streaming(root):
            engine = load(root)
            engine.streams = True
            return engine

        reader.load_engine = streaming
        told = self.skips(reader, "つぎの返事。", lambda: reader.clips and reader.clips[0][1].since(0)[1] and reader.rendering is None)
        self.assertEqual([answer for answer, _ in told], [7])

    def test_nothing_is_told_of_nelka_who_has_no_voice_here(self):
        reader = self.reader()
        reader.load_engine = lambda root: (_ for _ in ()).throw(RuntimeError("no model"))
        self.assertEqual(self.skips(reader, "つぎの返事。", lambda: not reader.chat, nelka=True), [])

    def test_nothing_is_told_when_the_sentence_was_made_again_or_stopped(self):
        reader = self.reader("crash", "ok")
        self.assertEqual(self.skips(reader, "つぎの返事。", lambda: reader.clips), [])
        reader = self.reader(step=0.3)
        self.assertEqual(self.skips(reader, "つぎの返事。", lambda: reader.engine is not None and reader.engine.current), [])
        reader.handle({"type": "chatStop"})
        self.assertTrue(wait_until(lambda: reader.rendering is None))

    def test_a_sentence_that_already_sounds_is_not_read_again_from_its_start(self):
        reader = self.reader("late", "ok")
        load = reader.load_engine

        def streaming(root):
            engine = load(root)
            engine.streams = True
            return engine

        reader.load_engine = streaming
        self.say(reader, "つぎの返事。")
        self.assertTrue(wait_until(lambda: reader.clips and reader.clips[0][1].since(0)[1] and reader.rendering is None))
        time.sleep(0.2)
        self.assertEqual((len(reader.clips), len(reader.jobs), len(self.started)), (1, 0, 1))

    def test_a_stop_while_the_worker_is_loaded_again_leaves_nothing_of_the_old_answer(self):
        reader = self.reader("crash", "ok")
        load, going, go = reader.load_engine, Event(), Event()

        def slow(root):
            if self.started:
                going.set()
                go.wait(10)
            return load(root)

        reader.load_engine = slow
        self.say(reader, "古い返事。")
        self.assertTrue(going.wait(10))
        reader.handle({"type": "chatStop"})
        go.set()
        self.assertTrue(wait_until(lambda: reader.engine is not None and reader.rendering is None))
        self.assertFalse(reader.clips or reader.jobs)
        self.say(reader, "新しい返事。")
        self.assertTrue(wait_until(lambda: reader.clips))
        self.assertEqual([clip[0].key[0] for clip in reader.clips], ["新しい返事。"])

    def test_a_gpu_that_ends_the_worker_at_every_line_is_left_for_the_cpu(self):
        reader = self.reader("crash", "crash", "ok")
        load = reader.load_engine

        def on_the_gpu(root):
            engine = load(root)
            engine.device = "gpu" if reader.speech["device"] != "cpu" else "cpu"
            return engine

        reader.speech["device"], reader.load_engine = "auto", on_the_gpu
        self.say(reader, LINE)
        self.assertTrue(wait_until(lambda: reader.clips))
        self.assertEqual((reader.speech["device"], reader.engine.device, len(self.started)), ("cpu", "cpu", 3))

    def test_a_worker_that_cannot_start_is_not_started_again_for_the_same_sentence(self):
        reader = self.reader("fatal")
        self.say(reader, "つぎの返事。")
        self.assertTrue(wait_until(lambda: self.started and not reader.chat))
        self.assertEqual(len(self.started), 1)

    def test_a_broken_engine_skips_the_line_and_sends_nothing_outside(self):
        reader = self.reader("crash")
        sent = []
        voice.urllib.request.urlopen, kept = (lambda *a, **k: sent.append(a)), voice.urllib.request.urlopen
        self.addCleanup(setattr, voice.urllib.request, "urlopen", kept)
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatFinish", "text": LINE})
        self.assertTrue(wait_until(lambda: reader.played == 2 or not reader.chat))
        self.assertFalse(reader.clips)
        self.assertFalse(sent)
        self.assertIsNone(reader.engine)
        self.assertEqual(len(self.started), 4)  # each of the two sentences is tried twice, never more

    def test_settings_come_from_the_app(self):
        kept = dict(os.environ)
        self.addCleanup(lambda: (os.environ.clear(), os.environ.update(kept)))
        os.environ.pop("NEMU_VOICE_ENGINE", None)
        self.assertIsNone(voice.speech_settings())
        os.environ.update(NEMU_VOICE_ENGINE="speechcpp", NEMU_SPEECH_EXE="a.exe", NEMU_SPEECH_MODEL="m.gguf")
        self.assertEqual(voice.speech_settings(), {"exe": "a.exe", "model": "m.gguf", "device": "auto", "cache": ""})
        os.environ["NEMU_SPEECH_DEVICE"] = "cpu"
        self.assertEqual(voice.speech_settings()["device"], "cpu")
        os.environ["NEMU_VOICE_ENGINE"] = "irodori"
        self.assertIsNone(voice.speech_settings())


class DeviceTests(unittest.TestCase):
    """#78: this PC's own GPU when it has one, else the CPU. The voice never needs a GPU."""

    def setUp(self):
        self.addCleanup(setattr, voice, "note", voice.note)
        self.notes = []
        voice.note = lambda event, **fields: self.notes.append((event, fields))

    def test_the_gpu_is_used_when_it_starts(self):
        started = []
        engine = voice.speech_engine("s.exe", "m.gguf", "v", "auto",
                                     start=lambda *a, device: started.append(device) or types.SimpleNamespace(device="gpu"))
        self.assertEqual(started, ["auto"])
        self.assertEqual(engine.device, "gpu")
        self.assertIn(("engine", {"state": "device", "device": "gpu"}), self.notes)

    def test_the_cpu_takes_over_when_the_gpu_cannot_start(self):
        started = []

        def start(*_args, device):
            started.append(device)
            if device != "cpu":
                raise RuntimeError("speech.cpp did not start: device")
            return types.SimpleNamespace(device="cpu")

        engine = voice.speech_engine("s.exe", "m.gguf", "v", "auto", start=start)
        self.assertEqual(started, ["auto", "cpu"])
        self.assertEqual(engine.device, "cpu")
        self.assertIn(("failed", {"step": "gpu", "error": "RuntimeError"}), self.notes)

    def test_a_cpu_failure_is_not_retried(self):
        def start(*_args, device):
            raise RuntimeError("model_file")

        with self.assertRaises(RuntimeError):
            voice.speech_engine("s.exe", "m.gguf", "v", "cpu", start=start)

    def test_the_worker_is_told_the_device_and_never_warms_up(self):
        commands = []

        def popen(command, **_options):
            commands.append(command)
            raise OSError("not started")

        for device in ("auto", "cpu"):
            with self.assertRaises(OSError):
                voice.SpeechCppProcess("s.exe", "m.gguf", "v", device=device, popen=popen)
        self.assertEqual([c[c.index("--device") + 1] for c in commands], ["auto", "cpu"])
        self.assertTrue(all("--no-warmup" in c for c in commands))


class VoiceFileTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.recording = self.root / "sample.wav"
        self.recording.write_bytes(b"recording")
        self.runs = []

    def run_voice(self, command, **options):
        self.runs.append(command)
        Path(command[-1]).write_bytes(b"voice")

    def test_made_once_and_kept(self):
        first = voice.speech_voice_file("speech.exe", "model.gguf", self.recording, self.root / "cache", run=self.run_voice)
        self.assertEqual(first.read_bytes(), b"voice")
        self.assertEqual(self.runs[0][:4], ["speech.exe", "voice", "model.gguf", str(self.recording)])
        again = voice.speech_voice_file("speech.exe", "model.gguf", self.recording, self.root / "cache", run=self.run_voice)
        self.assertEqual((again, len(self.runs)), (first, 1))
        # another recording or model is another voice file
        self.recording.write_bytes(b"another")
        self.assertNotEqual(voice.speech_voice_file("speech.exe", "model.gguf", self.recording, self.root / "cache", run=self.run_voice), first)

    def test_the_recording_is_used_when_the_file_cannot_be_made(self):
        def broken(command, **options):
            raise subprocess.CalledProcessError(1, command)
        self.assertEqual(voice.speech_voice_file("speech.exe", "model.gguf", self.recording, self.root / "cache", run=broken), self.recording)
        self.assertEqual(voice.speech_voice_file("speech.exe", "model.gguf", self.recording, ""), self.recording)

    def test_threads_are_two_thirds_of_the_cores_up_to_8(self):
        kept = os.environ.pop("NEMU_SPEECH_THREADS", None)
        self.addCleanup(lambda: kept is not None and os.environ.update(NEMU_SPEECH_THREADS=kept))
        self.assertEqual([voice.speech_threads(cores) for cores in (2, 4, 12, 32)], [2, 2, 8, 8])
        os.environ["NEMU_SPEECH_THREADS"] = "5"
        self.addCleanup(os.environ.pop, "NEMU_SPEECH_THREADS", None)
        self.assertEqual(voice.speech_threads(12), 5)


if __name__ == "__main__":
    unittest.main()
