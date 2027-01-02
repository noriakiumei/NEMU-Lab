"""Run with Python 3.12. Unit tests do not load the model or play sound."""
from contextlib import redirect_stderr, redirect_stdout
import importlib.util
import io
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from threading import Event, Thread, Timer
import time
import unittest
from unittest import mock


spec = importlib.util.spec_from_file_location(
    "irodori_voice", Path(__file__).resolve().parents[1] / "src-tauri/voice/irodori_voice.py",
)
voice = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = voice
spec.loader.exec_module(voice)
voice.WindowsOutput.warm = classmethod(lambda cls: None)  # chatStart must not open this PC's real sound output


class SpeechTests(unittest.TestCase):
    def setUp(self):
        assets = TemporaryDirectory()
        self.addCleanup(assets.cleanup)
        root = Path(assets.name)
        (root / "presets.json").write_text(
            '[{"text":"いたっ！","style":"happy","file":"hit.wav"}]', encoding="utf-8",
        )
        (root / "hit.wav").write_bytes(b"sample")
        self.reader = voice.Reader(root, root / "reference.pt")

    def send(self, kind, **fields):
        self.reader.handle({"type": kind, **fields})

    def test_a_stopped_answer_tells_what_sounded(self):
        with mock.patch.object(voice, "cut_report") as told:
            for kind, fields in (("chatStart", {}), ("chatNext", {"answer": 1}), ("chatDelta", {"text": "今日は晴れ。あしたは雨。"})):
                self.send(kind, **fields)
            self.reader.sounded = [(0, "前の返事。"), (1, "今日は晴れ。")]  # what the play loop notes as it starts
            self.send("stop", by="talked_over")
            told.assert_called_once_with(1, "今日は晴れ。")
            told.reset_mock()
            self.send("stop", by="key")  # nothing is being read any more
            told.assert_not_called()
            for kind, fields in (("chatStart", {}), ("chatNext", {"answer": 2}), ("chatDelta", {"text": "おやすみ。"})):
                self.send(kind, **fields)
            self.send("stop", by="off")
            told.assert_not_called()

    def test_exact_text_and_style(self):
        self.send("bubble", text="いたっ！", style="happy")
        self.assertEqual(self.reader.clips[0][1:], (b"sample", "recorded"))
        self.send("bubble", text="いたっ！", style="neutral")
        self.assertEqual(self.reader.clips[0][1:], (b"sample", "recorded"))
        self.send("bubble", text="いたい！", style="happy")
        self.assertFalse(self.reader.clips)
        self.assertEqual(self.reader.jobs[0].key, ("いたい！", "happy"))

    def test_chat_stream_and_completion_share_a_queue(self):
        self.send("chatStart")
        self.send("chatDelta", text="ドアを")
        self.assertFalse(self.reader.jobs)
        self.send("chatDelta", text="開けたよ。")
        self.assertEqual(len(self.reader.jobs), 1)
        self.send("chatDelta", text="風が気持ちよかった。")
        self.send("chatFinish", text="ドアを開けたよ。風が気持ちよかった。明日も晴れるといいな")
        self.assertEqual(
            [job.key[0] for job in self.reader.jobs],
            ["ドアを開けたよ。", "風が気持ちよかった。", "明日も晴れるといいな"],
        )

    def test_volume_is_kept_between_0_and_1_and_scales_the_samples(self):
        self.assertEqual(self.reader.volume, 1.0)
        self.send("volume", volume=0.5)
        self.assertEqual(self.reader.volume, 0.5)
        self.send("volume", volume=3)
        self.assertEqual(self.reader.volume, 1.0)
        self.send("volume", volume=-1)
        self.assertEqual(self.reader.volume, 0.0)
        pcm = voice.array("h", [1000, -1000, 32767]).tobytes()
        self.assertEqual(list(voice.array("h", voice.scaled(pcm, 2, 0.5))), [500, -500, 16383])
        self.assertEqual(voice.scaled(pcm, 2, 1.0), pcm)

    def test_warm_loads_only_with_a_gpu(self):
        for gpu in (False, True):
            voice.GPU = gpu
            self.send("warm")
            self.assertEqual(self.reader.preload, gpu)

    def test_next_answer_waits_for_the_previous_one(self):
        self.send("chatStart")
        self.send("chatNext")
        self.send("chatFinish", text="開けたよ。")
        turn = self.reader.turn
        self.send("chatNext")
        self.send("chatDelta", text="涼しいね。")
        self.send("chatFinish", text="涼しいね。")
        self.assertEqual(self.reader.turn, turn)
        self.assertEqual([job.key[0] for job in self.reader.jobs], ["開けたよ。", "涼しいね。"])

    def test_stop_drops_pending_and_late_completion(self):
        self.send("chatStart")
        self.send("chatDelta", text="ドアを開けたよ。")
        old_turn = self.reader.jobs[0].turn
        self.send("chatStop")
        self.send("chatFinish", text="ドアを開けたよ。")
        self.assertGreater(self.reader.turn, old_turn)
        self.assertFalse(self.reader.jobs)
        self.assertFalse(self.reader.clips)

    def test_cache_uses_style_and_forget_clears_it(self):
        self.reader.remember(("ここだよ。", "neutral"), b"cache")
        self.send("chatStart")
        self.send("chatFinish", text="ここだよ。")
        self.assertEqual(self.reader.clips[0][1:], (b"cache", "memory"))
        self.send("forget")
        self.assertFalse(self.reader.clips)
        self.assertEqual(self.reader.cache_bytes, 0)
        self.assertFalse(self.reader.cache)
        self.assertEqual(self.reader.get_clip(("いたっ！", "happy")), (b"sample", "recorded"))


