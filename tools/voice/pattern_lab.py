"""Try voices and ways of speaking for NEMU.'s voice patterns, and measure what was made.

    python tools/voice/pattern_lab.py voices <speech home> <material folder> <lab folder>
    python tools/voice/pattern_lab.py run <speech home> <lab folder> <plan.json> [--label NAME]

`voices` makes speech.cpp voice files from the local recordings (never from anything a service outside this PC
made). `run` starts ONE worker with every voice file added (`--add-voice`, as the app does) and makes each line of
the plan with the voice, the tags, the way of speaking and the length it names; it writes the WAVE files and
result-<label>.json with the times and the measurements. Nothing is played and nothing leaves this PC. Keep the lab
folder outside the repository. numpy is needed.

What is measured of a line (none of it decides whether a voice is good: that is for a listener):
- first / whole: seconds until the first sound could play, and until the line was whole
- pitch, moves: the median pitch (Hz) and how far it moves (semitones, 10th to 90th percentile)
- cpp, hnr: cepstral peak prominence and harmonics against noise (dB) over voiced frames. Lower is breathier.
- heard (with --hear): what this PC's own speech recognition (the app's ReazonSpeech model) makes of the line
- tilt: the level above 2 kHz against the level below it (dB) over voiced frames. Higher is airier or sharper.
- rate: characters a second while speaking; pause: the longest quiet stretch inside the line (s)
- rise: how much louder the loudest fifth of the line is than its median (dB): a moment that stands out
- colour: how far the long-term spectrum is from the same line in the base condition (dB)"""
import argparse
import base64
import io
import json
import os
from pathlib import Path
import queue
import subprocess
import sys
from threading import Thread
import time
import wave as wav

import numpy as np

RATE = 48000
MODEL = "Irodori-TTS-1.3B-PDD-2step-v5-Q8_0.gguf"
GAP = 0.15  # seconds of silence between recordings joined into one file

# name -> (how the recordings are given, the recordings). "joined": one WAVE file made of them; "each": every
# recording given to `speech voice` on its own (it encodes each and joins the latents).
VOICES = {
    "c3cat": ("joined", ["N14-12", "N14-16", "N14-11"]),
    "c3each": ("each", ["N14-12", "N14-16", "N14-11"]),
    "calm8": ("each", ["N14-23", "N14-27", "N14-07", "N14-18", "N14-29", "N14-22", "N14-33", "N14-10"]),
    "soft6": ("each", ["N14-12", "N14-16", "N14-11", "N14-22", "N14-33", "N14-24"]),
    "drift5": ("each", ["N14-23", "N14-27", "N14-04", "N14-08", "N14-13"]),
    "all26": ("each", None),
    # by feeling: the recordings whose own delivery is near the feeling (a reference's delivery carries over)
    "bright4": ("each", ["N14-06", "N14-17", "N14-28", "N14-30"]),
    "laugh2": ("each", ["N14-13", "N14-02"]),
    "sleep4": ("each", ["N14-23", "N14-27", "N14-08", "N14-07"]),
    # the app's own recorded lines (made from voice 14 with the full model, in a stronger feeling)
    "burstrec": ("each", ["app:happy-2", "app:happy-3", "app:head-bump"]),
    "ticklerec": ("each", ["app:happy-5", "app:happy-6", "app:happy-7", "app:awkward-4"]),
    "sleeprec": ("each", ["app:sleepy-1", "app:sleepy-2", "app:sleepy-4", "app:wake"]),
    "shyrec": ("each", ["app:awkward-1", "app:awkward-2", "app:awkward-5", "app:awkward-6"]),
}
APP_VOICE = Path(__file__).resolve().parents[2] / "app/src-tauri/voice"


def read_wave(path):
    with wav.open(str(path), "rb") as clip:
        assert clip.getnchannels() == 1 and clip.getsampwidth() == 2, path
        return clip.getframerate(), clip.readframes(clip.getnframes())


def wave_bytes(data, rate=RATE):
    out = io.BytesIO()
    with wav.open(out, "wb") as clip:
        clip.setnchannels(1)
        clip.setsampwidth(2)
        clip.setframerate(rate)
        clip.writeframes(data)
    return out.getvalue()


