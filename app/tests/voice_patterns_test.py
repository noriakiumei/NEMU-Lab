"""The voices NEMU. can speak in (patterns.py): each keeps its own clips, recordings and way of speaking.
No model and no sound. Run with Python 3.12 or later."""
from array import array
from contextlib import redirect_stderr, redirect_stdout
import importlib.util
import io
import json
from pathlib import Path
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Event, Thread
import time
import unittest

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("irodori_voice", HERE.parent / "src-tauri/voice/irodori_voice.py")
voice = importlib.util.module_from_spec(spec)
sys.modules.setdefault(spec.name, voice)
spec.loader.exec_module(voice)
voice.WindowsOutput.warm = classmethod(lambda cls: None)  # chatStart must not open this PC's real sound output
patterns, delivery = voice.patterns, voice.delivery

RECORDED = "さっきの作業、終わったよ。"
SECOND = "presentation"
SPEECH = {"exe": "speech.exe", "model": "m.gguf", "device": "cpu", "cache": ""}


def setUpModule():
    """The app has one voice for now: a second one of the tests' own keeps the switching checked."""
    styles = {name: (tag, "", length) for name, (tag, _, length) in patterns.ORIGINAL_STYLES.items()}
    styles.update(neutral=("relaxed, sleepy", "", 1.0), joy=("happy, bright", "", 1.0))
    patterns.PATTERNS[SECOND] = patterns.Pattern(SECOND, "試験の声", "nemu-presentation", "presentation.wav", styles, returns=True)


def tearDownModule():
    patterns.PATTERNS.pop(SECOND, None)


def wave_of(level, samples=4800):
    pcm = array("h", [level] * samples).tobytes()
    return b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, 48000, 96000, 2, 16) \
        + b"data" + struct.pack("<I", len(pcm)) + pcm


def wait_until(check, seconds=5):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if check():
            return True
        time.sleep(0.01)
    return False


class Engine:
    """Stands in for speech.cpp: keeps what it was asked for."""

    def __init__(self, voices=("nemu", "nemu-presentation")):
        self.voices, self.made, self.closed = set(voices), [], False

    def render(self, text, style, mark=""):
        self.made.append((text, style, mark))
        return wave_of(8000)

    def close(self):
        self.closed = True


class PatternTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        (self.root / "presets.json").write_text('[{"text":"%s","style":"neutral","file":"finished.wav"}]' % RECORDED, encoding="utf-8")
        (self.root / "finished.wav").write_bytes(wave_of(6000))
        self.log, self.out = io.StringIO(), io.StringIO()
        for redirect in (redirect_stderr(self.log), redirect_stdout(self.out)):
            redirect.__enter__()
            self.addCleanup(redirect.__exit__, None, None, None)
        self.addCleanup(setattr, voice, "notes_written", 0)

    def reader(self, speech=SPEECH, render=False):
        reader = voice.Reader(self.root, self.root / "reference.pt", dict(speech) if speech else None)
        self.engines = []
        reader.load_engine = lambda _root: self.engines.append(Engine()) or self.engines[-1]
        if render:
            Thread(target=reader.render_loop, args=(self.root,), daemon=True).start()
        return reader

    def reports(self):
        return [json.loads(line)["pattern"] for line in self.out.getvalue().splitlines() if line.startswith('{"pattern"')]

    # --- the hums (decision 094) --------------------------------------------------------------------------------

    def test_a_hum_is_only_ever_its_recording_and_only_in_its_voice(self):
        (self.root / "presets.json").write_text('[{"text":"ふーん、ふん♪","style":"sleepy","file":"finished.wav","voices":["voice2"]}]', encoding="utf-8")
        hum = {"type": "bubble", "text": "ふーん、ふん♪", "style": "sleepy", "queue": "light"}
        reader = self.reader()
        reader.handle(hum)  # the first voice has none: it is not made by the model either
        self.assertFalse(reader.jobs or reader.clips)
        reader.handle({"type": "pattern", "id": "voice2", "load": False})
        reader.handle(hum)
        self.assertEqual([job.key[0] for job in [*reader.jobs, *(clip[0] for clip in reader.clips)]], ["ふーん、ふん♪"])
        self.assertEqual(reader.get_clip(reader.key("ふーん、ふん♪", "sleepy"))[1], "recorded")
        reader.handle({"type": "humStop"})
        self.assertFalse(reader.jobs or reader.clips)
        # it stops the hum that sounds, and the line waiting behind it is said after all
        reader.handle(hum)
        reader.sounding = (reader.jobs or [clip[0] for clip in reader.clips])[0]
        reader.jobs.clear()
        reader.clips.clear()
        reader.handle({"type": "bubble", "text": "終わったよ。", "style": "neutral", "queue": "more"})
        reader.handle({"type": "humStop"})
        self.assertTrue(reader.dead(reader.sounding))
        self.assertEqual([(job.key[0], job.turn) for job in reader.jobs], [("終わったよ。", reader.turn)])
        reader.sounding = None
        reader.reset()
        # another line is left alone
        reader.handle({"type": "bubble", "text": "おはよう。", "style": "neutral", "queue": "next"})
        reader.handle({"type": "humStop"})
        self.assertTrue(reader.jobs or reader.clips)

    def test_a_hum_written_in_an_answer_is_not_read(self):
        for text in ("ふんふふーん♪", "ふーん、ふんふーん、ふーん……", "ららら〜♪"):
            self.assertEqual(list(voice.speech_parts(text, True)), [], text)
        for text in ("ふーん。", "ふんふん。", "うーん……", "ふふん。", "いい曲だね♪"):
            self.assertEqual(list(voice.speech_parts(text, True)), [text])

    # --- the short "うん" while the user speaks (decision 087) ----------------------------------------------------

    def nodding(self, engine):
        """A reader whose model is loaded, asked for a nod once: the clips are made, and nothing sounds yet."""
        reader = self.reader(render=True)
        reader.load_engine = lambda _root: engine
        reader.handle({"type": "nod", "within": 0.3})
        self.assertFalse(engine.made)  # a nod never loads the model
        reader.handle({"type": "warm"})
        self.assertTrue(wait_until(lambda: len(reader.nods) == len(voice.NODS)))
        return reader

    def test_a_nod_sounds_only_into_the_quiet_and_is_not_told_as_her_voice(self):
        engine = Engine()
        engine.render = lambda *key: engine.made.append(key) or wave_of(8000, 12000)
        reader = self.nodding(engine)
        self.assertFalse(reader.clips)  # the first time there was none
        heard = []
        for _ in range(3):
            reader.handle({"type": "nod", "within": 0.3})
            job, clip, _ = reader.clips.popleft()
            self.assertTrue(job.nod and not job.counted)
            self.assertLess(voice.wave_seconds(clip), voice.NOD_SECONDS[1])
            heard.append(job.key)
        self.assertTrue(all(one != other for one, other in zip(heard, heard[1:])))
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "nod", "within": 0.3})
        self.assertFalse(reader.clips)
        self.assertNotIn('"voicing": true', self.out.getvalue())

    def test_no_nod_in_another_voice_than_the_answers(self):
        engine = Engine()
        engine.render = lambda *key: engine.made.append(key) or wave_of(8000, 12000)
        reader = self.nodding(engine)
        reader.handle({"type": "cloud", "key": "k", "voice": "v"})
        reader.handle({"type": "nod", "within": 0.3})
        self.assertFalse(reader.clips)
        reader.handle({"type": "cloud"})
        reader.handle({"type": "pattern", "id": SECOND})
        reader.handle({"type": "nod", "within": 0.3})
        self.assertFalse(reader.clips)  # the chosen voice has none yet

    def test_an_answer_stops_a_nod_being_made_and_it_is_made_later(self):
        engine, stopped = Engine(), Event()

        def render(*key):
            engine.made.append(key)
            if len(engine.made) == 1:
                stopped.wait(5)
                raise voice.Cancelled
            return wave_of(8000, 12000)

        engine.render, engine.cancel = render, stopped.set
        reader = self.reader(render=True)
        reader.load_engine = lambda _root: engine
        reader.handle({"type": "nod", "within": 0.3})
        reader.handle({"type": "warm"})
        self.assertTrue(wait_until(lambda: engine.made))
        reader.handle({"type": "chatStart"})
        self.assertTrue(stopped.is_set())
        self.assertTrue(wait_until(lambda: not reader.nod_making))
        self.assertFalse(reader.nods)
        reader.handle({"type": "chatStop"})
        self.assertTrue(wait_until(lambda: len(reader.nods) == len(voice.NODS) and all(reader.nods.values())))
        self.assertFalse(engine.closed)

    def test_a_nod_that_failed_is_not_made_again(self):
        engine = Engine()
        engine.render = lambda *key: engine.made.append(key) or wave_of(0)
        reader = self.nodding(engine)
        reader.handle({"type": "nod", "within": 0.3})
        time.sleep(0.05)
        self.assertEqual(len(engine.made), len(voice.NODS))
        self.assertFalse(reader.clips)

    def test_a_nod_loses_the_silence_around_it(self):
        with voice.wav.open(io.BytesIO(wave_of(8000)), "rb") as clip:
            sound = clip.readframes(clip.getnframes())
        quiet = bytes(48000)
        self.assertAlmostEqual(voice.wave_seconds(voice.nod_clip(voice.pcm_wave(quiet + sound * 3 + quiet))), 0.34, delta=0.02)
        self.assertIsNone(voice.nod_clip(voice.pcm_wave(sound * 20)))  # 2 s: more than a nod was said

    # --- the table ---------------------------------------------------------------------------------------------

    def test_every_voice_can_say_every_feeling_and_every_style_of_the_bubbles(self):
        for pattern in patterns.PATTERNS.values():
            for style in ("neutral", "sleepy", "happy", "awkward", *delivery.FEELINGS):
                tag, caption, length = pattern.styles[style]
                self.assertTrue(tag and 0.8 <= length <= 1.3, (pattern.id, style))
            if pattern.id != SECOND:  # the tests' own voice has no recording
                self.assertTrue((HERE.parent / "src-tauri/voice" / pattern.reference).is_file(), pattern.reference)
        names = [pattern.voice for pattern in patterns.PATTERNS.values()]
        self.assertEqual(len(set(names)), len(names))

    def test_the_first_voice_is_what_it_was(self):
        first = patterns.PATTERNS[patterns.DEFAULT]
        self.assertEqual((first.voice, first.reference, first.recorded, first.cloud), ("nemu", "sample.wav", True, True))
        self.assertEqual(first.key("おかえり。", "neutral"), ("おかえり。", "neutral"))
        self.assertEqual(first.styles["neutral"], delivery.FEELINGS["neutral"])
        self.assertIs(voice.STYLES, first.styles)
        # an id from a newer app is the first voice, not an error
        self.assertIs(patterns.get("someday"), first)
        self.assertIs(patterns.get(None), first)

    def test_the_second_voice_leaps_for_one_sentence_and_comes_back(self):
        second = patterns.get(SECOND)
        said = []
        for text in ("やった、できたね！", "うれしい、ありがとう！", "おかえり。", "わーい、最高だね。"):
            said.append(second.choose(text, delivery.Context(previous=tuple(said))))
        self.assertEqual(said, ["joy", "neutral", "neutral", "joy"])
        # the first voice keeps on as the words read
        first, said = patterns.get(patterns.DEFAULT), []
        for text in ("やった、できたね！", "うれしい、ありがとう！"):
            said.append(first.choose(text, delivery.Context(previous=tuple(said))))
        self.assertEqual(said, ["joy", "joy"])

    # --- NEMU._voice_2 ------------------------------------------------------------------------------------------

    def test_voice_2_is_sleepy_whatever_it_feels_and_is_made_on_this_pc_alone(self):
        second = patterns.get("voice2")
        self.assertEqual((second.name, second.reference, second.recorded, second.cloud), ("NEMU._voice_2", "voice2.wav", False, False))
        self.assertEqual(second.engines, ("speechcpp",))
        self.assertTrue((Path(voice.__file__).with_name(second.reference)).is_file())
        for style, (tag, caption, length) in second.styles.items():
            self.assertRegex(tag, "sleepy|drowsy|asleep", style)  # she stays sleepy in every feeling
            self.assertEqual(caption, "", style)  # asked for by its tag alone
            self.assertTrue(0.95 <= length <= 1.12, style)
        # every feeling the shared rules and the bubbles can ask for has a way of its own
        self.assertLessEqual(set(delivery.FEELINGS) | {"sleepy", "happy", "awkward"}, set(second.styles))
        self.assertLessEqual({feeling for feeling, _ in second.rules} | {style for _, style in second.levels}, set(second.styles))

    def test_voice_3_is_voice_2_with_another_recording(self):
        second, third = patterns.get("voice2"), patterns.get("voice3")
        self.assertEqual((third.name, third.reference), ("NEMU._voice_3", "voice3.wav"))
        self.assertTrue((Path(voice.__file__).with_name(third.reference)).is_file())
        for same in ("styles", "rules", "levels", "returns", "recorded", "cloud", "engines"):
            self.assertEqual(getattr(third, same), getattr(second, same), same)
        # its clips are never played as the other voice's
        self.assertNotEqual(third.voice, second.voice)
        self.assertNotEqual(third.key("おかえり。", "neutral"), second.key("おかえり。", "neutral"))

    def test_voice_2_reads_more_feelings_from_the_words_and_follows_her_sleepiness(self):
        second = patterns.get("voice2")
        said = {text: second.choose(text) for text in (
            "おかえり。", "ガチャで大当たり、すごいね。", "もうちょっとだけ、一緒にいて。", "ひとりで待ってたんだよ。",
            "ネムにまかせて。", "あれ？どこいったんだろ。", "大丈夫？無理しないでね。", "えへへ、照れるなぁ。")}
        self.assertEqual(list(said.values()), ["neutral", "excited", "sweet", "lonely", "proud", "puzzled", "worry", "shy"])
        # a plain sentence gets sleepier with her; a feeling the words show is still said
        levels = [second.choose("おかえり。", delivery.Context(sleepiness=value)) for value in (0.2, 0.5, 0.7, 0.9)]
        self.assertEqual(levels, ["neutral", "drowsy", "dozing", "asleep"])
        self.assertEqual(second.choose("大丈夫？無理しないでね。", delivery.Context(sleepiness=0.9)), "worry")
        # the app's word on her mood colours a plain sentence
        self.assertEqual(second.choose("おかえり。", delivery.Context(mood="shy")), "shy")
        # her heart leaps for one sentence, and the next is the usual NEMU. again
        self.assertEqual([second.choose(t, delivery.Context(previous=("excited",))) for t in ("やった、できたね！",)], ["neutral"])
        # the first voice knows none of this: it is as it was
        first = patterns.get(patterns.DEFAULT)
        self.assertEqual(first.choose("ガチャで大当たり、すごいね。"), "joy")
        self.assertEqual(first.choose("ネムにまかせて。"), "neutral")

    # --- the clips of one voice are never heard in another -----------------------------------------------------

    def test_a_clip_is_kept_under_its_voice(self):
        reader = self.reader()
        reader.remember(reader.key("おかえり。", "neutral"), wave_of(1000))
        self.assertEqual(reader.get_clip(("おかえり。", "neutral"))[1], "memory")
        reader.handle({"type": "pattern", "id": SECOND})
        self.assertIs(reader.pattern, patterns.get(SECOND))
        key = reader.key("おかえり。", "neutral")
        self.assertEqual(key, ("おかえり。", "neutral", "presentation.1"))
        self.assertIsNone(reader.get_clip(key))
        reader.remember(key, wave_of(2000))
        reader.handle({"type": "pattern", "id": patterns.DEFAULT})
        self.assertEqual(reader.get_clip(reader.key("おかえり。", "neutral"))[0], wave_of(1000))

    def test_the_recorded_lines_belong_to_the_first_voice_alone(self):
        reader = self.reader()
        reader.handle({"type": "bubble", "text": RECORDED, "style": "neutral"})
        self.assertEqual([clip[2] for clip in reader.clips], ["recorded"])
        reader.handle({"type": "pattern", "id": SECOND})
        self.assertFalse(reader.clips)  # the one that waited in the first voice is gone
        reader.handle({"type": "bubble", "text": RECORDED, "style": "neutral"})
        self.assertFalse(reader.clips)
        self.assertEqual([job.key for job in reader.jobs], [(RECORDED, "neutral", "presentation.1")])
        reader.handle({"type": "pattern", "id": patterns.DEFAULT})
        reader.handle({"type": "bubble", "text": RECORDED, "style": "neutral"})
        self.assertEqual([clip[2] for clip in reader.clips], ["recorded"])

    def test_changing_the_voice_drops_what_was_made_and_waits_in_the_other(self):
        reader = self.reader()
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatNext"})
        reader.handle({"type": "chatFinish", "text": "おかえり。今日は何をしてたの？"})
        self.assertEqual(len(reader.jobs), 2)
        turn = reader.turn
        reader.handle({"type": "pattern", "id": SECOND})
        self.assertGreater(reader.turn, turn)  # a line being made in the old voice is dropped when it arrives
        self.assertFalse(reader.jobs or reader.clips or reader.chat)
        # saying the same voice again changes nothing (the app sends it at every start and save)
        turn = reader.turn
        reader.handle({"type": "pattern", "id": SECOND})
        self.assertEqual(reader.turn, turn)

    def test_an_answer_is_made_in_the_chosen_voice_with_its_own_feelings(self):
        reader = self.reader(render=True)
        reader.handle({"type": "pattern", "id": SECOND})
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatNext"})
        reader.handle({"type": "chatFinish", "text": "やった、できたね！うれしい！"})
        self.assertTrue(wait_until(lambda: self.engines and len(self.engines[-1].made) >= 1))
        self.assertEqual(self.engines[-1].made[0], ("やった、できたね！", "joy", "presentation.1"))
        self.assertEqual([job.key[1] for job in reader.jobs] + [clip[0].key[1] for clip in reader.clips][1:], ["neutral"])

    def test_listening_to_a_voice_in_the_settings_leaves_the_chosen_one(self):
        reader = self.reader()
        reader.handle({"type": "bubble", "text": "おかえり。", "style": "neutral", "pattern": SECOND})
        self.assertEqual([job.key for job in reader.jobs], [("おかえり。", "neutral", "presentation.1")])
        self.assertIs(reader.pattern, patterns.get(patterns.DEFAULT))
        reader.handle({"type": "bubble", "text": RECORDED, "style": "neutral"})
        self.assertEqual([clip[2] for clip in reader.clips], ["recorded"])

    def test_comparing_the_voices_in_the_settings_never_asks_elevenlabs(self):
        reader = self.reader(render=True)
        reader.handle({"type": "cloud", "key": "k", "voice": "v", "nelka": "n"})
        asked = []
        reader.cloud.render = lambda *key: asked.append(key) or wave_of(1)
        reader.handle({"type": "bubble", "text": "おかえり。", "style": "neutral", "pattern": patterns.DEFAULT})
        self.assertTrue(wait_until(lambda: self.engines and self.engines[-1].made))
        self.assertEqual(self.engines[-1].made, [("おかえり。", "neutral", "")])
        self.assertEqual(asked, [])

    # --- nothing of another voice leaves this PC, and Nelka is not NEMU. -----------------------------------------

    def test_only_the_first_voice_is_ever_read_by_elevenlabs(self):
        reader = self.reader()
        reader.handle({"type": "cloud", "key": "k", "voice": "v", "nelka": "n"})
        self.assertTrue(reader.cloud_ready())
        reader.handle({"type": "pattern", "id": SECOND})
        self.assertFalse(reader.cloud_ready())
        asked = []
        reader.cloud.render = lambda *key: asked.append(key) or wave_of(1)
        self.assertIsNone(reader.render_cloud(("おかえり。", "neutral", "presentation.1")))
        self.assertEqual(asked, [])

    def test_the_mood_of_the_app_reaches_only_a_voice_with_its_own_way_of_speaking(self):
        said = {}
        for speech in (SPEECH, None):  # with speech.cpp the chosen voice speaks; without, the first one stands in
            reader = self.reader(speech=speech)
            reader.handle({"type": "pattern", "id": SECOND})
            reader.handle({"type": "chatStart"})
            reader.handle({"type": "chatNext", "nelka": False, "mood": "joy", "sleepiness": 0.9})
            said[bool(speech)] = (reader.pattern.id, reader.mood.mood, reader.mood.sleepiness)
        self.assertEqual(said[True], (SECOND, "joy", 0.9))
        self.assertEqual(said[False], (patterns.DEFAULT, "", 0.0))  # the stand-in speaks as it always did

    def test_a_bright_mood_colours_one_sentence_and_a_listen_is_said_awake(self):
        second, said = patterns.get("voice2"), []
        for text in ("おかえり。", "今日は何してたの。", "そっか。", "うん。"):
            said.append(second.choose(text, delivery.Context(mood="joy", previous=tuple(said))))
        self.assertEqual(said, ["joy", "neutral", "neutral", "neutral"])
        # the sentence that comes back follows how sleepy she is, as every plain sentence does
        self.assertEqual(second.choose("やった、できたね！", delivery.Context(sleepiness=0.55, previous=("excited",))), "drowsy")
        self.assertEqual(second.choose("おかえり。"), "neutral")

    def test_nelka_never_speaks_in_a_voice_of_nemu(self):
        reader = self.reader(render=True)
        reader.handle({"type": "pattern", "id": SECOND})
        reader.handle({"type": "chatStart"})
        reader.handle({"type": "chatNext", "nelka": True})
        reader.handle({"type": "chatFinish", "text": "こんばんは。"})
        self.assertTrue(wait_until(lambda: "no_voice_for_nelka" in self.log.getvalue()), self.log.getvalue())
        self.assertFalse(any(engine.made for engine in self.engines))

    # --- the engine ----------------------------------------------------------------------------------------------

    def test_a_voice_that_needs_speech_cpp_is_not_taken_with_irodori(self):
        reader = self.reader(speech=None)
        reader.handle({"type": "pattern", "id": SECOND})
        self.assertIs(reader.pattern, patterns.get(patterns.DEFAULT))
        self.assertEqual(self.reports(), [{"id": SECOND, "state": "failed", "reason": "engine"}])

    def test_the_model_starts_again_when_it_was_loaded_without_the_voice(self):
        reader = self.reader()
        first = Engine(voices=("nemu",))
        made = iter([first, Engine()])
        self.engines = []
        reader.load_engine = lambda _root: self.engines.append(next(made)) or self.engines[-1]
        Thread(target=reader.render_loop, args=(self.root,), daemon=True).start()
        reader.handle({"type": "bubble", "text": "おかえり。", "style": "neutral"})
        self.assertTrue(wait_until(lambda: first.made))
        reader.handle({"type": "pattern", "id": SECOND})
        self.assertTrue(wait_until(lambda: len(self.engines) == 2 and first.closed))
        self.assertEqual([report["state"] for report in self.reports()], ["preparing", "ready"])

    def test_the_voices_loaded_are_the_first_the_wanted_and_those_already_made(self):
        made = []
        self.addCleanup(setattr, voice, "speech_voice_file", voice.speech_voice_file)
        voice.speech_voice_file = lambda exe, model, recording, cache, name=None: made.append(name) or f"{name}.gguf"
        reader = voice.Reader(self.root, self.root / "reference.pt", dict(SPEECH, cache=str(self.root)))
        for name in ("sample.wav", "presentation.wav"):
            (self.root / name).write_bytes(name.encode())
        first, second = patterns.get(patterns.DEFAULT), patterns.get(SECOND)
        self.assertEqual(reader.voices(first), {"nemu": "nemu.gguf"})  # the second one was never chosen: not made
        self.assertEqual(reader.voices(second), {"nemu": "nemu.gguf", "nemu-presentation": "nemu-presentation.gguf"})
        found = voice.speech_voice_path("m.gguf", self.root / "presentation.wav", str(self.root), second.voice)
        found.parent.mkdir(parents=True)
        found.write_bytes(b"made")
        self.assertEqual(set(reader.voices(first)), {"nemu", "nemu-presentation"})  # made once: loaded from then on