class FakeResponse:
    def __init__(self, body):
        self.body = body

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def read(self):
        return self.body


def fail(code, detail=""):
    def opener(request, timeout):
        raise voice.urllib.error.HTTPError(request.full_url, code, "error", {}, io.BytesIO(detail.encode()))
    return opener


class CloudTests(unittest.TestCase):
    setUp = SpeechTests.setUp
    send = SpeechTests.send

    def test_resent_cloud_turns_it_back_on_and_keeps_the_cache(self):
        self.send("cloud", key="secret", voice="voice1", nelka="")
        self.reader.remember(("ここだよ。", "neutral"), b"cache")
        self.reader.cloud = None  # stopped after a failure
        self.send("cloud", key="secret", voice="voice1", nelka="")
        self.assertIsNotNone(self.reader.cloud)
        self.send("cloud", key="secret", voice="voice1", nelka="")
        self.assertIn(("ここだよ。", "neutral"), self.reader.cache)
        self.send("cloud", key="secret", voice="voice2", nelka="")
        self.assertNotIn(("ここだよ。", "neutral"), self.reader.cache)

    def test_cloud_reads_pcm_as_wave_and_never_logs_the_key(self):
        sent = []

        def opener(request, timeout):
            sent.append(request)
            return FakeResponse(b"\x01\x00" * 240)

        self.reader.cloud = voice.Cloud("secret", "voice1", opener)
        wave = self.reader.render_cloud(("ここだよ。", "sleepy"))
        with voice.wav.open(io.BytesIO(wave)) as clip:
            self.assertEqual((clip.getframerate(), clip.getnframes()), (24000, 240))
        self.assertIn("/voice1?output_format=pcm_24000", sent[0].full_url)
        body = json.loads(sent[0].data)
        self.assertEqual((body["model_id"], body["text"]), ("eleven_v4_turbo", "[sleepy] [眠たそうな声] ここだよ。"))
        self.assertNotIn("speed", body["voice_settings"])
        self.assertEqual(sent[0].get_header("Xi-api-key"), "secret")

    def test_failures_fall_back_to_irodori(self):
        cases = [
            (fail(401, '{"detail":{"status":"invalid_api_key"}}'), None),
            (fail(400, '{"detail":{"status":"invalid_request"}}'), None),
            (fail(401, '{"detail":{"status":"quota_exceeded"}}'), "credits"),
            (fail(429, '{"detail":{"status":"too_many_concurrent_requests"}}'), "busy"),
            (fail(500), "busy"),
        ]
        for opener, pause in cases:
            cloud = voice.Cloud("secret", "voice1", opener)
            self.reader.cloud, self.reader.cloud_paused_until = cloud, 0.0
            with redirect_stderr(io.StringIO()) as log:
                self.assertIsNone(self.reader.render_cloud(("ここだよ。", "neutral")))
            self.assertNotIn("secret", log.getvalue())
            if pause is None:
                self.assertIsNone(self.reader.cloud)
            else:
                self.assertIs(self.reader.cloud, cloud)
                self.assertFalse(self.reader.cloud_ready())

    def test_failure_reason_is_shown_without_the_key(self):
        self.reader.cloud = voice.Cloud("secret", "voice1", fail(401, '{"detail":{"status":"missing_permissions","message":"secret"}}'))
        shown = io.StringIO()
        with redirect_stderr(io.StringIO()) as log, redirect_stdout(shown):
            self.assertIsNone(self.reader.render_cloud(("ここだよ。", "neutral")))
        self.assertIn("missing_permissions", shown.getvalue())
        self.assertIn("401", log.getvalue())
        self.assertNotIn("secret", shown.getvalue() + log.getvalue())

    def test_failure_is_told_to_the_app_once_and_cleared_after_success(self):
        def lines(text):
            return [json.loads(line)["cloud"] for line in text.splitlines() if '"cloud"' in line]

        shown = io.StringIO()
        with redirect_stderr(io.StringIO()), redirect_stdout(shown):
            for _ in range(2):
                self.reader.cloud = voice.Cloud("secret", "voice1", fail(401, '{"detail":{"status":"invalid_api_key"}}'))
                self.assertIsNone(self.reader.render_cloud(("ここだよ。", "neutral")))
        self.assertEqual(lines(shown.getvalue()), [{"failed": "key", "reason": "401 invalid_api_key"}])
        self.assertNotIn("secret", shown.getvalue())

        shown = io.StringIO()
        with redirect_stdout(shown):
            self.reader.cloud = voice.Cloud("secret", "voice1", lambda request, timeout: FakeResponse(b"\x01\x00" * 240))
            self.assertIsNotNone(self.reader.render_cloud(("ここだよ。", "neutral")))
            self.assertIsNotNone(self.reader.render_cloud(("またね。", "neutral")))
        self.assertEqual(lines(shown.getvalue()), [{"failed": None, "reason": ""}])

    def test_network_error_pauses_the_cloud(self):
        def opener(request, timeout):
            raise voice.urllib.error.URLError("offline")

        self.reader.cloud = voice.Cloud("secret", "voice1", opener)
        with redirect_stderr(io.StringIO()):
            self.assertIsNone(self.reader.render_cloud(("ここだよ。", "neutral")))
        self.assertFalse(self.reader.cloud_ready())

    def test_cloud_message_sets_the_voice_and_clears_the_cache(self):
        self.reader.remember(("ここだよ。", "neutral"), b"cache")
        self.send("cloud", key="secret", voice="voice1")
        self.assertTrue(self.reader.cloud_ready())
        self.assertFalse(self.reader.cache)
        self.send("cloud", key="", voice="")
        self.assertIsNone(self.reader.cloud)


