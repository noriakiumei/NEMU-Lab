"""Run with Python 3.12 (numpy for most tests). Lip sync of the voice worker (src-tauri/voice/lip_sync.py)."""
import importlib.util
import io
import math
from pathlib import Path
import sys
import unittest
import wave as wav

VOICE = Path(__file__).resolve().parents[1] / "src-tauri/voice"
spec = importlib.util.spec_from_file_location("lip_sync", VOICE / "lip_sync.py")
lip = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = lip
spec.loader.exec_module(lip)

try:
    import numpy  # noqa: F401
    HAVE_NUMPY = True
except ImportError:
    HAVE_NUMPY = False


def tone(parts, rate=24000):
    """A 16-bit wave of (seconds, loudness 0..1) parts: a buzz like a voice, or silence."""
    samples = []
    for seconds, level in parts:
        for i in range(int(seconds * rate)):
            t = i / rate
            value = sum(math.sin(2 * math.pi * 220 * k * t) / k for k in range(1, 12)) * 0.25 * level
            samples.append(int(max(-1, min(1, value)) * 32767))
    out = io.BytesIO()
    with wav.open(out, "wb") as clip:
        clip.setnchannels(1)
        clip.setsampwidth(2)
        clip.setframerate(rate)
        clip.writeframes(b"".join(s.to_bytes(2, "little", signed=True) for s in samples))
    return out.getvalue()


def dominant(frame):
    return "aiueo"[frame[1:].index(max(frame[1:]))]


class TextTests(unittest.TestCase):
    def test_kana_give_vowels_in_order(self):
        self.assertEqual("".join(lip.text_states("あっ、ここだ！")), "panpooap")
        # Katakana, small kana and long vowels
        self.assertEqual("".join(lip.text_states("キャー")), "paap")
        self.assertEqual("".join(lip.text_states("どうしたの")), "pooiaop")
        self.assertEqual("".join(lip.text_states("せんせい")), "penee" + "p")

    def test_kanji_and_latin_are_unknown_morae(self):
        self.assertEqual("".join(lip.text_states("作業ね")), "p****ep")
        # A space is a pause that may be skipped
        self.assertEqual("".join(lip.text_states("OK です")), "p*peup")

    def test_no_kana_no_text(self):
        self.assertEqual(lip.text_states(""), [])
        self.assertEqual(lip.text_states("……！"), [])


@unittest.skipUnless(HAVE_NUMPY, "numpy is not installed")
class TrackTests(unittest.TestCase):
    def test_loud_parts_open_and_silence_closes(self):
        track = lip.track(tone([(0.3, 1.0), (0.3, 0.0), (0.3, 1.0)]))
        self.assertEqual(track["fps"], lip.FPS)
        frames = track["frames"]
        self.assertGreater(len(frames), 40)
        middle = frames[len(frames) // 2]
        self.assertLess(middle[0], 15)
        self.assertGreater(max(f[0] for f in frames[:10]), 60)

    def test_text_puts_vowels_in_order(self):
        # Two sounds with a pause between them read as あ、お: the first is a and the second o, whatever the sound says
        frames = lip.track(tone([(0.05, 0), (0.3, 1.0), (0.25, 0.0), (0.3, 1.0), (0.05, 0)]), text="あ、お")["frames"]
        sounding = [f for f in frames if f[0] > 40]
        self.assertEqual(dominant(sounding[2]), "a")
        self.assertEqual(dominant(sounding[-3]), "o")

    def test_recorded_line(self):
        data = (VOICE / "happy-2.wav").read_bytes()
        frames = lip.track(data, text="あっ、ここだ！")["frames"]
        runs = []
        for frame in frames:
            vowel = dominant(frame) if frame[0] >= 30 else "."
            if not runs or runs[-1] != vowel:
                runs.append(vowel)
        self.assertEqual("".join(v for v in runs if v != "."), "aoa")

    def test_unreadable_wave(self):
        self.assertIsNone(lip.track(b"not a wave"))


class WithoutNumpyTests(unittest.TestCase):
    def test_loudness_only(self):
        found = lip.read_wave(tone([(0.2, 1.0), (0.2, 0.0)]))
        track = lip.loudness_only(*found)
        self.assertGreater(track["frames"][2][0], 50)
        self.assertLess(track["frames"][-2][0], 15)
        self.assertEqual(dominant(track["frames"][2]), "a")


if __name__ == "__main__":
    unittest.main()