class WorkerTests(unittest.TestCase):
    """speech.cpp's own process, against the stand-in worker."""

    def start(self, voices):
        seen, sent = [], []

        def popen(command, **options):
            seen.append(command)
            options["stderr"] = subprocess.DEVNULL
            return subprocess.Popen([sys.executable, "-X", "utf8", str(HERE / "fake_speech_worker.py"), *command[1:]], **options)
        engine = voice.SpeechCppProcess("speech.exe", "model.gguf", voices, popen=popen)
        self.addCleanup(engine.close)
        send = engine.send
        engine.send = lambda message: sent.append(message) or send(message)
        return engine, seen, sent

    def test_one_process_knows_every_voice_and_a_line_names_its_own(self):
        engine, seen, sent = self.start({"nemu": "a.gguf", "nemu-presentation": "b.gguf"})
        command = seen[0]
        self.assertEqual([command[index + 1] for index, word in enumerate(command) if word == "--add-voice"],
                         ["nemu=a.gguf", "nemu-presentation=b.gguf"])
        self.assertEqual(len(seen), 1)
        engine.render("おかえり。", "neutral")
        engine.render("おかえり。", "joy", "presentation.1")
        first, second = sent
        self.assertEqual((first["voice"], first["text"]), ("nemu", "[gentle]おかえり。"))
        self.assertEqual(first["instructions"], delivery.FEELINGS["neutral"][1])
        self.assertEqual((second["voice"], second["text"]), ("nemu-presentation", "[happy, bright]おかえり。"))
        self.assertNotIn("instructions", second)  # the second voice is asked for by its tag alone

    def test_a_line_is_never_said_in_another_voice_when_its_own_is_missing(self):
        engine, _seen, sent = self.start("a.gguf")
        with self.assertRaises(RuntimeError):
            engine.render("おかえり。", "neutral", "presentation.1")
        self.assertEqual(sent, [])


if __name__ == "__main__":
    unittest.main()