class NemuTagTests(unittest.TestCase):
    def test_sleepy_before_every_clause(self):
        self.assertEqual(
            voice.nemu_tagged("ん…おはよう。まだちょっと、眠いかも", chance=lambda: 1.0),
            "[sleepy] [眠たそうな声] ん…[sleepy] おはよう。[sleepy] まだちょっと、[sleepy] 眠いかも",
        )


class NemuSometimesTests(unittest.TestCase):
    def test_sometimes_a_later_clause_gets_the_extra_tag(self):
        self.assertEqual(
            voice.nemu_tagged("おはよう。まだ眠い", chance=lambda: 0.0),
            "[sleepy] [眠たそうな声] おはよう。[sleepy] [眠そうな様子で] まだ眠い",
        )


class ClauseTests(unittest.TestCase):
    def test_wave_dash_and_quoted_marks_stay_in_the_clause(self):
        self.assertEqual(
            voice.nemu_tagged("ネムで〜す！頭に「！」が出るよ。", chance=lambda: 1.0),
            "[sleepy] [眠たそうな声] ネムで〜す！[sleepy] 頭に「！」が出るよ。",
        )


class FasterTests(unittest.TestCase):
    def test_faster_keeps_the_pitch(self):
        try:
            import numpy as np
        except ImportError:
            self.skipTest("numpy is not installed")
        rate = 24000
        tone = np.sin(2 * np.pi * 300 * np.arange(rate * 2) / rate) * 0.5
        out = voice.stretch(np, tone, rate, 1.15)
        self.assertAlmostEqual(len(tone) / len(out), 1.15, delta=0.02)
        spectrum = np.abs(np.fft.rfft(out[2000:-2000]))
        self.assertAlmostEqual(spectrum.argmax() * rate / (len(out) - 4000), 300, delta=5)


