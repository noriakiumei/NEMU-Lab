"""Speech worker. The app sends one JSON message per line on stdin.

With an ElevenLabs key it reads with ElevenLabs v4 Turbo (#591, #610) and falls back to the offline Irodori engine."""

from collections import OrderedDict, deque
from array import array
import base64
from contextlib import redirect_stdout
import ctypes
from dataclasses import dataclass, replace
import gc
import io
import json
import os
from pathlib import Path
import random
import re
import shutil
import subprocess
import sys
from threading import Condition, Lock, Thread
import time
import urllib.error
import urllib.request
import importlib.util
import wave as wav


def sibling(name):
    """A module next to this file (loaded by path: the worker runs with -I, which leaves this folder off sys.path)."""
    if name not in sys.modules:
        spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(f"{name}.py"))
        module = importlib.util.module_from_spec(spec)
        sys.modules[name] = module
        spec.loader.exec_module(module)
    return sys.modules[name]


delivery = sibling("delivery")
patterns = sibling("patterns")  # after delivery, which it uses
reading = sibling("reading")
cited = sibling("cited")

MODEL = "Aratako/Irodori-TTS-v5-Small"
# The distilled model is made for 4 steps. The normal one sounds robotic with so few, so it gets more on a GPU.
FAST_MODEL = MODEL + "-MF"
STEPS = {"fast": 4, "cuda": 20, "cpu": 4}
THREADS = 6
# Below this much VRAM the codec runs on the CPU, to leave room for NEMU. and other apps.
SMALL_VRAM = 6 * 1024 ** 3


def roomy_gpu():
    if os.environ.get("NEMU_VOICE_DEVICE") == "cpu" or not shutil.which("nvidia-smi"):
        return False
    try:
        answer = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.total", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=10, creationflags=subprocess.CREATE_NO_WINDOW,
        )
        return int(answer.stdout.split()[0]) * 1024 ** 2 >= SMALL_VRAM
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return False


# A sentence takes 2-5 s on a GPU but loading takes 40-130 s: load at startup and keep it longer,
# unless that would fill the GPU (a 4 GB one has only 190 MiB left).
GPU = False
IDLE_SECONDS = 180
CACHE_BYTES = 8 * 1024 * 1024
# style -> (the tag in front of the text, how to speak, how long compared with what the model would make).
# The first four are the styles of the bubbles' lines and of the recorded ones; an answer's sentences are said in
# a feeling of delivery.FEELINGS (NEMU-Lab #82).
# These are the first voice's; every voice has its own (patterns.py).
STYLES = patterns.ORIGINAL_STYLES
OUTPUT_IDLE_SECONDS = 30  # Windows' sound output is let go after this long without a clip
HUSH_SECONDS = 1.5  # a hushed clip goes on by itself after this long: the app that hushed it may be gone
TIMING = os.environ.get("NEMU_VOICE_TIMING") == "1"
TIMING_OUTPUT = sys.stdout


# ElevenLabs (#591). v4 Turbo is made for real time (about 0.1 s plus the network) and reads audio tags (#610).
CLOUD_URL = "https://api.elevenlabs.io/v1/text-to-speech/{voice}?output_format=pcm_24000"
CLOUD_MODEL = "eleven_v4_turbo"
CLOUD_RATE = 24000
CLOUD_TIMEOUT = 8
# How long to use Irodori after a failure: a network error, too many requests or no credits left.
CLOUD_PAUSE = {"network": 30, "busy": 60, "credits": 1800}
# Eleven v4 has no speed setting, so the way of speaking is an audio tag in front of each sentence.
CLOUD_STYLES = {
    # Higher stability for NEMU.: less breath and wobble ("息遣い多すぎ").
    # NEMU.'s tags come from nemu_tagged(), not from here.
    "neutral": ({"stability": 0.7}, ""),
    "sleepy": ({"stability": 0.7}, ""),
    "happy": ({"stability": 0.4}, ""),
    "awkward": ({"stability": 0.5}, ""),
    # Nelka's lines (#610): calm. Only ElevenLabs has a voice for her.
    "nelka": ({"stability": 0.6}, "[calm] "),
}
# An answer's feelings (#82) are Irodori's and speech.cpp's; ElevenLabs says them all as it says a plain one.
CLOUD_STYLES.update({feeling: CLOUD_STYLES["neutral"] for feeling in delivery.FEELINGS})
NELKA = "nelka"
# NEMU. says every clause sleepily: [sleepy] goes in front of each one ("[sleepy]は1節1節でおく").
NEMU_CLAUSE_TAG = "[sleepy] "
NEMU_OPENER = "[眠たそうな声] "  # once at the start ([疲れた様子で] was dropped: "[疲れた様子で]をなくす")
# Now and then a later clause also gets this ("たまに途中の文節でも[眠そうな様子で]を入れて").
NEMU_SOMETIMES_TAG = "[眠そうな様子で] "
NEMU_SOMETIMES = 0.3  # chance for each clause after the first
# A clause ends after these marks, unless more marks or a closing bracket follow ("〜" is part of a word: ネムで〜す).
CLAUSE_END = re.compile(r"(?<=[、。，,!?！？…♪])(?=[^、。，,!?！？…♪」』）)\]])")


def nemu_tagged(text, chance=random.random):
    """The line with NEMU_CLAUSE_TAG before each clause, NEMU_OPENER once at the start,
    and NEMU_SOMETIMES_TAG before some of the later clauses."""
    clauses = [part.strip() for part in CLAUSE_END.split(text) if part.strip()]
    if not clauses:
        return NEMU_CLAUSE_TAG + NEMU_OPENER + text
    clauses[0] = NEMU_OPENER + clauses[0]
    for index in range(1, len(clauses)):
        if chance() < NEMU_SOMETIMES:
            clauses[index] = NEMU_SOMETIMES_TAG + clauses[index]
    return "".join(NEMU_CLAUSE_TAG + part for part in clauses)


class CloudError(Exception):
    """kind is "key" (the key or voice is wrong; stop until it changes) or a CLOUD_PAUSE key."""

    def __init__(self, kind, status=None, reason=""):
        # reason is ElevenLabs' own error name (such as missing_permissions). It never holds the key.
        super().__init__(" ".join(str(part) for part in ("ElevenLabs", kind, status, reason) if part))
        self.kind = kind
        self.reason = " ".join(str(part) for part in (status, reason) if part)


def error_name(detail):
    """ElevenLabs' error name from an error body, such as voice_not_found. Only short ASCII names."""
    try:
        found = json.loads(detail).get("detail", {})
        name = found.get("status") or found.get("code") or "" if isinstance(found, dict) else ""
    except (ValueError, AttributeError):
        return ""
    return name if isinstance(name, str) and len(name) <= 60 and name.replace("_", "").isalnum() and name.isascii() else ""


CLOUD_FAILURES = {"key": "キー・声の ID・モデルの設定", "busy": "混んでいる", "credits": "使える量の超過", "network": "つながらない"}