def make_voices(home, material, lab, only=None):
    """Voice files for VOICES in <lab>/voices. A file that is there is kept."""
    folder = lab / "voices"
    folder.mkdir(parents=True, exist_ok=True)
    model = home / "models" / MODEL
    made = {}
    for name, (how, clips) in VOICES.items():
        if only and name not in only:
            continue
        out = folder / f"{name}.voice.gguf"
        files = sorted(material.glob("N14-*.wav")) if clips is None else [
            APP_VOICE / f"{clip[4:]}.wav" if clip.startswith("app:") else material / f"{clip}.wav" for clip in clips]
        if how == "joined":
            rate, parts = None, []
            for file in files:
                rate, data = read_wave(file)
                parts += [data, b"\0\0" * int(GAP * rate)]
            joined = folder / f"{name}.wav"
            joined.write_bytes(wave_bytes(b"".join(parts[:-1]), rate))
            files = [joined]
        if not out.is_file():
            began = time.monotonic()
            subprocess.run([str(home / "bin/speech.exe"), "voice", str(model), *map(str, files), str(out), "--threads", "8"],
                           check=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           env=dict(os.environ, SPEECH_NO_UPDATE_CHECK="1"))
            print(name, "made in", round(time.monotonic() - began, 1), "s", out.stat().st_size, "bytes", flush=True)
        made[name] = out
    return made