class NelkaTests(unittest.TestCase):
    setUp = SpeechTests.setUp
    send = SpeechTests.send

    def test_nelka_answer_uses_her_style_and_does_not_load_irodori(self):
        self.send("chatNext", nelka=True)
        self.assertFalse(self.reader.preload)
        self.send("chatFinish", text="いたっ！")
        # NEMU.'s recording is not used for Nelka's line.
        self.assertEqual([job.key for job in self.reader.jobs], [("いたっ！", "nelka")])
        self.send("chatNext")
        self.assertTrue(self.reader.preload)
        self.send("chatFinish", text="ここだよ。")
        self.assertEqual(self.reader.jobs[-1].key, ("ここだよ。", "neutral"))

    def test_nelka_reads_with_her_own_voice_only(self):
        sent = []

        def opener(request, timeout):
            sent.append(request)
            return FakeResponse(b"\x01\x00" * 240)

        self.send("cloud", key="secret", voice="voice1", nelka="voice2")
        self.reader.cloud.opener = opener
        self.assertIsNotNone(self.reader.render_cloud(("ここだよ。", "nelka")))
        self.assertIn("/voice2?", sent[0].full_url)
        self.assertEqual(json.loads(sent[0].data)["text"], "[calm] ここだよ。")
        self.send("cloud", key="secret", voice="voice1")
        self.reader.cloud.opener = opener
        self.assertIsNone(self.reader.render_cloud(("ここだよ。", "nelka")))
        self.assertEqual(len(sent), 1)
        self.assertTrue(self.reader.cloud_ready())