class Cloud:
    def __init__(self, key, voice, opener=urllib.request.urlopen, nelka=""):
        self.key, self.voice, self.opener, self.nelka = key, voice, opener, nelka

    def voice_for(self, style):
        """The voice ID for a style, or "" when there is none (Nelka without her own voice)."""
        return self.nelka if style == NELKA else self.voice

    def render(self, text, style):
        settings, tag = CLOUD_STYLES[style]
        body = json.dumps({
            "text": tag + text if style == NELKA else nemu_tagged(text), "model_id": CLOUD_MODEL, "language_code": "ja",
            "voice_settings": {"similarity_boost": 0.75, **settings},
        }, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(
            CLOUD_URL.format(voice=self.voice_for(style)), data=body, method="POST",
            headers={"xi-api-key": self.key, "Content-Type": "application/json", "Accept": "audio/pcm"},
        )
        try:
            with self.opener(request, timeout=CLOUD_TIMEOUT) as response:
                pcm = response.read()
        except urllib.error.HTTPError as error:
            detail = error.read(2000).decode("utf-8", "replace")
            reason = error_name(detail)
            if error.code in (400, 401, 403, 404, 422) and "quota" not in detail:
                raise CloudError("key", error.code, reason) from None
            if error.code == 429 and "quota" not in detail:
                raise CloudError("busy", error.code, reason) from None
            raise CloudError("credits" if "quota" in detail or error.code == 402 else "busy", error.code, reason) from None
        except (OSError, ValueError):
            raise CloudError("network") from None
        if len(pcm) < 2:
            raise CloudError("network")
        wave = io.BytesIO()
        with wav.open(wave, "wb") as out:
            out.setnchannels(1)
            out.setsampwidth(2)
            out.setframerate(CLOUD_RATE)
            out.writeframes(pcm[:len(pcm) // 2 * 2])
        return wave.getvalue()


# NEMU. speaks this much faster than ElevenLabs reads (Eleven v4 has no speed setting, and tags such as
# [早口で] made it only 4% faster). The pitch stays: WSOLA joins short pieces of the voice where they line up.
NEMU_SPEED = 1.4  # "発声速度はもとの1.4倍"
WSOLA_FRAME = 0.04  # s
WSOLA_SEARCH = 0.01  # s, how far each piece may shift to line up with the last one


def stretch(np, sound, rate, speed):
    """Play `sound` `speed` times as fast with the same pitch (WSOLA: overlap-add with the best-matching offset)."""
    frame = max(int(rate * WSOLA_FRAME) // 2 * 2, 8)
    hop = frame // 2
    search = int(rate * WSOLA_SEARCH)
    if len(sound) < frame + 2 * search or speed == 1:
        return sound
    window = np.hanning(frame)
    count = int((len(sound) - frame - search) / (hop * speed))
    out = np.zeros(count * hop + frame)
    norm = np.zeros_like(out)
    natural = 0  # where the last piece would continue on its own
    for index in range(count):
        target = int(index * hop * speed)
        if index == 0:
            start = 0
        else:
            low, high = max(target - search, 0), min(target + search, len(sound) - frame)
            if high <= low:
                start = min(max(target, 0), len(sound) - frame)
            else:
                # the offset whose start looks most like the continuation of the last piece
                want = sound[natural:natural + hop]
                spans = np.lib.stride_tricks.sliding_window_view(sound[low:high + hop], hop)
                start = low + int(np.argmax(spans @ want))
        out[index * hop:index * hop + frame] += sound[start:start + frame] * window
        norm[index * hop:index * hop + frame] += window
        natural = start + hop
    return out / np.maximum(norm, 1e-3)


def faster(data):
    """A 16-bit mono wave made NEMU_SPEED times as fast. Without numpy the wave is returned as it is."""
    try:
        import numpy as np
    except ImportError:
        return data
    with wav.open(io.BytesIO(data)) as clip:
        rate = clip.getframerate()
        if clip.getnchannels() != 1 or clip.getsampwidth() != 2:
            return data
        sound = np.frombuffer(clip.readframes(clip.getnframes()), dtype="<i2").astype(np.float64) / 32768
    sound = stretch(np, sound, rate, NEMU_SPEED)
    out = io.BytesIO()
    with wav.open(out, "wb") as clip:
        clip.setnchannels(1)
        clip.setsampwidth(2)
        clip.setframerate(rate)
        clip.writeframes((np.clip(sound, -1, 1) * 32767).astype("<i2").tobytes())
    return out.getvalue()


LIP_SYNC = None
LIP_SYNC_EVERY = 0.2  # s between the positions sent while a clip plays (the app keeps the mouth in step)
LIP_CACHE = 64  # mouth shapes kept for this many clips (the recorded lines come back often)


def lip_sync():
    """lip_sync.py next to this file, loaded when a clip first needs it."""
    global LIP_SYNC
    if LIP_SYNC is None:
        LIP_SYNC = sibling("lip_sync")
    return LIP_SYNC


def lip_report(**fields):
    """Tell the app the mouth shapes of the clip that starts playing ({"lip": {...}}), where it is ({"lipAt": s}),
    or that it stopped ({"lip": None}). The app moves the mouth of the character on the desktop (lip-sync.ts)."""
    print(json.dumps(fields, separators=(",", ":")), flush=True)


def pattern_report(pattern, state, reason=None):
    """Tells the app how far the chosen voice is: "preparing", "ready" or "failed" (the settings show it)."""
    report = {"id": pattern.id, "state": state, **({"reason": reason} if reason else {})}
    print(json.dumps({"pattern": report}, ensure_ascii=False), flush=True)
    note("pattern", id=pattern.id, state=state, reason=reason)


def pattern_of(key):
    """The voice a clip's key belongs to."""
    return patterns.get(key[2].split(".")[0]) if len(key) > 2 else patterns.PATTERNS[patterns.DEFAULT]


def stage(name):
    """Tell the app which stage the voice is in, for the debug display (#595). Other stdout lines go to the log."""
    print(json.dumps({"stage": name}, ensure_ascii=False), flush=True)


def sounding(on, hum=False):
    """Tell the app that a clip is about to sound (True) or has ended (False). While it is True the app's
    hands-free listening drops the microphone, so that it does not answer this voice (hear.rs).
    `hum` tells that the clip is one of her hums, so that the app does not take it for a song (music/mod.rs)."""
    print(json.dumps({"sounding": on, **({"hum": True} if hum else {})}), flush=True)


def tell_nodded(answer):
    """What became of a nod the app asked for (hear.rs counts them)."""
    print(json.dumps({"nodded": answer}), flush=True)


def tell_started(answer, waited):
    """Tell the app that a sentence of its answer number `answer` now sounds, `waited` seconds after it was handed
    over. The app measures how long an answer takes (hear/pace.rs)."""
    print(json.dumps({"started": {"answer": answer, "waited": round(waited, 3)}}), flush=True)


def voicing(on):
    """Tell the app whether anything is being made, waits or sounds. The app does not answer a voice it hears
    meanwhile, so that an answer is not stopped between its sentences (hear.rs). Unlike the stages, which are for
    the screen, this always goes back to False: when the line is stopped, fails or is dropped too."""
    print(json.dumps({"voicing": on}), flush=True)


def making(on):
    """Tell the app that a line is being made on the GPU (or is no longer). The built-in GPU is shared with the
    drawing of the character: while it draws 75 times a second the voice takes about twice as long (#80), so the
    app draws less for these moments (app/src/main.ts)."""
    print(json.dumps({"making": on}), flush=True)


def cut_report(answer, said):
    """Tell the app that NEMU.'s answer was stopped before all of it was said. `said` is the part that began to sound.
    It goes only to the app (for the next thing it tells the AI), never to a log."""
    # one write, so that a report of another thread does not come between the words and the end of the line
    sys.stdout.write(json.dumps({"cut": {"answer": answer, "said": said}}) + "\n")
    sys.stdout.flush()


def skipped(answer, busy):
    """Tell the app that a sentence of NEMU.'s answer (the app's number for it) stays without a voice, or stops in the
    middle (#75). The chat says so under that answer; `busy` is whether other programs kept every core busy."""
    print(json.dumps({"skipped": {"answer": answer, "reason": "busy" if busy else "failed"}}), flush=True)


def cloud_status(kind=None, reason=""):
    """Tell the app the last ElevenLabs failure (kind is a CloudError kind), or None after it reads again.
    The app shows it on the settings screen. reason is ElevenLabs' error name and status; never the key."""
    print(json.dumps({"cloud": {"failed": kind, "reason": reason}}, ensure_ascii=False), flush=True)


def timing(event, **fields):
    if TIMING:
        print(json.dumps(dict(event=event, at=time.time(), **fields)), file=TIMING_OUTPUT, flush=True)


# What happened to each line, in voice.log (#74): when no voice is heard, the log says at which step it stopped.
# One short line for each step. Never the words, the sound or a key: only kinds, counts, sizes and times.
HEARD_STOPS = ("heard", "talked_over")  # the "by" of a stop that comes from what the microphone heard (hear.rs)
NOTE_LIMIT = 4000  # lines for one run of the worker (about 400 KB); after that only what went wrong is written
NOTE_ALWAYS = ("dropped", "failed", "play_error", "silent", "quiet_device", "worker")
notes_written = 0


def note(event, **fields):
    """Write one line to the log: `voice 12:34:56.789 <event> key=value ...`. None values are left out."""
    global notes_written
    notes_written += 1
    if notes_written > NOTE_LIMIT and event not in NOTE_ALWAYS:
        if notes_written == NOTE_LIMIT + 1:
            print("voice: the log is long; from here only what goes wrong is written", file=sys.stderr, flush=True)
        return
    now = time.time()
    stamp = time.strftime("%H:%M:%S", time.localtime(now)) + f".{int(now * 1000) % 1000:03d}"
    parts = [f"{key}={value}" for key, value in fields.items() if value is not None]
    try:
        print(" ".join(["voice", stamp, event, *parts]), file=sys.stderr, flush=True)
    except (OSError, ValueError):
        pass  # the log must never stop the voice


def loudness(data):
    """(peak, rms) of a 16-bit wave as 0-1, from every 16th sample (fast enough for each clip). None if unreadable."""
    try:
        with wav.open(io.BytesIO(data), "rb") as clip:
            if clip.getsampwidth() != 2:
                return None
            samples = array("h", clip.readframes(clip.getnframes()))[::16]
    except (wav.Error, EOFError, ValueError):
        return None
    if not samples:
        return 0.0, 0.0
    peak = max(max(samples), -min(samples)) / 32768
    rms = (sum(sample * sample for sample in samples) / len(samples)) ** 0.5 / 32768
    return round(peak, 4), round(rms, 4)


SILENT_PEAK = 0.004  # under this (about -48 dB) a clip is taken as silent


# What NEMU. says while the user is still talking (decision 087): only words that fit whatever was said.
NODS = ("うん。", "うんうん。", "うん……。")
NOD_SECONDS = (0.12, 1.2)  # a clip shorter or longer than this did not come out as a nod
NOD_PEAK = 0.02
NOD_VOLUME = 0.7  # of her usual voice: it must not sound like taking the turn
# What she says at once when only her name is called (decision 108). RECORDED_HAIL stands in until they are made.
HAILS = ("ん？", "なに？", "はーい。")
HAIL_SECONDS = (0.15, 2.0)
RECORDED_HAIL = "どうしたの？"


def nod_clip(data, seconds=NOD_SECONDS, volume=NOD_VOLUME):
    """A made clip without the silence around it (it must sound at once), at `volume`. None if it is no such clip."""
    with wav.open(io.BytesIO(data), "rb") as clip:
        rate, channels, width = clip.getframerate(), clip.getnchannels(), clip.getsampwidth()
        samples = array("h", clip.readframes(clip.getnframes())) if (channels, width) == (1, 2) else array("h")
    floor = max((abs(sample) for sample in samples), default=0)
    if floor < NOD_PEAK * 32768:
        return None
    loud = [index for index, sample in enumerate(samples) if abs(sample) >= floor * 0.05]
    edge = rate // 50
    samples = samples[max(loud[0] - edge, 0):loud[-1] + edge]
    if not seconds[0] <= len(samples) / rate <= seconds[1]:
        return None
    return pcm_wave(scaled(samples.tobytes(), 2, volume), rate)


def wave_seconds(data):
    try:
        with wav.open(io.BytesIO(data), "rb") as clip:
            return round(clip.getnframes() / clip.getframerate(), 2)
    except (wav.Error, EOFError, ZeroDivisionError):
        return None


# A sentence that is nothing but a hum written out (「ふんふふーん♪」). The model would growl it: NEMU. hums only from her
# recordings (decision 094). 「ふーん。」 and 「ふんふん。」 are answers, and are read.
HUMMED = re.compile(r"(?=.*[♪♫]|(?:[^ん]*ふ[^ん]*ん){3})[ふうんらるーっ〜～~…・、。♪♫!！\s]+")


def speech_parts(text, finished):
    """Keep the words and remove Markdown decorations and sources. Leave unfinished sentences buffered."""
    text = cited.without(text, finished)
    text = re.sub(r"^\s*\x60{3,}[^\n]*|^\s*~{3,}[^\n]*", "", text, flags=re.M)
    text = re.sub(r"^\s{0,3}(?:#{1,6}|[-*+]|>)\s+", "", text, flags=re.M)
    text = re.sub(r"(\*{1,3}|_{1,3})(?=\S)([^\n]+?)(?<=\S)\1", r"\2", text)
    text = re.sub(r"[\x00-\x08\x0b-\x1f\x60]", "", text)
    spans = re.split(r"(?<=[。！？!?])(?=[^。！？!?」』）])|(?<=[。！？!?][」』）])|\n", text)
    if not finished and spans and not spans[-1].rstrip().endswith(tuple("。！？!?")) and not text.endswith("\n"):
        spans.pop()
    for span in spans:
        span = span.strip()
        while len(span) > 88:
            cut = max(span.rfind(mark, 20, 88) for mark in "、，, ") + 1 or 88
            yield span[:cut].strip()
            span = span[cut:].strip()
        if reading.sayable(span) and not HUMMED.fullmatch(span):  # not a lone "</div>"
            yield span


def pcm_wave(pcm, rate=48000):
    """16-bit mono PCM as a WAVE file in memory."""
    out = io.BytesIO()
    with wav.open(out, "wb") as clip:
        clip.setnchannels(1)
        clip.setsampwidth(2)
        clip.setframerate(rate)
        clip.writeframes(pcm)
    return out.getvalue()


class Stream:
    """A clip whose sound is still arriving (#78): it starts to play at its first piece, 0.3 s sooner for a sentence
    of 3 s than waiting for the whole. Only once the rest will arrive in time (SpeechCppProcess.render)."""

    def __init__(self, rate=48000):
        self.rate = rate
        self.lock = Lock()
        self.parts = []  # PCM, 16-bit mono
        self.closed = False  # no more pieces come (the end, a stop or a failure)
        self.whole = None  # the whole clip as a WAVE file, once it ended well

    def feed(self, pcm):
        with self.lock:
            self.parts.append(pcm)

    def close(self, whole=None):
        with self.lock:
            self.whole, self.closed = whole, True

    def since(self, count):
        """(the pieces after the first `count`, whether more may come)"""
        with self.lock:
            return self.parts[count:], self.closed


quick_start = delivery.split  # where a long first sentence is cut (#78, #84)


@dataclass(frozen=True)
class Job:
    turn: int
    key: tuple[str, str]
    queued: float
    expiry: float | None = None
    name: str = ""  # for the log: "<turn>.<number>"
    # False for a recorded line asked for while an answer is being prepared (#74): it is not part of the answer
    counted: bool = True
    answer: int | None = None  # the app's number of the answer this is a sentence of (chatNext)
    local: bool = False  # made on this PC whatever is set: the settings' comparison of the voices
    aside: bool = False  # a bubble said while an answer is being prepared (#74): never a part of the answer
    nod: bool = False  # a short "うん" while the user speaks (Reader.nod): the app is not told that it sounds
    asked: bool = False  # a line the user asked to hear (the settings' "listen"): what the app hears does not stop it


class WaveFormat(ctypes.Structure):
    _fields_ = [("format", ctypes.c_ushort), ("channels", ctypes.c_ushort),
                ("rate", ctypes.c_uint), ("bytes_per_sec", ctypes.c_uint),
                ("align", ctypes.c_ushort), ("bits", ctypes.c_ushort), ("extra", ctypes.c_ushort)]


class WaveHeader(ctypes.Structure):
    _fields_ = [("data", ctypes.c_void_p), ("size", ctypes.c_uint),
                ("recorded", ctypes.c_uint), ("user", ctypes.c_size_t),
                ("flags", ctypes.c_uint), ("loops", ctypes.c_uint),
                ("next", ctypes.c_void_p), ("reserved", ctypes.c_size_t)]


class WavePosition(ctypes.Structure):
    _fields_ = [("unit", ctypes.c_uint), ("offset", ctypes.c_uint), ("padding", ctypes.c_uint)]


def scaled(pcm, width, volume):
    """16-bit PCM at `volume` (0-1) of its loudness (#347). Other sample widths are left as they are."""
    if volume >= 1 or width != 2:
        return pcm
    numpy = sys.modules.get("numpy")  # loaded at the start when the Python has it (lip sync); 20 times as fast
    if numpy is not None:
        return (numpy.frombuffer(pcm, dtype="<i2") * volume).astype("<i2").tobytes()
    samples = array("h", pcm)
    for i, sample in enumerate(samples):
        samples[i] = int(sample * volume)
    return samples.tobytes()


class WindowsOutput:
    """Keep PCM in memory and cancel the actual Windows buffer on stop.

    The Windows output itself stays open between clips (#78): opening it took 0.15-0.2 s and closing it 0.05 s on
    a Core i5-1335U, before every clip, which was a fifth of a second of quiet between two sentences and before the
    first one. release() closes it (after a quiet while, and when the worker ends)."""
    shared = None  # ((channels, rate, width), handle) of the open output
    shared_lock = Lock()

    @classmethod
    def device(cls, key):
        """The open output for this format; opened (and the one of another format closed) when it is not."""
        with cls.shared_lock:
            if cls.shared and cls.shared[0] == key:
                return cls.shared[1]
            cls.release_locked()
            channels, rate, width = key
            handle = ctypes.c_void_p()
            fmt = WaveFormat(1, channels, rate, rate * channels * width, channels * width, width * 8, 0)
            cls.check("waveOutOpen", ctypes.windll.winmm.waveOutOpen(
                ctypes.byref(handle), ctypes.c_uint(-1), ctypes.byref(fmt), ctypes.c_size_t(0), ctypes.c_size_t(0), 0))
            cls.shared = (key, handle)
            return handle

    @classmethod
    def release_locked(cls):
        if cls.shared:
            handle, cls.shared = cls.shared[1], None
            ctypes.windll.winmm.waveOutReset(handle)
            ctypes.windll.winmm.waveOutClose(handle)

    @classmethod
    def release(cls):
        with cls.shared_lock:
            cls.release_locked()

    @classmethod
    def warm(cls):
        """Open the output before the first clip needs it (speech.cpp and the recorded lines: 48 kHz, mono, 16 bit)."""
        try:
            cls.device((1, 48000, 2))
        except OSError:
            pass  # the clip itself reports it (play_error)

    def __init__(self, data, volume=1.0):
        self.driver = ctypes.windll.winmm
        self.volume = volume
        with wav.open(io.BytesIO(data), "rb") as wave:
            channels, width, rate = wave.getnchannels(), wave.getsampwidth(), wave.getframerate()
            pcm = scaled(wave.readframes(wave.getnframes()), width, volume)
        self.align = channels * width
        self.rate = rate
        self.buffer = ctypes.create_string_buffer(pcm)
        self.header = WaveHeader(ctypes.cast(self.buffer, ctypes.c_void_p), len(pcm))
        self.more = []  # (buffer, header) of the pieces fed after the first (a Stream)
        self.threshold = 0
        if TIMING and width == 2:
            self.threshold = next((i * 2 for i, sample in enumerate(array("h", pcm)) if abs(sample) >= 128), len(pcm))
        key = (channels, rate, width)
        self.handle = self.device(key)
        try:
            self.check("waveOutPrepareHeader", self.driver.waveOutPrepareHeader(
                self.handle, ctypes.byref(self.header), ctypes.sizeof(self.header)))
        except OSError:
            # the kept output may have gone with its device (unplugged): open it again once
            self.release()
            self.handle = self.device(key)
            try:
                self.check("waveOutPrepareHeader", self.driver.waveOutPrepareHeader(
                    self.handle, ctypes.byref(self.header), ctypes.sizeof(self.header)))
            except OSError:
                self.release()
                raise

    @staticmethod
    def check(call, status):
        if status:
            # the MMSYSERR / WAVERR number of mmeapi.h (2: no such device, 4: in use, 32: format not supported)
            raise OSError(f"Windows wave output error {status} ({call})")

    def start(self):
        try:
            self.check("waveOutWrite", self.driver.waveOutWrite(self.handle, ctypes.byref(self.header), ctypes.sizeof(self.header)))
        except OSError:
            self.release()  # the next clip opens the output again
            raise

    def feed(self, pcm):
        """Add the next piece of a clip that is still arriving. Windows plays it after what it already has."""
        pcm = scaled(pcm, 2, self.volume)
        buffer = ctypes.create_string_buffer(pcm)
        header = WaveHeader(ctypes.cast(buffer, ctypes.c_void_p), len(pcm))
        self.check("waveOutPrepareHeader", self.driver.waveOutPrepareHeader(self.handle, ctypes.byref(header), ctypes.sizeof(header)))
        self.more.append((buffer, header))
        self.check("waveOutWrite", self.driver.waveOutWrite(self.handle, ctypes.byref(header), ctypes.sizeof(header)))

    def finished(self):
        """Windows played everything it was given (WHDR_DONE on every piece)."""
        return bool(self.header.flags & 1) and all(header.flags & 1 for _, header in self.more)

    def app_volume(self):
        """This app's own volume in the Windows mixer as 0-1 (the louder side), or None. Read only."""
        level = ctypes.c_uint(0)
        if self.driver.waveOutGetVolume(self.handle, ctypes.byref(level)):
            return None
        return round(max(level.value & 0xFFFF, level.value >> 16) / 0xFFFF, 2)

    def pause(self):
        self.driver.waveOutPause(self.handle)

    def resume(self):
        self.driver.waveOutRestart(self.handle)

    def stop(self):
        self.driver.waveOutReset(self.handle)

    def close(self):
        """End this clip. The output stays open for the next one; the reset puts its position back to 0."""
        self.stop()
        self.resume()  # a clip stopped while hushed must not leave the kept output paused
        for header in [self.header] + [header for _, header in self.more]:
            self.driver.waveOutUnprepareHeader(self.handle, ctypes.byref(header), ctypes.sizeof(header))

    def seconds(self):
        """How far it has played (s), or None when Windows does not say."""
        position = WavePosition(4)  # TIME_BYTES
        if self.driver.waveOutGetPosition(self.handle, ctypes.byref(position), ctypes.sizeof(position)):
            return None
        if position.unit == 4:
            return position.offset / (self.rate * self.align)
        if position.unit == 2:  # TIME_SAMPLES
            return position.offset / self.rate
        return None

    def at_sound(self):
        position = WavePosition(4)  # TIME_BYTES
        if self.driver.waveOutGetPosition(self.handle, ctypes.byref(position), ctypes.sizeof(position)):
            return False
        size = position.offset if position.unit == 4 else position.offset * self.align if position.unit == 2 else 0
        return size > self.threshold


class Guid(ctypes.Structure):
    _fields_ = [("a", ctypes.c_uint32), ("b", ctypes.c_uint16), ("c", ctypes.c_uint16), ("d", ctypes.c_ubyte * 8)]

    @classmethod
    def of(cls, text):
        guid = cls()
        if ctypes.windll.ole32.CLSIDFromString(ctypes.c_wchar_p("{" + text + "}"), ctypes.byref(guid)):
            raise OSError("bad GUID")
        return guid


def com_call(pointer, slot, *arguments):
    """Call the method at `slot` of a COM object's table. Each argument is (ctypes type, value)."""
    table = ctypes.cast(pointer, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
    method = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, *(kind for kind, _ in arguments))(table[slot])
    return method(pointer, *(value for _, value in arguments))


def device_volume():
    """(volume as 0-1, muted) of Windows' default output device, or None when it cannot be read.

    Only reads, for the log (#74: a muted or 0% device looks the same as a broken voice). The numbers are the
    places in IAudioEndpointVolume's table (endpointvolume.h): 9 is GetMasterVolumeLevelScalar and 15 is GetMute.
    14 is SetMute and 7 sets the volume: never call any other slot here."""
    held = []
    try:
        ole = ctypes.windll.ole32
        ole.CoInitializeEx(None, 0)  # for this thread; calling it again is harmless
        ole.CoCreateInstance.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_void_p]
        ole.CoCreateInstance.restype = ctypes.c_long
        enumerator, device, endpoint = ctypes.c_void_p(), ctypes.c_void_p(), ctypes.c_void_p()
        if ole.CoCreateInstance(ctypes.byref(Guid.of("BCDE0395-E52F-467C-8E3D-C4579291692E")), None, 23,
                                ctypes.byref(Guid.of("A95664D2-9614-4F35-A746-DE8DB63617E6")), ctypes.byref(enumerator)):
            return None
        held.append(enumerator)
        # IMMDeviceEnumerator 4: GetDefaultAudioEndpoint(eRender, eConsole, out device)
        if com_call(enumerator, 4, (ctypes.c_int, 0), (ctypes.c_int, 0), (ctypes.c_void_p, ctypes.byref(device))):
            return None
        held.append(device)
        # IMMDevice 3: Activate(IAudioEndpointVolume, CLSCTX_ALL, null, out endpoint)
        if com_call(device, 3, (ctypes.c_void_p, ctypes.byref(Guid.of("5CDF2C82-841E-4546-9722-0CF74078229A"))),
                    (ctypes.c_uint32, 23), (ctypes.c_void_p, None), (ctypes.c_void_p, ctypes.byref(endpoint))):
            return None
        held.append(endpoint)
        level, muted = ctypes.c_float(0), ctypes.c_int(0)
        if com_call(endpoint, 9, (ctypes.c_void_p, ctypes.byref(level))) or com_call(endpoint, 15, (ctypes.c_void_p, ctypes.byref(muted))):
            return None
        return round(level.value, 2), bool(muted.value)
    except (OSError, AttributeError, ValueError):
        return None
    finally:
        for pointer in reversed(held):
            com_call(pointer, 2)  # IUnknown 2: Release


# why a reading is reset when the user stops NEMU. (talks over her, presses the key, sends the next words, "stop")
CUT_BY_USER = ("chatStart", "stop", "chatStop")
# ...and who stops it without wanting it told
NOT_CUT = ("off", "consent", "enroll")


class Reader:
    def __init__(self, assets, reference, speech=None):
        self.reference = reference
        # text -> (the sound, the patterns it is in the voice of). None: the patterns that say `recorded`
        self.presets = {
            entry["text"]: ((assets / entry["file"]).read_bytes(), entry.get("voices"))
            for entry in json.loads((assets / "presets.json").read_text(encoding="utf-8"))
        }
        self.changed = Condition()
        self.jobs = deque()
        self.clips = deque()
        self.cache = OrderedDict()
        self.cache_bytes = 0
        self.turn = 0
        self.chat = False
        self.preload = False
        self.partial = ""
        self.chat_style = "neutral"  # whose answer is being read: "neutral" (NEMU.) or NELKA
        self.mood = delivery.Context()  # what the app said of NEMU.'s feeling when the answer began (#82)
        self.feelings = []  # the feelings of this answer's sentences so far
        self.answer = None  # the app's number of this answer, to say which one stayed without a voice (#75)
        self.gpu_stalls = 0  # times speech.cpp stopped answering on the GPU (#80)
        self.retried = None  # the line that was put back after such a stop (once)
        self.submitted = []
        self.base = 0  # submitted[:base] belongs to earlier answers of the same chat
        self.played = 0
        self.finishing = False
        self.output = None
        self.rendering = None
        self.playing = False  # a clip was taken to play and has not ended
        self.sounding = None  # the line of that clip
        self.stale = None  # the name of a bubble that a newer one replaced while it was made
        self.voicing = False  # what the app was last told (tell_voicing)
        self.sounded = []  # the sentences of the answer that began to sound (told if it is stopped)
        self.cloud = None
        self.cloud_config = None  # the (key, voice, nelka) last sent by the app
        self.cloud_paused_until = 0.0
        self.cloud_failed = None  # the (kind, reason) last told to the app, so that it is told once
        self.lips = OrderedDict()  # (text, style) -> (wave, mouth shapes of it) (lip_sync.track)
        self.lips_lock = Lock()  # the render and play threads both use self.lips
        self.hushed_until = 0.0
        self.volume = 1.0  # 0-1, set by the app; the next clip that starts playing uses it (#347)
        self.speech = speech  # speech.cpp's program and model (speech_settings()), or None for Irodori
        self.engine = None  # the loaded engine, so that a stop reaches the line it is making
        self.prepare = False  # make speech.cpp's voice file now, before the first answer needs it (#74)
        # How long a quiet time lets speech.cpp's model go (None: kept while the app runs). The settings change it.
        self.rest_seconds = SPEECH_IDLE_SECONDS
        self.rest_changed = False
        self.rested = False  # the model was let go after a quiet time, and no line has needed it since
        self.numbered = 0  # lines numbered so far, for the log
        self.deltas = 0  # pieces of the answer that arrived, for the log
        self.pattern = patterns.PATTERNS[patterns.DEFAULT]  # the voice NEMU. speaks in (the app says which)
        self.told = None  # the (pattern, state) last told to the app
        self.wanted = None  # the voice the engine is being loaded for
        self.nods = {}  # key -> the clip of a nod, or None when it could not be made
        self.ahead = deque()  # openers to make before they are needed (decision 103), (line, mood, sleepiness)
        self.nods_wanted = False  # the app asked for a nod: the ones missing are made in the next quiet moment
        self.nod_making = False  # one is being made: whatever else the voice is asked for stops it
        self.nodded = None  # the key of the last one
        self.hails = {}  # like nods, for the replies to her name (HAILS)
        self.hails_wanted = False
        self.hailed = None
        self.stands_in = False  # the first voice speaks in place of the chosen one (which this PC cannot make)

    def usable(self, pattern):
        """Whether the engine in use can make this voice."""
        return ("speechcpp" if self.speech else "irodori") in pattern.engines

    def key(self, text, style, pattern=None):
        """What a clip is kept under: Nelka's are not NEMU.'s, so no voice of hers is in them."""
        return (text, style) if style == NELKA else (pattern or self.pattern).key(text, style)

    def tell_voicing(self):
        """Called with the lock held, wherever a line is added, dropped or done."""
        making_now = self.rendering is not None and self.rendering.turn == self.turn
        on = bool(self.jobs or any(not clip[0].nod for clip in self.clips) or self.playing or making_now)
        if on != self.voicing:
            self.voicing = on
            voicing(on)

    def tell(self, pattern, state, reason=None):
        if self.told != (pattern.id, state):
            self.told = (pattern.id, state)
            pattern_report(pattern, state, reason)

    def reset(self, forget=False, why="newer", by=None):
        waiting = len(self.jobs) + len(self.clips) + bool(self.rendering) + bool(self.output)
        if waiting:
            note("dropped", turn=self.turn, lines=waiting, reason=why, by=by)
        # self.chat: something of the answer was still to come
        if self.chat and self.submitted and self.answer is not None and why in CUT_BY_USER and by not in NOT_CUT:
            cut_report(self.answer, "".join(text for answer, text in self.sounded if answer == self.answer))
        if why != "answer_revised":  # what was heard stays heard when the CLI rewrites the rest
            self.sounded = []
        self.turn += 1
        self.jobs.clear()
        self.clips.clear()
        self.chat = self.finishing = self.preload = False
        self.partial = ""
        self.submitted = []
        self.base = 0
        self.played = 0
        if forget:
            self.cache.clear()
            self.cache_bytes = 0
        if self.output:
            self.output.stop()
        self.hushed_until = 0.0
        self.tell_voicing()
        # speech.cpp stops the line it is making; Irodori cannot, and its late result is dropped by its turn.
        engine = self.engine
        if (self.rendering is not None or self.nod_making) and hasattr(engine, "cancel"):
            engine.cancel()

    def add(self, parts, style, expiry=None, direct=False, pattern=None, local=False, aside=False, asked=False):
        """aside: a bubble said while an answer is being prepared. It is not a sentence of the answer."""
        pattern = pattern or self.pattern
        answering = self.chat and not aside
        if style != NELKA and style not in pattern.styles:
            style = "neutral"
        for text in parts:
            busy = self.rendering and self.rendering.turn == self.turn
            said = style
            data = self.get_clip(self.key(text, style, pattern)) if direct and not self.jobs and not busy else None
            first = not (self.jobs or self.clips or busy or self.output or self.played)
            if data is None and answering and style == "neutral":
                # NEMU.'s own sentence, made here: the feeling its words show (#82). A recorded line stays as recorded.
                said = pattern.choose(text, delivery.Context(self.mood.mood, self.mood.sleepiness, tuple(self.feelings)))
                self.feelings.append(said)
                data = self.get_clip(self.key(text, said, pattern)) if direct and not self.jobs and not busy and said != style else None
            elif data is None and not pattern.recorded and style == "neutral":
                # A line of the app's own in a voice that has no recordings: said as its words read too.
                # (a bubble and the settings' "listen" are said awake: how sleepy she was at the last answer is old)
                said = pattern.choose(text)
                data = self.get_clip(self.key(text, said, pattern)) if direct and not self.jobs and not busy and said != style else None
            # The first words of an answer come sooner when a long first sentence is made in two (#78): its head
            # sounds while the rest is made. The head is not counted, so the answer ends after the rest.
            cut = data is None and first and answering and self.speech
            pieces = quick_start(text, said) if cut else [text]
            if cut and delivery.late(text, said):
                note("uncut", chars=len(text), expected=round(delivery.first_sound(text), 2))  # starts late, on purpose (#84)
            for index, piece in enumerate(pieces):
                self.numbered += 1
                job = Job(self.turn, self.key(piece, said, pattern), time.monotonic(), expiry, f"{self.turn}.{self.numbered}",
                          index == len(pieces) - 1 and not aside, self.answer if answering else None, local, aside,
                          asked=asked)
                if data is not None:
                    self.clips.append((job, *data))
                else:
                    self.jobs.append(job)
                note("queued", id=job.name, chars=len(piece), style=said, source=data[1] if data else "make",
                     head="yes" if index < len(pieces) - 1 else None,
                     pattern=pattern.id if pattern.id != patterns.DEFAULT else None)
        self.tell_voicing()

    def recording(self, text, pattern):
        """The recording of this line in this voice, or None."""
        sound, voices = self.presets.get(text, (None, None))
        return sound if (pattern.recorded if voices is None else pattern.id in voices) else None

    def hummed(self, text):
        """Whether this is a hum (decision 094): only ever played from its recording, never made by the model."""
        return self.presets.get(text, (None, None))[1] is not None

    def aside(self, text, style):
        """A recorded line asked for while an answer is being prepared and nothing sounds (#74): the "listen" button
        of the settings. It plays now and the answer goes on after it. Before, it was dropped without a word, so the
        button looked broken for as long as the model was loading. Returns False when it cannot play now."""
        clip = self.get_clip(self.key(text, style))
        if clip is None or clip[1] != "recorded" or self.output or self.clips:
            return False
        self.numbered += 1
        job = Job(self.turn, self.key(text, style), time.monotonic(), time.monotonic() + 15, f"{self.turn}.{self.numbered}", False)
        self.clips.append((job, *clip))
        note("queued", id=job.name, chars=len(text), style=style, source="recorded", aside="yes")
        self.tell_voicing()
        return True

    def dead(self, job):
        """Whether a line must not be heard any more."""
        return job.turn != self.turn or job.name == self.stale

    def say_bubble(self, text, style, queue):
        """A bubble of the app (NEMU-Lab #74). It never cuts a sentence that sounds, and never an answer:
        "next" waits for the sentence that sounds and takes the place of the bubbles still waiting,
        "more" goes on after the bubble before it, and "light" (a pat, a bump) is only said into the quiet.
        A bubble is said beside an answer only while none of the answer's sentences waits, is made or sounds."""
        if self.hummed(text) and self.recording(text, self.pattern) is None:
            note("dropped", turn=self.turn, lines=1, reason="no_hum_in_this_voice")
            return
        making = self.rendering if self.rendering and not self.dead(self.rendering) else None
        busy = bool(self.jobs or self.clips or self.sounding or making)
        mine = [*self.jobs, *(clip[0] for clip in self.clips), making, self.sounding]
        if self.chat and (self.finishing or self.played < len(self.submitted) or any(job and not job.aside for job in mine)):
            note("dropped", turn=self.turn, lines=1, reason="answer_in_progress")
            return
        if busy and queue == "light":
            note("dropped", turn=self.turn, lines=1, reason="already_talking")
            return
        if not self.chat and not self.sounding and (not busy or queue == "next"):
            self.reset(why="newer_bubble" if busy else "bubble")  # nothing sounds: what is being made is let go too
        elif busy and queue == "next":
            unheard = making is not None and not (self.sounding and making.name == self.sounding.name)
            if self.jobs or self.clips or unheard:
                note("dropped", turn=self.turn, lines=max(len(self.jobs) + len(self.clips), 1), reason="newer_bubble")
            self.jobs.clear()
            self.clips.clear()
            if unheard:  # it is not on the screen any more
                self.stale = making.name
                if hasattr(self.engine, "cancel"):
                    self.engine.cancel()
        parts = [text] if self.recording(text, self.pattern) else speech_parts(text, True)
        # late, it would not fit what is on the screen; the lines of one long talk wait for each other
        self.add(parts, style, time.monotonic() + (60 if queue == "more" else 15), direct=True, aside=self.chat)

    def nod(self, within):
        """A short "うん" while the user is still talking. It is only said into the quiet, never waits, and is never
        reported as her voice: the app goes on listening (its echo is taken out like any other sound of this PC).
        The first time there is none yet, and nothing is said. The app is told which of these happened."""
        if self.read_elsewhere():
            return tell_nodded("cloud")
        if self.chat or self.jobs or self.clips or self.rendering or self.output or self.playing:
            return tell_nodded("busy")
        self.nods_wanted = True
        ready = [key for key in self.nod_keys() if self.nods.get(key)]
        key = random.choice([key for key in ready if key != self.nodded] or ready or [None])
        if key is None:
            return tell_nodded("no_clip")
        self.nodded = key
        self.numbered += 1
        now = time.monotonic()
        self.clips.append((Job(self.turn, key, now, now + within, f"{self.turn}.{self.numbered}", False, nod=True), self.nods[key], "memory"))
        tell_nodded("sent")

    def hail(self, within):
        """The short reply to her name. Unlike a nod it may be said while an answer is still being thought of or made,
        but never over a sound. within 0 only asks for the clips to be made."""
        if self.read_elsewhere():
            return
        self.hails_wanted = True
        if within <= 0 or self.clips or self.output or self.playing:
            return
        ready = {key: self.hails[key] for key in self.hail_keys() if self.hails.get(key)}
        if not ready:
            key = self.key(RECORDED_HAIL, "neutral")
            recorded = self.recording(RECORDED_HAIL, self.pattern)
            ready = {key: recorded} if recorded else {}
        if not ready:
            return
        key = random.choice([key for key in ready if key != self.hailed] or list(ready))
        self.hailed = key
        self.numbered += 1
        now = time.monotonic()
        self.clips.append((Job(self.turn, key, now, now + within, f"{self.turn}.{self.numbered}", False, nod=True), ready[key], "memory"))

    def hail_keys(self):
        return [self.key(text, "neutral") for text in HAILS]

    def read_elsewhere(self):
        """ElevenLabs reads the answers (or did a moment ago): a nod made here would be another voice."""
        return self.cloud is not None and self.pattern.cloud

    def nod_keys(self):
        return [self.key(text, "neutral") for text in NODS]

    def ahead_due(self):
        """The next piece of an opener to make, or None. Like a nod: only with speech.cpp already loaded, never
        before a sentence that waits, and never for another voice than the one the answers are made in."""
        if not self.speech or self.jobs or self.clips or self.read_elsewhere() or (self.chat and not self.finishing):
            return None
        engine = self.engine
        if engine is None or getattr(engine, "gone", lambda: False)() or self.pattern.voice not in getattr(engine, "voices", (self.pattern.voice,)):
            return None
        while self.ahead:
            text, mood, sleepiness = self.ahead[0]
            # the same style and the same pieces as `add` gives the first sentence of an answer, so that it is found
            style = self.pattern.choose(text, delivery.Context(mood, sleepiness, ()))
            for piece in quick_start(text, style):
                key = self.key(piece, style)
                if not self.get_clip(key):
                    return key
            self.ahead.popleft()
        return None

    def make_ahead(self, engine, key):
        """Whether the engine is still good afterwards. A line that fails is given up."""
        good, shared = True, getattr(engine, "device", "") == "gpu"
        if shared:
            making(True)
        try:
            wave = engine.render(*key)
            with self.changed:
                self.remember(key, wave)
            note("ahead_made", length=wave_seconds(wave))
        except Cancelled:
            pass
        except Exception as error:  # an opener is never worth more than the voice itself
            print(f"ahead error: {type(error).__name__}: {str(error)[:120]}", file=sys.stderr, flush=True)
            good = isinstance(error, (wav.Error, EOFError))
            with self.changed:
                self.ahead.clear()
            if not good:
                self.gpu_failed(engine, error)
        finally:
            if shared:
                making(False)
        with self.changed:
            self.nod_making = False
        return good

    def nod_due(self):
        """The next nod to make, or None. Only with speech.cpp already loaded, and never beside an answer."""
        if not (self.nods_wanted or self.hails_wanted) or not self.speech or self.chat or self.jobs or self.clips or self.playing or self.read_elsewhere():
            return None
        engine = self.engine
        if engine is None or getattr(engine, "gone", lambda: False)() or self.pattern.voice not in getattr(engine, "voices", (self.pattern.voice,)):
            return None
        hail = next((key for key in self.hail_keys() if key not in self.hails), None) if self.hails_wanted else None
        return hail or (next((key for key in self.nod_keys() if key not in self.nods), None) if self.nods_wanted else None)

    def make_nod(self, engine, key):
        """Whether the engine is still good afterwards. A nod that fails is not made again; a stopped one is, later."""
        clip, shared, good, stopped = None, getattr(engine, "device", "") == "gpu", True, False
        if shared:
            making(True)
        try:
            wave = engine.render(*key)
            clip = nod_clip(wave, HAIL_SECONDS, 1.0) if key[0] in HAILS else nod_clip(wave)
        except Cancelled:
            stopped = True
        except Exception as error:  # a nod is never worth more than the voice itself
            print(f"nod error: {type(error).__name__}: {str(error)[:120]}", file=sys.stderr, flush=True)
            good = isinstance(error, (wav.Error, EOFError))
            if not good:
                self.gpu_failed(engine, error)
        finally:
            if shared:
                making(False)
        note("nod_made", length=wave_seconds(clip) if clip else None, ok="yes" if clip else "stopped" if stopped else "no")
        with self.changed:
            self.nod_making = False
            if not stopped:
                (self.hails if key[0] in HAILS else self.nods)[key] = clip
        return good

    def gpu_failed(self, engine, error):
        """Counts a GPU that got stuck, or a worker that ended while it made a line on it (#96)."""
        stuck = isinstance(error, TimeoutError)
        if (stuck or isinstance(error, WorkerEnded) and error.making) and getattr(engine, "device", "") == "gpu":
            self.gpu_stalls += 1
            if self.gpu_stalls >= GPU_STALLS and self.speech["device"] != "cpu":
                # the voice never needs the GPU: slower lines are better than lost ones. A driver that
                # ends the worker at every line counts too.
                self.speech["device"] = "cpu"
                note("failed", step="gpu", error="stalled" if stuck else "ended", count=self.gpu_stalls)

    def handle(self, message):
        with self.changed:
            kind = message["type"]
            if kind == "chatDelta":
                self.deltas += 1
            else:
                note("request", type=kind, chat="yes" if self.chat else "no", turn=self.turn,
                     by=message.get("by") if kind == "stop" else None,  # who stopped it: a fixed word, never what was heard
                     volume=message.get("volume") if kind == "volume" else None,
                     chars=len(message["text"]) if kind in ("bubble", "chatFinish") else None,
                     pieces=self.deltas if kind == "chatFinish" else None,
                     mood=message.get("mood") if kind == "chatNext" else None,
                     sleepiness=message.get("sleepiness") if kind == "chatNext" else None,
                     cloud=("yes" if message.get("key") else "no") if kind == "cloud" else None)
            if kind == "bubble" and message.get("queue"):
                self.say_bubble(message["text"].strip(), message["style"], message["queue"])
            elif kind == "bubble" and not self.chat:
                self.reset(why="bubble")
                text = message["text"].strip()
                style = message["style"]
                # "pattern" is the settings' "listen" of one voice: it is said in that voice, and the chosen one stays.
                heard = patterns.get(message["pattern"]) if message.get("pattern") else self.pattern
                if not self.usable(heard):
                    self.tell(heard, "failed", "engine")
                    heard = self.pattern
                parts = [text] if self.recording(text, heard) else speech_parts(text, True)
                # A newer utterance supersedes the next bubble. The deadline also drops cold results.
                # A voice heard for the first time is made first (some 20 s): "listen" waits for it, a bubble does not.
                wait = 90 if message.get("pattern") else 15
                self.add(parts, style, time.monotonic() + wait, direct=True, pattern=heard, local=bool(message.get("pattern")), asked=True)
            elif kind == "bubble":
                # An answer is being read or prepared: it goes first. A recorded line may still play in the quiet.
                if message.get("pattern") or not self.aside(message["text"].strip(), message["style"]):
                    note("dropped", turn=self.turn, lines=1, reason="answer_in_progress")
            elif kind == "pattern":
                chosen = patterns.get(message.get("id"))
                self.stands_in = not self.usable(chosen)
                if self.stands_in:
                    # this voice needs speech.cpp: the first voice speaks, and the settings say why
                    self.tell(chosen, "failed", "engine")
                    chosen = patterns.PATTERNS[patterns.DEFAULT]
                if chosen is not self.pattern:
                    # Nothing made or sounding in the other voice may be heard from here on: the turn moves on,
                    # which drops the line being made, the lines waiting and the one that sounds.
                    self.reset(why="pattern")
                    self.pattern = chosen
                    self.told = None
                if self.speech and (message.get("load") or chosen.id != patterns.DEFAULT):
                    self.prepare = True  # its voice joins the model now, not inside the next answer
                    self.preload = self.preload or not self.rested
            elif kind == "ahead":
                felt = not self.stands_in
                mood = str(message.get("mood") or "") if felt else ""
                sleepiness = float(message.get("sleepiness") or 0) if felt else 0.0
                self.ahead = deque((part, mood, sleepiness) for line in message.get("lines", [])
                                   for part in speech_parts(str(line), True))
            elif kind == "nod":
                self.nod(float(message.get("within") or 0))
            elif kind == "hail":
                self.hail(float(message.get("within") or 0))
            elif kind == "hush":
                # The user may be talking over NEMU. (hear/over.rs): the clip rests for a moment, and goes on or stops.
                self.hushed_until = time.monotonic() + HUSH_SECONDS if message.get("on") else 0.0
            elif kind == "volume":
                self.volume = min(1.0, max(0.0, float(message["volume"])))
            elif kind == "rest":
                # The settings' "let the voice go while quiet" (NEMU-Lab #155): seconds, or nothing to keep it.
                seconds = message.get("seconds")
                self.rest_seconds = float(seconds) if seconds else SPEECH_IDLE_SECONDS
                self.rest_changed = True
            elif kind == "warm":
                # speech.cpp loads here too (#78): on this PC's own GPU it takes 2-9 s to load, which the first
                # answer must not wait for. It stays loaded while the app runs (SPEECH_IDLE_SECONDS). Not when
                # ElevenLabs reads the answers (render_loop): then it loads only after ElevenLabs fails.
                # Let go while quiet (#155): changing a setting (the app sends "warm" with each) must not load it
                # again. The next line does.
                self.preload = self.preload or ((GPU or bool(self.speech)) and not self.rested)
                # Its voice file is made here, once: made inside the first answer, that answer stayed silent
                # for a minute or more (#74).
                self.prepare = bool(self.speech)
            elif kind == "chatStart":
                warm = getattr(WindowsOutput, "warm", None)
                if warm:
                    Thread(target=warm, daemon=True).start()  # 0.15 s the first sentence need not wait for
                self.reset(why="chatStart")
                self.deltas = 0
                self.chat = self.preload = True
            elif kind == "chatNext":
                # Another answer in the same chat waits for the previous one to finish playing.
                if not self.chat:
                    self.reset(why="chatNext")
                self.chat_style = NELKA if message.get("nelka") else "neutral"
                # The app may say how NEMU. feels (the persona and feeling system, V2); without it, the words decide.
                # Not when the first voice stands in for one this PC cannot make: that mood was meant for the other.
                felt = not self.stands_in
                self.mood = delivery.Context(str(message.get("mood") or ""), float(message.get("sleepiness") or 0)) if felt else delivery.Context()
                self.feelings = []
                self.answer = message.get("answer")
                self.chat = True
                # Irodori has no voice for Nelka, so her answers do not load it.
                self.preload = self.preload or self.chat_style != NELKA
                self.finishing = False
                self.partial = ""
                self.base = len(self.submitted)
            elif kind == "chatDelta" and self.chat and not self.finishing:
                self.partial += message["text"]
                if any(mark in message["text"] for mark in "。！？!?\n"):
                    self.update_chat(self.submitted[:self.base] + list(speech_parts(self.partial, False)))
            elif kind == "chatFinish" and self.chat and not self.finishing:
                parts = self.submitted[:self.base] + list(speech_parts(message["text"], True))
                if parts[:len(self.submitted)] != self.submitted:
                    # A CLI can revise its streamed answer. Keep only the matching spoken prefix.
                    heard = 0
                    for final, spoken in zip(parts, self.submitted[:self.played]):
                        if final != spoken:
                            break
                        heard += 1
                    self.reset(why="answer_revised")
                    self.chat = True
                    self.submitted = parts[:heard]
                    self.played = heard
                self.update_chat(parts)
                self.partial = ""
                self.finishing = True
                self.maybe_end()
            elif kind == "cloud":
                key, voice, nelka = message.get("key", ""), message.get("voice", ""), message.get("nelka", "")
                same = self.cloud_config == (key, voice, nelka)
                self.cloud_config = (key, voice, nelka)
                # The app sends this at start, on save, and before every chat: a failure never lasts past the next chat
                self.cloud = Cloud(key, voice, nelka=nelka) if key and voice else None
                self.cloud_paused_until = 0.0
                self.cloud_failed = None  # the app forgets the failure when the key or voice is saved again
                if not same:
                    # Clips made with the other voice would mix two voices.
                    self.cache.clear()
                    self.cache_bytes = 0
            elif kind == "humStop":
                # Only the hum goes. A line that waits behind it is said after all.
                jobs = [job for job in self.jobs if not self.hummed(job.key[0])]
                clips = [clip for clip in self.clips if not self.hummed(clip[0].key[0])]
                if self.sounding and self.hummed(self.sounding.key[0]) and not self.chat:
                    making = self.rendering if self.rendering and not self.dead(self.rendering) else None
                    self.reset(why="humStop")
                    if making:
                        jobs.insert(0, making)
                    jobs = [replace(job, turn=self.turn) for job in jobs]
                    clips = [(replace(clip[0], turn=self.turn), *clip[1:]) for clip in clips]
                self.jobs = deque(jobs)
                self.clips = deque(clips)
                self.tell_voicing()
            elif kind == "stop" and message.get("by") in HEARD_STOPS and not self.chat and self.asked_waits():
                # A voice or a noise the app heard must not swallow the line the user pressed "listen" for.
                note("kept", turn=self.turn, by=message.get("by"))
                self.hushed_until = 0.0  # no "go on" follows a stop: do not leave the line resting
            elif kind in ("stop", "forget") or (kind == "chatStop" and self.chat):
                if kind == "forget":
                    self.ahead.clear()
                self.reset(forget=kind == "forget", why=kind, by=message.get("by"))
            self.changed.notify_all()

    def asked_waits(self):
        """Whether a line the user asked to hear is still to be made, waits or sounds."""
        jobs = [*self.jobs, *(clip[0] for clip in self.clips), self.rendering, self.sounding]
        return any(job and job.asked and not self.dead(job) for job in jobs)

    def update_chat(self, parts):
        if parts[:len(self.submitted)] == self.submitted:
            self.add(parts[len(self.submitted):], self.chat_style, direct=True)
            self.submitted = parts

    def maybe_end(self):
        if self.finishing and self.played >= len(self.submitted) and not self.output:
            self.chat = self.finishing = False
            self.submitted = []
            self.base = self.played = 0

    def get_clip(self, key):
        # The recorded lines are NEMU.'s voice.
        sound = self.recording(key[0], pattern_of(key)) if key[1] != NELKA else None
        if sound:
            return sound, "recorded"
        if key in self.cache:
            self.cache.move_to_end(key)
            return self.cache[key], "memory"
        return None

    def cloud_ready(self):
        # only the first voice may be read outside this PC; every other one is made here, whatever is set
        return self.cloud is not None and self.pattern.cloud and time.monotonic() >= self.cloud_paused_until

    def render_cloud(self, key):
        """Read with ElevenLabs. On failure, pause it and return None so that Irodori reads instead."""
        with self.changed:
            cloud = self.cloud if self.cloud_ready() else None
        if cloud is None or len(key) != 2 or not cloud.voice_for(key[1]):
            return None
        started = time.monotonic()
        try:
            wave = cloud.render(*key)
        except CloudError as error:
            print(error, file=sys.stderr, flush=True)
            timing("cloud_failed", kind=error.kind)
            # Shown in the debug display, so that a fall back to Irodori has a visible reason.
            stage(f"ElevenLabs 失敗：{CLOUD_FAILURES[error.kind]}（{error.reason or error.kind}）")
            with self.changed:
                if self.cloud is cloud:
                    if error.kind == "key":
                        self.cloud = None
                    else:
                        self.cloud_paused_until = time.monotonic() + CLOUD_PAUSE[error.kind]
                tell = self.cloud_failed != (error.kind, error.reason)
                self.cloud_failed = (error.kind, error.reason)
            if tell:
                cloud_status(error.kind, error.reason)
            return None
        with self.changed:
            recovered, self.cloud_failed = self.cloud_failed is not None, None
        if recovered:
            cloud_status()
        if key[1] != NELKA:
            try:
                wave = faster(wave)
            except Exception as error:  # the voice at its own speed is better than none (an error here stopped every voice)
                print(f"faster error: {type(error).__name__}: {error}", file=sys.stderr, flush=True)
        timing("rendered", source="cloud", seconds=round(time.monotonic() - started, 3))
        return wave

    def lip_for(self, key, wave):
        """The mouth shapes for a clip (made once for each line and kept). None if they cannot be made:
        lip sync must never stop the voice."""
        with self.lips_lock:
            found = self.lips.get(key)
            if found is not None and found[0] is wave:
                self.lips.move_to_end(key)
                return found[1]
        try:
            shapes = lip_sync().track(wave, "nelka" if key[1] == NELKA else "nemu", reading.spoken(key[0]))
        except Exception as error:
            print(f"lip sync error: {type(error).__name__}: {error}", file=sys.stderr, flush=True)
            shapes = None
        with self.lips_lock:
            self.lips[key] = (wave, shapes)
            while len(self.lips) > LIP_CACHE:
                self.lips.popitem(last=False)
        return shapes

    def remember(self, key, wave):
        if len(wave) > CACHE_BYTES:
            return
        while self.cache_bytes + len(wave) > CACHE_BYTES:
            self.cache_bytes -= len(self.cache.popitem(last=False)[1])
        self.cache[key] = wave
        self.cache_bytes += len(wave)

    def render_loop(self, root):
        engine = None
        while True:
            with self.changed:
                # While a clip plays, allow one more to be generated and buffered.
                available = self.changed.wait_for(
                    lambda: self.rest_changed or self.preload or self.prepare or (self.jobs and not self.clips)
                    or self.ahead_due() or self.nod_due(),
                    (self.rest_seconds if self.speech else IDLE_SECONDS) if engine else None,  # None: kept
                )
                if self.rest_changed:  # the settings changed how long it is kept: wait again, from now
                    self.rest_changed = False
                    continue
                if not available:
                    engine.close()
                    engine = self.engine = None
                    gc.collect()
                    timing("unloaded")
                    note("engine", state="unloaded", reason="idle")
                    self.rested = True
                    continue
                ahead = None if self.preload or self.prepare else self.ahead_due()
                nod = None if self.preload or self.prepare or ahead else self.nod_due()  # None too while a line waits
                self.nod_making = nod is not None or ahead is not None  # either is stopped when the voice is wanted
                # With ElevenLabs, load Irodori only when it is needed as the fallback.
                preload, self.preload = self.preload and not self.cloud_ready(), False
                prepare, self.prepare = self.prepare, False
                job = self.jobs.popleft() if self.jobs and not self.clips else None
                self.rendering = job
                clip = self.get_clip(job.key) if job else None
                wanted = pattern_of(job.key) if job else self.pattern  # the voice the engine must know now
            if ahead or nod:
                if not (self.make_ahead(engine, ahead) if ahead else self.make_nod(engine, nod)):
                    engine.close()
                    engine = self.engine = None
                continue
            streamed = []  # the Stream, when this line began to play before it was whole
            if prepare and not engine:
                began = time.monotonic()
                self.voice_file()
                if wanted.id != patterns.DEFAULT and self.usable(wanted):
                    self.tell(wanted, "preparing")
                    self.voice_file(wanted)
                if not job and time.monotonic() - began > 1:
                    with self.changed:
                        quiet = not (self.jobs or self.clips or self.output)
                    if quiet:
                        stage("終わり")  # it was made here ("声の準備中"), and nothing waits or sounds
            started = time.monotonic()
            cores = cpu_times()
            unmade = False  # this line failed for good (not stopped, not one to make again)
            if job and not clip and job.turn == self.turn and not job.local:
                if self.output is None and self.cloud_ready():  # while a clip plays, the next one is made ahead
                    stage("声を作っている（ElevenLabs）")
                try:
                    wave = self.render_cloud(job.key)
                except Exception as error:  # keep this thread alive: Irodori reads instead
                    print(f"ElevenLabs error: {type(error).__name__}: {error}", file=sys.stderr, flush=True)
                    wave = None
                clip = (wave, "cloud") if wave else None
            # Irodori has no voice for Nelka: without ElevenLabs her line is skipped (counted as played).
            if preload or (job and not clip and job.key[1] != NELKA):
                name = "speech.cpp" if self.speech else "Irodori"
                try:
                    if engine and getattr(engine, "gone", lambda: False)():
                        # it ended while it waited (#96): loaded again now, beside the AI's thinking, not at the first line
                        note("engine", state="reloading", reason="ended")
                        engine.close()
                        engine = self.engine = None
                    if engine and wanted.voice not in getattr(engine, "voices", (wanted.voice,)):
                        # the model was loaded before this voice's file was there: it starts again with it (a few seconds)
                        note("engine", state="reloading", reason="voice", pattern=wanted.id)
                        engine.close()
                        engine = self.engine = None
                    if not engine:
                        if wanted.id != patterns.DEFAULT:
                            self.tell(wanted, "preparing")
                        if job:
                            stage("声のモデルを読み込み中")
                        loading = time.monotonic()
                        note("engine", state="loading", engine=name, id=job.name if job else None)
                        self.wanted = wanted
                        engine = self.engine = self.load_engine(root)
                        note("engine", state="ready", engine=name, seconds=round(time.monotonic() - loading, 1))
                        self.rested = False
                        if job and job.expiry:
                            # The line waited for the model (let go while quiet, #155), not for its voice: the time
                            # the loading took is not counted against it, or a bubble's 15 s end before it sounds.
                            with self.changed:
                                late = time.monotonic() - loading
                                job = replace(job, expiry=job.expiry + late)
                                self.rendering = job
                                # the sentences after it waited for the same loading
                                self.jobs = deque(replace(rest, expiry=rest.expiry + late) if rest.expiry else rest
                                                  for rest in self.jobs)
                    if wanted.id != patterns.DEFAULT or self.told:
                        self.tell(wanted, "ready")
                    if job and not clip:
                        if self.output is None:  # while a clip plays, the next one is made ahead
                            stage("声を作っている（speech.cpp）" if self.speech else "声を作っている（Irodori）")
                    if job and not clip and job.key[1] != NELKA:  # the model may be loading for the next answer: never for her line
                        with self.changed:
                            if self.dead(job):
                                self.rendering = None
                                self.tell_voicing()
                                continue
                        started = time.monotonic()
                        shared = getattr(engine, "device", "") == "gpu"
                        if shared:
                            making(True)
                        try:
                            if getattr(engine, "streams", False):
                                clip = engine.render(*job.key, early=lambda job=job: self.stream_for(job, streamed),
                                                     piece_of_sentence=not job.counted), "live"
                            else:
                                clip = engine.render(*job.key), "live"
                        finally:
                            if shared:
                                making(False)
                except Cancelled:
                    clip = None  # stopped on purpose: the model stays loaded for the next answer
                    note("dropped", id=job.name if job else None, lines=1, reason="cancelled_while_made")
                except Exception as error:
                    # The line is skipped (the text is already on the screen). Nothing is sent anywhere else:
                    # the local voice never falls back to a service outside this PC.
                    print(f"{name} error: {type(error).__name__}: {str(error)[:120]}", file=sys.stderr, flush=True)
                    timing("engine_failed", engine=name, error=type(error).__name__)
                    if wanted.id != patterns.DEFAULT:
                        self.told = None
                        self.tell(wanted, "failed", "stalled" if isinstance(error, TimeoutError) else "start")
                    note("failed", id=job.name if job else None, engine=name, error=type(error).__name__,
                         seconds=round(time.monotonic() - started, 1))
                    stuck = isinstance(error, TimeoutError)
                    unmade = True
                    # The worker had ended, while it waited or during this line (#96). One that cannot even start
                    # (no engine) is not tried again here.
                    ended = engine is not None and isinstance(error, WorkerEnded)
                    self.gpu_failed(engine, error)
                    if engine:
                        engine.close()
                        engine = self.engine = None
                    if (stuck or ended) and job and not streamed and self.retried != job.name:
                        # nothing of the line was heard yet: it is made again once the worker is back, not lost
                        self.retried = job.name
                        with self.changed:
                            self.rendering = None
                            if job.turn == self.turn:
                                self.jobs.appendleft(job)
                                note("retry", id=job.name)
                        job = None
            if job and clip and clip[1] != "recorded" and clip[1] != "memory":
                level = loudness(clip[0])
                note("made", id=job.name, source=clip[1], seconds=round(time.monotonic() - started, 2),
                     length=wave_seconds(clip[0]), peak=level[0] if level else None, rms=level[1] if level else None)
                if level and level[0] < SILENT_PEAK:
                    note("silent", id=job.name, step="made", peak=level[0])
            if job:
                ahead = False
                with self.changed:
                    self.rendering = None
                    if self.dead(job):
                        if clip:
                            note("dropped", id=job.name, lines=1, reason="newer_while_made")
                        self.tell_voicing()
                        continue
                    if unmade and job.answer is not None and job.key[1] != NELKA:
                        skipped(job.answer, cpu_busy(cores, cpu_times()) >= BUSY_CPU)
                    if clip:
                        if clip[1] in ("live", "cloud"):
                            self.remember(job.key, clip[0])
                        if not streamed:
                            self.clips.append((job, *clip))
                            ahead = bool(self.output) or len(self.clips) > 1
                    elif not streamed:  # a line that already sounds was counted when it started
                        if job.key[1] == NELKA:
                            note("dropped", id=job.name, lines=1, reason="no_voice_for_nelka")
                        if job.counted:
                            self.played += 1
                        self.maybe_end()
                    self.tell_voicing()
                    self.changed.notify_all()
                if clip and ahead:
                    self.lip_for(job.key, clip[0])  # made here, while the clip before still plays

    def stream_for(self, job, streamed):
        """Called at a line's first sound: the line joins the clips to play now, as a Stream that is still arriving.

        Behind a line that still sounds too: it then starts the moment that one ends, not when all of it is made
        (a line made in 1.4 s behind a 1 s line left 0.4 s of silence in the middle of a sentence). SpeechCppProcess
        calls this only once the rest will arrive in time (enough_to_start).
        """
        with self.changed:
            if self.dead(job):
                return None
            stream = Stream()
            streamed.append(stream)
            self.clips.append((job, stream, "live"))
            self.changed.notify_all()
            return stream

    def voice_file(self, pattern=None):
        """speech.cpp's voice file for a voice of NEMU.'s (made on the first use, about a minute; later it is only found)."""
        pattern = pattern or patterns.PATTERNS[patterns.DEFAULT]
        recording = self.reference.with_name(pattern.reference)
        try:
            return speech_voice_file(self.speech["exe"], self.speech["model"], recording, self.speech.get("cache"),
                                     name=pattern.voice)
        except Exception as error:  # the recording itself works too, only slower to load
            note("failed", step="voice_file", error=type(error).__name__)
            return recording

    def voices(self, wanted):
        """The voices the model is loaded with, name -> file: the first one, the one wanted now, and every other
        whose file is already made. A voice nobody chose yet costs nothing: its file is made when it is chosen
        (once, "声の準備中"), and from the next start on it is loaded with the rest, so changing voices needs no wait."""
        found = {}
        for pattern in patterns.PATTERNS.values():
            if "speechcpp" not in pattern.engines:
                continue
            recording = self.reference.with_name(pattern.reference)
            if pattern.id in (patterns.DEFAULT, wanted.id) or recording.is_file() and speech_voice_path(
                    self.speech["model"], recording, self.speech.get("cache"), pattern.voice).is_file():
                found[pattern.voice] = self.voice_file(pattern)
        return found

    def load_engine(self, root):
        if self.speech:
            return speech_engine(self.speech["exe"], self.speech["model"],
                                 self.voices(self.wanted or self.pattern), self.speech["device"])
        return SynthesisProcess(root, self.reference)

    def close_engine(self):
        """When the app goes away: no speech.cpp process is left behind."""
        engine, self.engine = self.engine, None
        if engine:
            engine.close()

    def play_loop(self):
        while True:
            with self.changed:
                if not self.changed.wait_for(lambda: self.clips, OUTPUT_IDLE_SECONDS):
                    release = getattr(WindowsOutput, "release", None)
                    if release and not self.chat:
                        release()  # Windows' output is not held while nothing is said
                    continue
                job, wave, source = self.clips.popleft()
                self.changed.notify_all()
                if job.turn != self.turn:
                    note("dropped", id=job.name, lines=1, reason="newer_before_play")
                    self.tell_voicing()
                    continue
                if job.expiry and time.monotonic() > job.expiry:
                    timing("expired", source=source)
                    note("dropped", id=job.name, lines=1, reason="too_late",
                         waited=round(time.monotonic() - job.queued, 1))
                    self.tell_voicing()
                    continue
                if not job.nod:
                    self.playing = True
                    self.sounding = job
            output = None
            stream, fed = (wave, 1) if isinstance(wave, Stream) else (None, 0)
            if stream:
                parts, closed = stream.since(0)
                while not parts and not closed:  # it joined the clips a moment before its first piece is in it
                    time.sleep(0.001)
                    parts, closed = stream.since(0)
                wave = pcm_wave(parts[0] if parts else b"", stream.rate)  # its first piece; the rest is fed as it comes
            # The mouth shapes take 0.1 s (0.3 s the first time): they are made beside the start of the sound, not
            # before it (#78). A clip that waited behind another already has them (made while that one sounded).
            lips = []
            Thread(target=self.lips_into, args=(lips, job, wave, stream), daemon=True).start()
            lips_shown = False
            started = heard = None
            whole = False
            try:
                if not job.nod:
                    sounding(True, self.hummed(job.key[0]))  # before the output opens; the finally below always tells the end
                output = WindowsOutput(wave, self.volume)
                facts = self.play_facts(wave, output)  # read before the lock: Windows is asked for its volume
                with self.changed:
                    if job.turn != self.turn:
                        note("dropped", id=job.name, lines=1, reason="newer_before_play")
                        continue
                    if job.nod and time.monotonic() > job.expiry:  # opening the output took too long
                        note("dropped", id=job.name, lines=1, reason="too_late")
                        continue
                    output.start()
                    started = time.monotonic()
                    if not job.nod:
                        stage("読み上げ中")
                    if job.answer is not None:
                        tell_started(job.answer, started - job.queued)
                    self.output = output
                    if job.counted:
                        self.played += 1
                    if job.answer is not None and not job.aside:
                        self.sounded.append((job.answer, job.key[0]))
                    timing("play_start", source=source, queued=round(time.monotonic() - job.queued, 3), size=len(wave),
                           stream=bool(stream))
                    self.note_play(job, source, facts, stream)
                    audible = paused = False
                    told = time.monotonic()
                    while job.turn == self.turn:
                        if paused != (time.monotonic() < self.hushed_until):
                            paused = not paused
                            (output.pause if paused else output.resume)()
                        if stream:
                            parts, closed = stream.since(fed)
                            for part in parts:
                                output.feed(part)
                            fed += len(parts)
                            if closed and not parts and output.finished():
                                break
                        elif output.header.flags & 1:  # WHDR_DONE
                            break
                        if lips:
                            shapes = lips.pop(0)
                            if shapes and shapes["frames"]:
                                lip_report(lip={"speaker": "nelka" if job.key[1] == NELKA else "nemu", **shapes})
                                lips_shown = True
                                at = output.seconds()
                                if at:
                                    lip_report(lipAt=round(at, 3))  # the sound is already this far
                        if TIMING and not audible and output.at_sound():
                            audible = True
                            timing("audible", source=source)
                        if lips_shown and time.monotonic() - told >= LIP_SYNC_EVERY:
                            told = time.monotonic()
                            at = output.seconds()
                            if at is not None:
                                lip_report(lipAt=round(at, 3))
                        self.changed.wait(0.01 if TIMING or stream else 0.04)
                    # a stop resets Windows' position to 0, so how far it played is only known for a whole clip
                    whole = job.turn == self.turn
                    heard = output.seconds() if whole else None
            except (OSError, ValueError) as error:
                print(error, file=sys.stderr, flush=True)
                note("play_error", id=job.name, error=str(error)[:80].replace(" ", "_"))
                with self.changed:
                    if job.turn == self.turn and self.output is None and job.counted:
                        self.played += 1
            finally:
                if lips_shown:
                    lip_report(lip=None)
                timing("play_end", source=source)
                if started is not None:
                    # `heard` is how far Windows says it played: 0 with a long `seconds` means the device took no sound
                    note("played", id=job.name, seconds=round(time.monotonic() - started, 2),
                         heard=round(heard, 2) if heard is not None else None, end="whole" if whole else "stopped")
                with self.changed:
                    self.output = None
                    if output:
                        output.close()
                    if not job.nod:
                        sounding(False)
                        self.playing = False
                        self.sounding = None
                    self.tell_voicing()
                    self.maybe_end()
                    if not job.nod and not self.clips and not self.jobs and not self.rendering:
                        stage("終わり")
                    self.changed.notify_all()


    def lips_into(self, lips, job, wave, stream):
        """The mouth shapes of a clip, appended to `lips` when they are made. A Stream gets shapes from its first
        piece at once (from the sound alone), new ones whenever more of it is there (on a CPU the rest takes seconds:
        the mouth would stand still, #69), and the shapes of the whole clip when it has ended."""
        if not stream:
            lips.append(self.lip_for(job.key, wave))
            return
        shaped = 1  # pieces the last shapes cover
        try:
            lips.append(lip_sync().track(wave, "nelka" if job.key[1] == NELKA else "nemu", ""))
            while True:
                parts, closed = stream.since(0)
                if closed or job.turn != self.turn:
                    break
                if len(parts) > shaped:  # 0.01 s for each second of sound
                    shaped = len(parts)
                    lips.append(lip_sync().track(pcm_wave(b"".join(parts), stream.rate),
                                                 "nelka" if job.key[1] == NELKA else "nemu", ""))
                time.sleep(0.01)
        except Exception as error:
            print(f"lip sync error: {type(error).__name__}: {error}", file=sys.stderr, flush=True)
        while not stream.since(0)[1]:
            if job.turn != self.turn:
                return
            time.sleep(0.01)
        if stream.whole:
            lips.append(self.lip_for(job.key, stream.whole))

    def play_facts(self, wave, output):
        """What goes to Windows for a clip, and whether Windows will let it be heard (for the log)."""
        level = loudness(wave)
        volume = output.volume
        return {"length": wave_seconds(wave), "volume": round(volume, 2), "rate": output.rate,
                "peak": round(level[0] * min(volume, 1.0), 4) if level else None,
                "app": output.app_volume(), "device": device_volume()}

    @staticmethod
    def note_play(job, source, facts, stream=None):
        device = facts["device"]
        note("play", id=job.name, source=source, length=facts["length"], volume=facts["volume"], peak=facts["peak"],
             rate=facts["rate"], app=facts["app"], device=device[0] if device else None,
             muted=("yes" if device[1] else "no") if device else None,
             waited=round(time.monotonic() - job.queued, 1), stream="yes" if stream else None)
        # a Stream's facts are of its first piece (0.5 s, often a soft onset): its loudness is judged when it is whole
        if facts["peak"] is not None and facts["peak"] < SILENT_PEAK and not stream:
            note("silent", id=job.name, step="play", peak=facts["peak"], volume=facts["volume"])
        if device and (device[1] or device[0] == 0):
            note("quiet_device", id=job.name, device=device[0], muted="yes" if device[1] else "no")


class Engine:
    def __init__(self, root, reference):
        started = time.monotonic()
        timing("loading")
        sys.path.insert(0, str(root / "src"))
        import torch
        import soundfile
        from irodori_tts.inference_runtime import InferenceRuntime, RuntimeKey, SamplingRequest, download_hf_checkpoint
        self.sf, self.torch, self.request = soundfile, torch, SamplingRequest
        codec_ref = root / "hf-cache/hub/models--Aratako--Semantic-DACVAE-Japanese-32dim/refs/main"
        try:
            compatible = codec_ref.read_text(encoding="ascii").strip() == "47376ee24834d7a05a48ebabfe3cde29b3c5e214"
        except OSError:
            compatible = False
        self.reference = {"ref_latent": str(reference)} if compatible else {
            "ref_wav": str(reference.with_name("sample.wav"))
        }
        torch.set_num_threads(THREADS)
        device = os.environ.get("NEMU_VOICE_DEVICE") or ("cuda" if torch.cuda.is_available() else "cpu")
        precision = "bf16" if device.startswith("cuda") else "fp32"
        codec = "cpu" if device.startswith("cuda") and torch.cuda.get_device_properties(device).total_memory < SMALL_VRAM else device
        fast = (root / "hf-cache/hub/models--Aratako--Irodori-TTS-v5-Small-MF").is_dir()
        self.steps = STEPS["fast" if fast else "cuda" if device.startswith("cuda") else "cpu"]
        self.runtime = InferenceRuntime.from_key(RuntimeKey(
            checkpoint=download_hf_checkpoint(FAST_MODEL if fast else MODEL), model_device=device, model_precision=precision,
            codec_device=codec,
        ))
        timing("loaded", device=device, seconds=round(time.monotonic() - started, 3))

    def render(self, text, style):
        tag, caption, _ = STYLES[style]
        started = time.monotonic()
        result = self.runtime.synthesize(self.request(
            text=f"[{tag}]{text}", style_caption=caption, **self.reference,
            num_steps=self.steps, cfg_guidance_mode="alternating",
        ), log_fn=self.trace)
        wave = io.BytesIO()
        samples = result.audio.detach().to("cpu", self.torch.float32).mean(dim=0).numpy()
        self.sf.write(wave, samples, result.sample_rate, format="WAV", subtype="PCM_16")
        timing("rendered", seconds=round(time.monotonic() - started, 3), duration=len(samples) / result.sample_rate)
        return wave.getvalue()

    @staticmethod
    def trace(line):
        if match := re.search(r"\[runtime\] (prepare_reference|sample_rf|decode_latent[^:]*): ([\d.]+) ms", line):
            timing("stage", name=match[1], ms=float(match[2]))


class SynthesisProcess:
    """Initialize the native model libraries in a process without playback or pipe threads."""

    def __init__(self, root, reference):
        self.child = subprocess.Popen(
            [sys.executable, "-I", "-X", "utf8", "-B", "-u", __file__, "--synth", str(root), str(reference)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf-8",
            creationflags=subprocess.CREATE_NO_WINDOW,
        )

    def render(self, text, style):
        self.child.stdin.write(json.dumps({"text": reading.spoken(text), "style": style}, ensure_ascii=False) + "\n")
        self.child.stdin.flush()
        for line in self.child.stdout:
            response = json.loads(line)
            if "wav" in response:
                return base64.b64decode(response["wav"])
            if "error" in response:
                raise RuntimeError(response["error"])
            print(line, end="", flush=True)
        raise RuntimeError("Irodori process stopped")

    def close(self):
        self.child.stdin.close()
        self.child.stdout.close()
        try:
            self.child.wait(timeout=3)
        except subprocess.TimeoutExpired:
            self.child.kill()
            self.child.wait()


class Cancelled(Exception):
    """The line being made was stopped (a newer answer, or the app said stop). The engine stays loaded."""


class WorkerEnded(RuntimeError):
    """speech.cpp's process is gone (it crashed or was ended from outside): while `making` a line, or while it waited."""

    def __init__(self, making):
        super().__init__("speech.cpp stopped")
        self.making = making


# speech.cpp (#12, docs/architecture-v2/VOICE.md): Irodori-TTS v5 Small PDD (2 or 4 steps) in C++, kept loaded.
# The app chooses the model file (voice.rs, SPEECH_MODELS) and the device (this PC's GPU if any, else the CPU, #78).
SPEECH_MODEL = "Irodori-TTS-1.3B-PDD-4step-v5-Q8_0.gguf"
SPEECH_DECODER = "w384-48k"  # the fastest of the decoders in the PDD files
SPEECH_VOICE = "nemu"
SPEECH_READY_SECONDS = 180  # loading the model (a cold disk on a slow PC)
SPEECH_LINE_SECONDS = 60  # one line; past this the worker is taken as stuck and restarted
# On the GPU a line's first sound comes in about 0.4 s and 0.011 s a character, and the pieces after it within a
# second of each other. Ten times that with nothing heard is a stuck GPU (seen once in #78), not a slow line (#80).
SPEECH_GPU_FIRST = (5, 0.1)  # seconds, and seconds a character
SPEECH_GPU_NEXT = 5
# When other programs keep every core busy, a line on the GPU waits for the CPU too: slow, not stuck (#75). Taken as
# stuck, it would be made again from the start, and after two of them on the CPU, which is the busy part.
BUSY_CPU = 0.85  # of all cores, by everything on this PC while the line was waited for
BUSY_PATIENCE = 3
GPU_STALLS = 2  # the GPU got stuck this many times since the app started: the CPU makes the voice from then on
# It takes about 2 GB. Unloaded, the next answer waited 1 s (CPU) to 28 s (GPU) for it, so it stays while the app
# runs (#78); NEMU_SPEECH_IDLE_SECONDS lets it go after that long a quiet time.
try:
    SPEECH_IDLE_SECONDS = float(os.environ["NEMU_SPEECH_IDLE_SECONDS"]) or None
except (KeyError, ValueError):
    SPEECH_IDLE_SECONDS = None
SPEECH_PROTOCOL = 4  # docs/worker.md of speech.cpp v0.19.0


# The voice goes before a build or another program that fills every core (#75): it works for a second or two at a time
# and somebody is waiting for it. One step above normal, as Windows itself does for the window in front; never "high",
# which could make the mouse and other programs' sound stutter. NEMU_SPEECH_PRIORITY=normal turns it off.
ABOVE_NORMAL = 0x00008000


def voice_priority():
    """The creation flag (also the priority class) for the processes that make and play the voice; 0 leaves it."""
    return ABOVE_NORMAL if os.name == "nt" and os.environ.get("NEMU_SPEECH_PRIORITY") != "normal" else 0


def raise_priority():
    """This worker feeds the sound to Windows piece by piece: starved of CPU, a line that is already made breaks up."""
    if voice_priority():
        kernel = ctypes.windll.kernel32
        kernel.GetCurrentProcess.restype = ctypes.c_void_p
        kernel.SetPriorityClass.argtypes = [ctypes.c_void_p, ctypes.c_uint]
        if not kernel.SetPriorityClass(kernel.GetCurrentProcess(), voice_priority()):
            note("failed", step="priority")


def cpu_times():
    """(idle, all) time of this PC's cores since it started, or None. Two of them tell how busy it was between."""
    if os.name != "nt":
        return None
    idle, kernel, user = ctypes.c_ulonglong(), ctypes.c_ulonglong(), ctypes.c_ulonglong()
    if not ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user)):
        return None
    return idle.value, kernel.value + user.value  # the kernel's time includes the idle time


def cpu_busy(before, after):
    """How much of the cores was used between two cpu_times(), 0 to 1. 0 when it is not known."""
    if not before or not after or after[1] <= before[1]:
        return 0.0
    return 1 - (after[0] - before[0]) / (after[1] - before[1])


def log_stream():
    """Where a child process writes its log: this worker's own stderr (voice.log), when it is a real file."""
    try:
        sys.stderr.fileno()
        return sys.stderr
    except (AttributeError, OSError, ValueError):
        return subprocess.DEVNULL


SECONDS_A_CHARACTER = 0.2  # how long a line sounds, about (0.18 to 0.2 in the lines measured for #69 and #75)
START_MARGIN = 1.25  # the pieces may come this much slower than they did so far (docs/voice.md: 1.5 waited too long)
START_PIECES = 3  # fewer tell little about how fast they come


def enough_to_start(held, came, expected):
    """Whether a line can start now and not run dry (#69). `held` s of its sound are here, all of it will be about
    `expected` s long, and `came` is (when it came, seconds of sound) for every piece as the model made it. While what
    is left is made, the line plays on: it needs in hand what the playing takes more than the making brings, and one
    piece more, since the sound comes a piece at a time."""
    if len(came) < START_PIECES or came[-1][0] <= came[0][0]:
        return False
    since = came[-1][0] - came[0][0]
    # sound made in a second: as a whole, or by the last piece when that was slower (two may have come together before)
    speed = sum(sound for _, sound in came[1:]) / since
    speed = min(speed, came[-1][1] / max(came[-1][0] - came[-2][0], 0.001)) / START_MARGIN
    left = max(expected - held, held / 4)  # a line longer than expected goes on for a while yet
    spare = held - max(sound for _, sound in came)
    return spare >= 0 and (speed >= 1 or spare >= left / speed * (1 - speed))


class SpeechCppProcess:
    """`speech worker`, speech.cpp's own process: the model loads once and stays for the next lines (#12).

    JSON Lines on its stdin and stdout (speech.cpp docs/worker.md, protocol 4). The text goes in a JSON member,
    never on a command line. It is given the model's file by its path, so it never fetches anything; it never
    asks for updates either. render() runs on one thread; cancel() may come from another."""

    def __init__(self, exe, model, reference, device="cpu", threads=None, popen=subprocess.Popen,
                 ready_seconds=SPEECH_READY_SECONDS, line_seconds=SPEECH_LINE_SECONDS):
        # every voice of NEMU.'s is in the one process and the one model: a line names the voice it is said in
        voices = reference if isinstance(reference, dict) else {SPEECH_VOICE: reference}
        self.voices = set(voices)
        command = [str(exe), "worker", str(model)]
        for name, file in voices.items():
            command += ["--add-voice", f"{name}={file}"]
        command += ["--device", device, "--codec-decoder", SPEECH_DECODER, "--threads", str(threads or speech_threads())]
        # The warm-up compiles a GPU's kernels. On the CPU it only delays the start (36 s on a Core i5-1335U, against
        # 1 s without it); on that PC's Iris Xe the first line came in 0.4 s without it (#78). Left out on both.
        command.append("--no-warmup")
        environment = dict(os.environ, SPEECH_NO_UPDATE_CHECK="1")
        self.child = popen(
            command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log_stream(), encoding="utf-8",
            env=environment, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0) | voice_priority(),
        )
        self.line_seconds = line_seconds
        self.lines = deque()
        self.arrived = Condition()
        self.write_lock = Lock()
        self.current = None  # the id of the line being made
        self.count = 0
        Thread(target=self.read, daemon=True).start()
        ready = self.next_message(ready_seconds)
        if ready.get("type") != "ready":
            error = ready.get("error") or {}
            self.close()
            raise RuntimeError(f"speech.cpp did not start: {error.get('code', ready.get('type'))}")
        if ready.get("protocol") != SPEECH_PROTOCOL:
            self.close()
            raise RuntimeError(f"speech.cpp protocol {ready.get('protocol')} (expected {SPEECH_PROTOCOL})")
        self.version = ready.get("version")
        self.device = "gpu" if str((ready.get("model") or {}).get("device", "cpu")).lower() != "cpu" else "cpu"
        # On a GPU the pieces of a line come faster than they play, so a line starts at its first piece. On a CPU they
        # may come slower than they play: there it starts once the rest will arrive in time (enough_to_start, #69).
        self.streams = os.environ.get("NEMU_SPEECH_STREAM") != "0"
        timing("speech_ready", version=self.version)

    def read(self):
        for line in self.child.stdout:
            try:
                message = json.loads(line)
            except ValueError:
                # docs/worker.md: a line that is not JSON is a defect of the worker
                message = {"type": "fatal", "error": {"code": "protocol"}}
            message["at"] = time.monotonic()
            with self.arrived:
                self.lines.append(message)
                self.arrived.notify_all()
        with self.arrived:
            self.lines.append(None)  # the worker stopped
            self.arrived.notify_all()

    def patience(self, chars, sounding):
        """How long to wait for the next message of a line of `chars` characters before the worker is taken as stuck."""
        if self.device != "gpu":
            return self.line_seconds
        wait = SPEECH_GPU_NEXT if sounding else SPEECH_GPU_FIRST[0] + SPEECH_GPU_FIRST[1] * chars
        return min(self.line_seconds, wait)

    def answer(self, seconds):
        """The next message of a line. On the GPU, a PC whose cores were all busy meanwhile gets more time (#75)."""
        before = cpu_times()
        try:
            return self.next_message(seconds)
        except TimeoutError:
            busy = cpu_busy(before, cpu_times())
            longer = min(self.line_seconds, seconds * BUSY_PATIENCE) - seconds
            if self.device != "gpu" or busy < BUSY_CPU or longer <= 0:
                raise
            note("waiting", busy=round(busy, 2), seconds=round(longer, 1))
            return self.next_message(longer)

    def next_message(self, seconds):
        with self.arrived:
            if not self.arrived.wait_for(lambda: self.lines, seconds):
                raise TimeoutError("speech.cpp did not answer")
            message = self.lines.popleft()
        if message is None:
            raise WorkerEnded(making=True)
        return message

    def send(self, message):
        with self.write_lock:
            self.child.stdin.write(json.dumps(message, ensure_ascii=False) + "\n")
            self.child.stdin.flush()

    def render(self, text, style, mark="", early=None, piece_of_sentence=False):
        """The line as a WAVE file, in the voice its key names (`mark`, patterns.Pattern.key; none is the first voice).
        `early` is called at the first sound: the Stream it returns, if any, is fed every piece as it comes, and
        closed at the end (with the whole clip) or when the line stops."""
        pattern = patterns.get(mark.split(".")[0])
        if pattern.voice not in self.voices:
            raise RuntimeError(f"speech.cpp has no voice {pattern.voice}")  # never said in another voice instead
        tag, caption, length = pattern.styles[style]
        text = reading.spoken(text)
        self.count += 1
        request = str(self.count)
        stream = None
        self.current = request
        started = time.monotonic()
        try:
            self.send({
                "type": "synthesize", "id": request, "text": f"[{tag}]{text}", "voice": pattern.voice,
                **({"instructions": caption} if caption else {}),
                "language": "ja", "duration_scale": round(length * delivery.LENGTH, 3),
            })
        except OSError as error:  # it ended while it waited for this line: nobody reads the pipe any more
            self.current = None
            raise WorkerEnded(making=False) from error
        tail = delivery.Tail(48000, "piece" if piece_of_sentence else "sentence")
        pcm = []
        first = None
        held = 0.0  # seconds of sound that came before the line may start
        came = []  # (when, seconds of sound) of each piece, before Tail holds its silence back
        expected = len(text) * SECONDS_A_CHARACTER * length * delivery.LENGTH
        try:
            while True:
                message = self.answer(self.patience(len(text), first is not None))
                if message.get("id") != request:
                    continue  # an answer to a line cancelled before
                kind = message.get("type")
                if kind == "chunk":
                    sound = base64.b64decode(message["pcm"])
                    came.append((message["at"], len(sound) / 2 / 48000))
                    piece = tail.feed(sound)
                    if first is None and piece:
                        first = time.monotonic() - started
                    pcm.append(piece)
                    if stream and piece:
                        stream.feed(piece)
                    elif early and piece:
                        held += len(piece) / 2 / 48000
                        if self.device == "gpu" or enough_to_start(held, came, expected):
                            stream, early = early(), None  # asked once: None means that nobody wants it any more
                            if stream:
                                stream.feed(b"".join(pcm))
                elif kind == "end":
                    piece = tail.finish()
                    pcm.append(piece)
                    if stream:
                        stream.feed(piece)
                    break
                elif kind == "cancelled":
                    raise Cancelled()
                elif kind == "error":
                    raise RuntimeError(f"speech.cpp {message.get('error', {}).get('code')}")
        except BaseException:
            if stream:
                stream.close()  # what already sounds plays to its end; nothing more comes
            raise
        finally:
            self.current = None
        data = b"".join(pcm)
        rate = 48000
        wave = pcm_wave(data, rate)
        if stream:
            stream.close(wave)
        seconds = time.monotonic() - started
        duration = len(data) / 2 / rate
        timing("rendered", source="speechcpp", seconds=round(seconds, 3), first=round(first or 0, 3),
               duration=round(duration, 3), rtf=round(seconds / duration, 3) if duration else None)
        if tail.cut:
            note("cut_end", style=style, chars=len(text))  # the model gave the line too little room (#82)
        return wave

    def gone(self):
        """Whether the process has ended by itself or from outside."""
        return self.child.poll() is not None

    def cancel(self):
        """Stop the line being made (it ends with "cancelled" at the next sampler step)."""
        request = self.current
        if request is not None:
            try:
                self.send({"type": "cancel", "id": request})
            except (OSError, ValueError):
                pass

    def close(self):
        """Stop it now: a line it is making is not waited for, and no process is left behind."""
        try:
            self.child.kill()
        except OSError:
            pass
        for stream in (self.child.stdin, self.child.stdout):
            try:
                stream.close()
            except (OSError, ValueError):
                pass
        try:
            self.child.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass


def speech_engine(exe, model, reference, device, start=None):
    """speech.cpp on `device`. "auto" takes this PC's own GPU (Vulkan, such as an Intel Iris Xe) when it has one:
    on a Core i5-1335U a line is made 3 times as fast as on its CPU (#78). When the GPU cannot start, the CPU does
    the work instead: the voice never needs a GPU, and nothing leaves this PC either way."""
    start = start or SpeechCppProcess
    try:
        engine = start(exe, model, reference, device=device)
    except Exception as error:
        if device == "cpu":
            raise
        note("failed", step="gpu", error=type(error).__name__)
        engine = start(exe, model, reference, device="cpu")
    note("engine", state="device", device=getattr(engine, "device", device))
    return engine


def speech_threads(cores=None):
    """CPU threads for speech.cpp. Its own default is the performance cores alone (2 of the 12 on a Core i5-1335U,
    3.4 s for a short line); two thirds of the cores were the fastest there (2.6 s), and all of them much slower."""
    try:
        return max(1, int(os.environ["NEMU_SPEECH_THREADS"]))
    except (KeyError, ValueError):
        cores = cores or os.cpu_count() or 4
        return max(2, min(8, cores * 2 // 3))


def speech_voice_path(model, reference, cache, name=None):
    """Where a voice's file is kept: its name tells the recording and the model it was made from, so a new
    recording or another model never finds the old file."""
    import hashlib
    mark = hashlib.sha256(Path(reference).read_bytes() + Path(model).name.encode()).hexdigest()[:16]
    return Path(cache) / "speech-voice" / f"{name or SPEECH_VOICE}-{mark}.voice.gguf"


def speech_voice_file(exe, model, reference, cache, run=subprocess.run, name=None):
    """NEMU.'s voice as a speech.cpp voice file, made once from the reference recording and kept in `cache`.

    The worker loads a voice file in under a second; given the recording itself it encodes it at every start,
    which took 45 to 75 s on a Core i5-1335U. Returns the recording when the file cannot be made."""
    if not cache:
        return reference
    try:
        found = speech_voice_path(model, reference, cache, name)
        folder = found.parent
        if found.is_file() and found.stat().st_size:
            return found
        folder.mkdir(parents=True, exist_ok=True)
        started = time.monotonic()
        making = folder / f"{found.name}.{os.getpid()}.part"
        note("voice_file", state="making")
        stage("声の準備中（はじめの 1 回だけ）")
        run(
            [str(exe), "voice", str(model), str(reference), str(making)], check=True, timeout=SPEECH_READY_SECONDS,
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=log_stream(),
            env=dict(os.environ, SPEECH_NO_UPDATE_CHECK="1"), creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        os.replace(making, found)
        timing("speech_voice_made", seconds=round(time.monotonic() - started, 3))
        note("voice_file", state="made", seconds=round(time.monotonic() - started, 1))
        return found
    except (OSError, subprocess.SubprocessError) as error:
        print(f"speech.cpp voice file error: {type(error).__name__}", file=sys.stderr, flush=True)
        note("failed", step="voice_file", error=type(error).__name__)
        return reference


def speech_settings():
    """speech.cpp's program and model when the app chose it (NEMU_VOICE_ENGINE=speechcpp), else None."""
    if os.environ.get("NEMU_VOICE_ENGINE") != "speechcpp":
        return None
    exe, model = os.environ.get("NEMU_SPEECH_EXE"), os.environ.get("NEMU_SPEECH_MODEL")
    if not exe or not model:
        return None
    return {"exe": exe, "model": model, "device": os.environ.get("NEMU_SPEECH_DEVICE") or "auto",
            "cache": os.environ.get("NEMU_SPEECH_CACHE") or ""}


def synth_main():
    # Use stdout only for the protocol. Model dependencies also write diagnostics.
    protocol = sys.stdout
    with redirect_stdout(sys.stderr):
        root, reference = map(Path, sys.argv[2:4])
        # Load before handling requests, to overlap with the AI preparing its answer.
        engine = Engine(root, reference)
        for line in sys.stdin:
            request = json.loads(line)
            try:
                wave = engine.render(request["text"], request["style"])
                response = {"wav": base64.b64encode(wave).decode("ascii")}
            except Exception as error:
                response = {"error": type(error).__name__}
            print(json.dumps(response), file=protocol, flush=True)


def main():
    global GPU, IDLE_SECONDS
    GPU = roomy_gpu()
    if GPU:
        IDLE_SECONDS = 900
    root, assets = map(Path, sys.argv[1:3])
    reader = Reader(assets, assets / "reference.pt", speech_settings())

    def listen():
        try:
            for line in sys.stdin:
                reader.handle(json.loads(line))
        finally:
            reader.handle({"type": "forget"})
            reader.close_engine()
            # App exit must also stop inference that is already inside PyTorch.
            os._exit(0)

    # numpy (for the mouth shapes and the faster voice) is loaded here, before any thread waits on stdin.
    # On Windows, loading its DLLs later from another thread never returned while the listener was blocked
    # reading the stdin pipe (seen with the Irodori environment's Python 3.12: the voice stopped before the
    # first clip played). Without numpy the mouth only follows the loudness.
    try:
        import numpy  # noqa: F401
        mouth = "numpy"
    except ImportError:
        mouth = "loudness"
    if reader.speech:
        raise_priority()
    Thread(target=reader.play_loop, daemon=True).start()
    timing("ready")
    note("worker", state="ready", engine="speech.cpp" if reader.speech else "Irodori",
         python=f"{sys.version_info.major}.{sys.version_info.minor}", mouth=mouth, recorded=len(reader.presets),
         patterns=len(patterns.PATTERNS))
    Thread(target=listen, daemon=True).start()
    reader.render_loop(root)


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--synth":
        synth_main()
    else:
        main()