class Worker:
    """`speech worker` with several voices, as the app starts it."""

    def __init__(self, home, voices, device="auto", model=MODEL, decoder="w384-48k", threads=8, log=None):
        command = [str(home / "bin/speech.exe"), "worker", str(home / "models" / model), "--device", device,
                   "--codec-decoder", decoder, "--threads", str(threads), "--no-warmup"]
        for name, file in voices.items():
            command += ["--add-voice", f"{name}={file}"]
        self.started = time.monotonic()
        self.child = subprocess.Popen(
            command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log or subprocess.DEVNULL, encoding="utf-8",
            env=dict(os.environ, SPEECH_NO_UPDATE_CHECK="1"), creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        self.lines = queue.Queue()
        Thread(target=self.read, daemon=True).start()
        ready = self.lines.get(timeout=300)
        if not ready or ready.get("type") != "ready":
            raise RuntimeError(f"speech.cpp did not start: {ready}")
        self.ready = ready
        self.ready_seconds = time.monotonic() - self.started
        self.count = 0

    def read(self):
        for line in self.child.stdout:
            self.lines.put(json.loads(line))
        self.lines.put(None)

    def say(self, text, voice, **options):
        self.count += 1
        request = str(self.count)
        sent = time.monotonic()
        self.child.stdin.write(json.dumps(dict(type="synthesize", id=request, text=text, voice=voice, language="ja",
                                               **options), ensure_ascii=False) + "\n")
        self.child.stdin.flush()
        first, pcm = None, []
        while True:
            message = self.lines.get(timeout=60)
            if message is None:
                raise RuntimeError("speech.cpp stopped")
            if message.get("id") != request:
                continue
            if message["type"] == "chunk":
                first = first or time.monotonic() - sent
                pcm.append(base64.b64decode(message["pcm"]))
            elif message["type"] == "end":
                break
            elif message["type"] != "progress":
                raise RuntimeError(f"speech.cpp: {message}")
        return {"first": round(first, 3), "whole": round(time.monotonic() - sent, 3)}, b"".join(pcm)

    def close(self):
        try:
            self.child.stdin.close()
            self.child.wait(timeout=30)
        except (OSError, subprocess.TimeoutExpired):
            self.child.kill()


# --- measurements ----------------------------------------------------------------------------------------------------

def frames_of(wave, size, hop):
    count = max(0, (len(wave) - size) // hop + 1)
    if not count:
        return np.zeros((0, size), dtype=np.float32)
    return np.lib.stride_tricks.sliding_window_view(wave, size)[::hop][:count]


def voiced(wave, size=2048, hop=480):
    """(pitch in Hz, frame index) of the frames that are clearly voiced."""
    frames = frames_of(wave, size, hop)
    if not len(frames):
        return np.zeros(0), np.zeros(0, dtype=int), frames, np.zeros(0)
    level = np.sqrt((frames ** 2).mean(axis=1))
    window = np.hanning(size)
    spectrum = np.fft.rfft((frames - frames.mean(axis=1, keepdims=True)) * window, 4096, axis=1)
    corr = np.fft.irfft(np.abs(spectrum) ** 2, axis=1)
    low, high = RATE // 520, RATE // 120
    lag = low + np.argmax(corr[:, low:high], axis=1)
    strength = corr[np.arange(len(frames)), lag] / np.maximum(corr[:, 0], 1e-9)
    keep = (level >= 0.02) & (strength > 0.45)
    return RATE / lag[keep], np.flatnonzero(keep), frames, strength[keep]


def cpp(frames):
    """Cepstral peak prominence (dB), the mean over the frames: the lower, the breathier the voice."""
    if not len(frames):
        return 0.0
    size = frames.shape[1]
    spectrum = np.abs(np.fft.rfft(frames * np.hanning(size), 4096, axis=1)) + 1e-9
    cepstrum = np.fft.irfft(20 * np.log10(spectrum), axis=1)[:, :2048]
    quefrency = np.arange(2048) / RATE
    low, high = int(RATE / 520), int(RATE / 120)
    found = []
    for row in cepstrum:
        peak = low + int(np.argmax(row[low:high]))
        slope, offset = np.polyfit(quefrency[low // 2:high * 2], row[low // 2:high * 2], 1)
        found.append(row[peak] - (slope * quefrency[peak] + offset))
    return float(np.mean(found))


def tilt(frames):
    """The level above 2 kHz against the level below it (dB), over the frames."""
    if not len(frames):
        return 0.0
    power = (np.abs(np.fft.rfft(frames * np.hanning(frames.shape[1]), axis=1)) ** 2).mean(axis=0)
    edge = int(2000 * frames.shape[1] / RATE)
    top = int(8000 * frames.shape[1] / RATE)
    return float(10 * np.log10(power[edge:top].sum() / max(power[2:edge].sum(), 1e-12)))


def colour(wave):
    frames = frames_of(wave, 2048, 512)
    frames = frames[np.sqrt((frames ** 2).mean(axis=1)) >= 0.02] if len(frames) else frames
    if not len(frames):
        return np.zeros(40)
    power = (np.abs(np.fft.rfft(frames * np.hanning(2048), axis=1)) ** 2).mean(axis=0)
    edges = np.geomspace(100, 12000, 41) * 2048 / RATE
    bands = np.array([power[int(a):max(int(b), int(a) + 1)].mean() for a, b in zip(edges, edges[1:])])
    level = 10 * np.log10(bands + 1e-12)
    return level - level.mean()


def measure(data, text):
    wave = np.frombuffer(data, dtype="<i2").astype(np.float32) / 32768
    if not len(wave):
        return {}, np.zeros(40)
    pitches, where, frames, strength = voiced(wave)
    step = 480
    level = np.sqrt((frames_of(wave, 960, step) ** 2).mean(axis=1)) if len(wave) >= 960 else np.zeros(1)
    loud = level >= 0.02
    spoken = np.flatnonzero(loud)
    start, end = (spoken[0], spoken[-1]) if len(spoken) else (0, 0)
    quiet, longest = 0, 0
    for on in loud[start:end + 1]:
        quiet = 0 if on else quiet + 1
        longest = max(longest, quiet)
    letters = sum(1 for char in text if char.isalnum())
    speaking = (end - start + 1) * step / RATE
    inside = level[start:end + 1][loud[start:end + 1]]
    decibel = 20 * np.log10(np.maximum(inside, 1e-5)) if len(inside) else np.zeros(1)
    third = max(1, len(pitches) // 3)
    found = {
        "seconds": round(len(wave) / RATE, 2), "pitch": round(float(np.median(pitches))) if len(pitches) >= 5 else 0,
        "moves": round(float(12 * np.log2(np.percentile(pitches, 90) / np.percentile(pitches, 10))), 1) if len(pitches) >= 5 else 0.0,
        "cpp": round(cpp(frames[where]), 2),
        # how much of the voiced sound is periodic (dB): the lower, the more breath or noise is in the voice
        "hnr": round(float(np.mean(10 * np.log10(strength / np.maximum(1 - strength, 1e-3)))), 1) if len(strength) else 0.0,
        "tilt": round(tilt(frames[where]), 1),
        "rate": round(letters / speaking, 1) if speaking else 0.0, "pause": round(longest * step / RATE, 2),
        "rise": round(float(np.percentile(decibel, 90) - np.median(decibel)), 1),
        "level": round(float(20 * np.log10(np.sqrt((wave ** 2).mean()) + 1e-9)), 1), "peak": round(float(np.abs(wave).max()), 2),
        # the pitch of the first, middle and last third of the voiced frames: where in the line the voice lifts
        "thirds": [round(float(np.median(pitches[i * third:(i + 1) * third]))) for i in range(3)] if len(pitches) >= 9 else [],
        "end_silence": round((len(level) - 1 - end) * step / RATE, 2),
    }
    return found, colour(wave)


def hear(tool, model, files):
    """{file name: what the app's own speech recognition hears in it}. `tool` is a small program that reads paths
    on stdin and prints path, a tab and the text (built outside the repository from the app's sherpa-onnx)."""
    # the recognizer loses a word that starts at the very first sample: each file gets a moment of quiet in front
    folder = Path(files[0]).parent / "heard"
    folder.mkdir(exist_ok=True)
    padded = []
    for file in files:
        rate, data = read_wave(file)
        padded.append(folder / Path(file).name)
        padded[-1].write_bytes(wave_bytes(b"\0\0" * int(0.4 * rate) + data + b"\0\0" * int(0.3 * rate), rate))
    answer = subprocess.run([str(Path(tool).resolve()), str(model)], input="\n".join(str(file.resolve()) for file in padded), capture_output=True,
                            encoding="utf-8", timeout=600)
    for file in padded:
        file.unlink()
    folder.rmdir()
    return {Path(path).name: text for path, _, text in (line.partition("\t") for line in answer.stdout.splitlines())}


def run(home, lab, plan, label, listener=None):
    """plan: {"voices": {name: file or name of VOICES}, "base": condition key, "conditions": {key: {...}},
    "lines": [{"id": .., "text": .., and per condition overrides under the condition's key}], "seeds": [..]}.
    A condition: {"voice": name, "tag": "[..]", "how": "..", "scale": 1.05, "wrap": "<soft>{}</soft>"}. A line may give
    {"say": {condition key or "*": the text with its own tags}} to replace tag + text for that condition."""
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "app/src-tauri/voice"))
    import delivery
    voices = {name: Path(file) if Path(file).is_file() else lab / "voices" / f"{file}.voice.gguf"
              for name, file in plan["voices"].items()}
    out = lab / label
    out.mkdir(parents=True, exist_ok=True)
    log = open(out / "worker.log", "w", encoding="utf-8")
    worker = Worker(home, voices, plan.get("device", "auto"), plan.get("model", MODEL), log=log)
    rows = []
    print("ready in", round(worker.ready_seconds, 2), "s", flush=True)
    worker.say("[gentle]あ。", next(iter(voices)), seed=1)  # the first line after a start is slow: not measured
    order = list(plan["conditions"].items())
    for seed in plan.get("seeds", [7]):
        for number, line in enumerate(plan["lines"]):
            colours = {}
            # the order turns with every line, so that no condition is always first
            turned = order[number % len(order):] + order[:number % len(order)]
            for key, way in turned:
                say = (line.get("say") or {}).get(key) or (line.get("say") or {}).get("*")
                text = say or way.get("tag", "") + way.get("wrap", "{}").format(line["text"])
                options = {"seed": seed + number, "duration_scale": way.get("scale", 1.05)}
                if way.get("how") or line.get("how", {}).get(key):
                    options["instructions"] = line.get("how", {}).get(key) or way["how"]
                options.update(way.get("options", {}))
                times, data = worker.say(text, way["voice"], **options)
                tail = delivery.Tail(RATE)
                data = tail.feed(data) + tail.finish()
                name = f"{line['id']}-{key}-s{seed}.wav"
                (out / name).write_bytes(wave_bytes(data))
                found, shade = measure(data, line["text"])
                colours[key] = shade
                rows.append(dict(found, **times, file=name, line=line["id"], text=line["text"], sent=text, condition=key,
                                 voice=way["voice"], how=options.get("instructions", ""), scale=options["duration_scale"],
                                 seed=seed + number, cut=tail.cut, chars=len(line["text"])))
            base = colours.get(plan.get("base"))
            for row in rows[-len(order):]:
                if base is not None:
                    row["colour"] = round(float(np.sqrt(np.mean((colours[row["condition"]] - base) ** 2))), 1)
            print(line["id"], seed, " ".join(f"{r['condition']}:{r['whole']}" for r in rows[-len(order):]), flush=True)
    worker.close()
    if listener:
        heard = hear(*listener, [out / row["file"] for row in rows])
        for row in rows:
            row["heard"] = heard.get(row["file"], "")
    (out / "result.json").write_text(json.dumps({"plan": plan, "ready": worker.ready, "ready_seconds": round(worker.ready_seconds, 2),
                                                 "rows": rows}, ensure_ascii=False, indent=1), encoding="utf-8")
    summary(rows)
    return rows


def summary(rows):
    keys = ["first", "whole", "seconds", "pitch", "moves", "cpp", "hnr", "tilt", "rate", "pause", "rise", "colour"]
    print("condition".ljust(14), " ".join(key.rjust(7) for key in keys), "  cut")
    for condition in dict.fromkeys(row["condition"] for row in rows):
        mine = [row for row in rows if row["condition"] == condition]
        cells = [f"{np.median([row.get(key, 0) for row in mine]):7.2f}" for key in keys]
        print(condition.ljust(14), " ".join(cells), f"  {sum(row['cut'] for row in mine)}/{len(mine)}")


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    make = sub.add_parser("voices")
    make.add_argument("home", type=Path)
    make.add_argument("material", type=Path)
    make.add_argument("lab", type=Path)
    make.add_argument("--only", nargs="*")
    go = sub.add_parser("run")
    go.add_argument("home", type=Path)
    go.add_argument("lab", type=Path)
    go.add_argument("plan", type=Path)
    go.add_argument("--label", default="run")
    go.add_argument("--hear", nargs=2, type=Path, metavar=("TOOL", "MODEL"))
    args = parser.parse_args()
    if args.command == "voices":
        make_voices(args.home, args.material, args.lab, args.only)
    else:
        run(args.home, args.lab, json.loads(args.plan.read_text(encoding="utf-8")), args.label, args.hear)


if __name__ == "__main__":
    main()