class SoundingTests(unittest.TestCase):
    """While a clip sounds, the app does not listen (hear.rs): the start and the end are always told as a pair."""

    def test_a_nod_plays_without_telling_the_app(self):
        # told as her voice, the listening would take the user's talk as finished (decision 087)
        for within, plays in ((5, True), (-1, False)):
            with self.subTest(within=within), TemporaryDirectory() as folder:
                root, output, out = Path(folder), mock.Mock(), io.StringIO()
                (root / "presets.json").write_text("[]", encoding="utf-8")
                device = output.return_value
                device.header.flags, device.volume, device.rate = 1, 1.0, 48000
                device.seconds.return_value = device.app_volume.return_value = 0.2
                reader = voice.Reader(root, root / "reference.pt")
                reader.lip_for = lambda *_: None
                with mock.patch.object(voice, "WindowsOutput", output), redirect_stdout(out), redirect_stderr(io.StringIO()):
                    now = time.monotonic()
                    with reader.changed:
                        reader.clips.append((voice.Job(reader.turn, ("うん。", "neutral"), now, now + within, counted=False, nod=True),
                                             (Path(voice.__file__).parent / "happy-2.wav").read_bytes(), "memory"))
                        reader.tell_voicing()
                    Thread(target=reader.play_loop, daemon=True).start()
                    until = time.monotonic() + 5
                    while (reader.clips or reader.output or plays and not device.close.called) and time.monotonic() < until:
                        time.sleep(0.01)
                self.assertEqual(device.start.called, plays)
                for told in ('"sounding"', '"voicing"', '"stage"'):
                    self.assertNotIn(told, out.getvalue())

    def test_a_reply_to_her_name_is_said_while_an_answer_is_made_but_not_over_a_sound(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "presets.json").write_text("[]", encoding="utf-8")
            reader = voice.Reader(root, root / "reference.pt")
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()), reader.changed:
                reader.hail(0)  # only asks for the clips
                self.assertEqual((reader.hails_wanted, len(reader.clips)), (True, 0))
                reader.chat = True
                for key in reader.hail_keys():
                    reader.hails[key] = b"clip"
                said = []
                for _ in range(6):
                    reader.hail(1.5)
                    job = reader.clips.popleft()[0]
                    self.assertTrue(job.nod)
                    said.append(job.key)
                self.assertTrue(all(a != b for a, b in zip(said, said[1:])))
                reader.playing = True
                reader.hail(1.5)
                self.assertFalse(reader.clips)

    def play(self, output, during=lambda reader: None, answer=None, text="あ"):
        assets = TemporaryDirectory()
        self.addCleanup(assets.cleanup)
        root = Path(assets.name)
        (root / "presets.json").write_text("[]", encoding="utf-8")
        reader = voice.Reader(root, root / "reference.pt")
        reader.lip_for = lambda *_: None
        reader.presets["ふんふふーん、ふんふふーん♪"] = (b"", ["voice2"])
        told, hums = self.told, self.hums = [], []
        with mock.patch.object(voice, "WindowsOutput", output), \
                mock.patch.object(voice, "sounding", lambda on, hum=False: (told.append(on), on and hums.append(hum))), \
                redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            with reader.changed:
                job = mock.Mock(turn=reader.turn, nod=False, answer=answer, expiry=None, key=(text, "neutral"), queued=time.monotonic())
                reader.clips.append((job, (Path(voice.__file__).parent / "happy-2.wav").read_bytes(), "preset"))
            Thread(target=reader.play_loop, daemon=True).start()
            during(reader)
            until = time.monotonic() + 5
            while told[-1:] != [False] and time.monotonic() < until:
                time.sleep(0.01)
        return told

    def test_a_hushed_clip_rests_and_goes_on(self):
        # by the app, and by itself when the app says nothing more
        for told in (True, False):
            with self.subTest(told=told):
                output = mock.Mock()
                device = output.return_value
                device.header.flags = 0
                device.seconds.return_value = 0.1
                device.volume, device.rate = 1.0, 48000
                device.app_volume.return_value = 1.0
                device.resume.side_effect = lambda: setattr(device.header, "flags", 1)

                def during(reader):
                    until = time.monotonic() + 5
                    while not device.start.called and time.monotonic() < until:
                        time.sleep(0.01)
                    reader.handle({"type": "hush", "on": True})
                    while not device.pause.called and time.monotonic() < until:
                        time.sleep(0.01)
                    device.resume.assert_not_called()
                    if told:
                        reader.handle({"type": "hush", "on": False})

                with mock.patch.object(voice, "HUSH_SECONDS", 5 if told else 0.2):
                    self.assertEqual(self.play(output, during), [True, False])
                device.pause.assert_called_once()
                device.resume.assert_called_once()

    def test_the_end_is_told_after_a_clip(self):
        output = mock.Mock()
        device = output.return_value
        device.header.flags = 0
        device.seconds.return_value = 0.1
        device.volume, device.rate = 1.0, 48000
        device.app_volume.return_value = 1.0
        order = []
        device.start.side_effect = lambda: Timer(0.2, finish).start()

        def finish():
            order.append(list(self.told))
            device.header.flags = 1  # WHDR_DONE

        self.assertEqual(self.play(output), [True, False])
        self.assertEqual(order, [[True]])  # not told before the sound is over
        device.start.assert_called_once()
        device.close.assert_called_once()

    def test_the_end_is_told_when_the_output_cannot_open(self):
        self.assertEqual(self.play(mock.Mock(side_effect=OSError("no device"))), [True, False])

    def reader(self):
        assets = TemporaryDirectory()
        self.addCleanup(assets.cleanup)
        root = Path(assets.name)
        (root / "presets.json").write_text("[]", encoding="utf-8")
        return voice.Reader(root, root / "reference.pt"), root

    def test_a_line_that_is_stopped_fails_or_is_late_does_not_leave_the_app_deaf(self):
        def wait(condition):
            until = time.monotonic() + 5
            while not condition() and time.monotonic() < until:
                time.sleep(0.01)
            self.assertTrue(condition())

        for ending in ("stopped", "failed", "late"):
            with self.subTest(ending):
                reader, root = self.reader()
                told = []
                making, go = Event(), Event()

                def render(*_, **__):
                    making.set()
                    go.wait(5)
                    if ending == "failed":
                        raise RuntimeError("broken")
                    return (Path(voice.__file__).parent / "happy-2.wav").read_bytes()

                engine = mock.Mock(spec=["render", "close"], render=render)
                reader.load_engine = lambda _root: engine
                with mock.patch.object(voice, "voicing", told.append), \
                        redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                    Thread(target=reader.render_loop, args=(root,), daemon=True).start()
                    if ending == "late":
                        Thread(target=reader.play_loop, daemon=True).start()
                    with reader.changed:
                        reader.add(["あのね"], "neutral", time.monotonic() - 1 if ending == "late" else None)
                        reader.changed.notify_all()
                    wait(making.is_set)
                    self.assertEqual(told, [True])  # while it is made
                    if ending == "stopped":
                        with reader.changed:
                            reader.reset()
                        self.assertEqual(told, [True, False])
                    go.set()
                    wait(lambda: told == [True, False] and reader.rendering is None)

    def test_the_app_is_told_when_a_sentence_of_its_answer_starts(self):
        # hear/pace.rs measures the answer with this; a line that is not a part of an answer tells nothing
        for answer, times in ((7, 1), (None, 0)):
            with self.subTest(answer=answer), mock.patch.object(voice, "tell_started") as tell:
                output = mock.Mock()
                device = output.return_value
                device.header.flags, device.volume, device.rate = 1, 1.0, 48000
                device.seconds.return_value = device.app_volume.return_value = 0.2
                self.play(output, answer=answer)
                self.assertEqual(tell.call_count, times)
                if times:
                    number, waited = tell.call_args.args
                    self.assertEqual(number, 7)
                    self.assertTrue(0 <= waited < 5)
        out = io.StringIO()
        with redirect_stdout(out):
            voice.tell_started(7, 0.61234)
        self.assertEqual(json.loads(out.getvalue()), {"started": {"answer": 7, "waited": 0.612}})

    def test_the_report_is_one_line_of_json(self):
        out = io.StringIO()
        with redirect_stdout(out):
            voice.sounding(True)
            voice.sounding(False)
            voice.sounding(True, hum=True)
        self.assertEqual([json.loads(line) for line in out.getvalue().splitlines()], [{"sounding": True}, {"sounding": False}, {"sounding": True, "hum": True}])

    def test_only_a_hum_is_told_as_a_hum(self):
        for text, hum in (("ふんふふーん、ふんふふーん♪", True), ("ふーん。", False), ("おはよう", False)):
            self.play(mock.Mock(), text=text)
            self.assertEqual(self.hums, [hum], text)


class LipTests(unittest.TestCase):
    """Mouth shapes for each clip (lip_sync.py): made once per line, never stopping the voice."""

    def setUp(self):
        assets = TemporaryDirectory()
        self.addCleanup(assets.cleanup)
        root = Path(assets.name)
        (root / "presets.json").write_text("[]", encoding="utf-8")
        self.reader = voice.Reader(root, root / "reference.pt")
        self.wave = (Path(__file__).resolve().parents[1] / "src-tauri/voice/happy-2.wav").read_bytes()

    def test_made_once_for_each_line(self):
        key = ("あっ、ここだ！", "happy")
        shapes = self.reader.lip_for(key, self.wave)
        self.assertEqual(shapes["fps"], 50)
        self.assertTrue(shapes["frames"])
        self.assertIs(self.reader.lip_for(key, self.wave), shapes)

    def test_a_broken_wave_gives_no_shapes(self):
        with redirect_stderr(io.StringIO()):
            self.assertIsNone(self.reader.lip_for(("あ", "neutral"), b"broken"))

    def test_reports_are_one_line_of_json(self):
        out = io.StringIO()
        with redirect_stdout(out):
            voice.lip_report(lip={"speaker": "nelka", "fps": 50, "frames": [[50, 1, 2, 3, 4, 5]]})
            voice.lip_report(lipAt=0.2)
            voice.lip_report(lip=None)
        lines = [json.loads(line) for line in out.getvalue().splitlines()]
        self.assertEqual(lines[0]["lip"]["speaker"], "nelka")
        self.assertEqual(lines[1], {"lipAt": 0.2})
        self.assertEqual(lines[2], {"lip": None})


if __name__ == "__main__":
    unittest.main()
