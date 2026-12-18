"""Measure the local voice (speech.cpp) for NEMU-Lab #78: how soon the first sound is ready and how soon a line is
whole, many times each, with the median, the p95 and the maximum.

    python tools/voice/bench_p0.py <speech home> <result folder> [--model FILE] [--threads 8] [--decoder w384-48k]
                                   [--runs 30] [--sets short,normal] [--option name=value ...] [--label name]
                                   [--voice FILE] [--save 3]

It talks to `speech worker` directly, as the app's SpeechCppProcess does (JSON Lines; nothing on a command line but the
paths). Every line is made up here; nothing is played and nothing leaves this PC. The result folder (keep it outside
the repository) gets result-<label>.json and, with --save, the first WAVE files of each set to listen to.

What is measured, per line (seconds from sending the line):
- first: the first audio the worker passes (playback could start here)
- whole: the line's audio is complete
- audio: the length of the audio; rtf = whole / audio
Also: the worker's start (ready), the first line after the start (cold), CPU and memory."""
import argparse
import base64
import ctypes
from ctypes import wintypes
import io
import json
import os
from pathlib import Path
import queue
import random
import statistics
import subprocess
import sys
from threading import Thread
import time
import wave as wav

REPO = Path(__file__).resolve().parents[2]

# The lines of the request (NEMU-Lab #78), and more of each kind.
SETS = {
    "short": ["おかえり。", "うん！", "ありがと〜！", "どうしたの？", "おやすみ。"],
    "normal": [
        "おかえり。今日は何をしてたの？",
        "ちょっと疲れてる？少し休憩しよっか。",
        "それ、私も一緒に考えてみたいな。",
        "やったね！すごいじゃん！",
    ],
    "long50": ["今日はね、朝からずっとひなたにいて、雲が流れていくのを見ていたら、いつのまにか眠っちゃってたんだ。"],
    "long100": [
        "さっきまで机の上でうとうとしてたんだけど、窓の外で鳥が鳴いてて目が覚めちゃった。"
        "ねえ、今日のお昼は何を食べたの？私はね、あったかいスープがいいなって、ずっと考えてたんだ。"
    ],
    "long200": [
        "今日はね、朝からずっと箱庭のお手入れをしてたんだ。小さな木に水をあげて、落ち葉をひとつずつ拾って、"
        "それから石の並びを少しだけ変えてみたの。そしたら、なんだか景色がやわらかくなった気がして、うれしくなっちゃった。"
        "お昼すぎには眠くなって、ひなたでお昼寝もしたよ。起きたら夕方で、空がオレンジ色になってて、すごくきれいだった。"
        "ねえ、あとで一緒に見に行こうよ。"
    ],
    "emotion": [
        "わあ、ほんとに？うれしい！",
        "えっ、それはちょっと悲しいな……。",
        "もう！びっくりしたじゃん！",
        "ふわぁ……なんだか眠くなってきちゃった。",
        "えへへ、ほめられると照れちゃうな。",
    ],
    "numbers": [
        "今日は12月18日で、気温は8度だって。",
        "あと3分で、15時30分になるよ。",
        "全部で2400円だったよ。",
        "締め切りまで、あと7日しかないね。",
        "1時間に60回くらい、まばたきしてるんだって。",
    ],
    "english": [
        "今日のミーティングはZoomでやるんだって。",
        "そのファイル、Google Driveに置いておいたよ。",
        "ちょっとだけYouTubeを見てもいい？",
        "新しいiPhoneのカメラ、すごくきれいだね。",
        "Thank you！助かったよ。",
    ],
    "programming": [
        "そのエラー、たぶんnullを読んでるんじゃないかな。",
        "Gitでコミットしてから、プッシュしてね。",
        "TypeScriptの型が合ってないみたいだよ。",
        "Rustのビルドが終わるまで、ちょっと待っててね。",
        "APIのレスポンスがJSONで返ってくるよ。",
    ],
    "conversation": [
        "ねえねえ、聞いて。",
        "さっき窓の外を見てたらね、",
        "猫がひなたぼっこしてたんだ。",
        "すごく気持ちよさそうだった。",
        "私も一緒に寝ちゃいたいな。",
    ],
}

# Unknown lines: made up from parts, so that almost every one is new.
OPENERS = ["ねえ、", "あのね、", "そういえば、", "うーん、", "えっとね、", "ふふ、", "ほら、", ""]
SUBJECTS = ["さっきの話", "明日の天気", "あのお店のケーキ", "新しい本", "週末の予定", "窓の外の雲", "夜ごはん", "昨日の夢", "駅前の公園", "冬の空"]
PREDICATES = ["、すごく気になるな。", "、もう少し聞かせて？", "って、どうなったの？", "、一緒に考えようよ。", "、楽しみだね。",
              "、ちょっと不思議だよね。", "なら、私も知ってるよ。", "、あとで見に行こう？", "って、なんだかいいね。", "、忘れないでね。"]


def unknown_lines(count, seed=78):
    pick = random.Random(seed)
    lines, seen = [], set()
    while len(lines) < count:
        line = pick.choice(OPENERS) + pick.choice(SUBJECTS) + pick.choice(PREDICATES)
        if line not in seen:
            seen.add(line)
            lines.append(line)
    return lines


class Counters(ctypes.Structure):
    _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t)]


class Usage:
    """Memory and CPU time of the worker (Windows)."""

    def __init__(self, child):
        self.handle = wintypes.HANDLE(int(child._handle))
        self.cores = os.cpu_count() or 1

    def memory_mb(self):
        counters = Counters(cb=ctypes.sizeof(Counters))
        ctypes.windll.psapi.GetProcessMemoryInfo(self.handle, ctypes.byref(counters), counters.cb)
        return {"working_set": round(counters.WorkingSetSize / 2**20), "peak": round(counters.PeakWorkingSetSize / 2**20)}

    def cpu_seconds(self):
        times = [wintypes.FILETIME() for _ in range(4)]
        ctypes.windll.kernel32.GetProcessTimes(self.handle, *(ctypes.byref(t) for t in times))
        return sum(((t.dwHighDateTime << 32) | t.dwLowDateTime) / 1e7 for t in times[2:])


def machine_load():
    """The whole PC's CPU use just now (percent), to tell a busy PC from a slow voice."""
    idle, kernel, user = wintypes.FILETIME(), wintypes.FILETIME(), wintypes.FILETIME()

    def read():
        ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user))
        return [((t.dwHighDateTime << 32) | t.dwLowDateTime) for t in (idle, kernel, user)]

    a = read()
    time.sleep(0.5)
    b = read()
    total = (b[1] - a[1]) + (b[2] - a[2])
    return round(100 * (1 - (b[0] - a[0]) / total), 1) if total else None


LINE_SECONDS = 20  # a line with no answer for this long counts as a hang: the worker is restarted


class Hang(Exception):
    pass


class Worker:
    def __init__(self, exe, model, voice, threads, decoder, device="cpu", options=(), log=None):
        command = [str(exe), "worker", str(model), "--add-voice", f"nemu={voice}", "--device", device,
                   "--threads", str(threads)]
        if decoder:
            command += ["--codec-decoder", decoder]
        if device == "cpu":
            command.append("--no-warmup")
        for option in options:
            name, _, value = option.partition("=")
            command += [f"--{name.replace('_', '-')}", value]
        self.started = time.monotonic()
        self.child = subprocess.Popen(
            command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log or subprocess.DEVNULL, encoding="utf-8",
            env=dict(os.environ, SPEECH_NO_UPDATE_CHECK="1"), creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        self.lines = queue.Queue()
        Thread(target=self.read, daemon=True).start()
        ready = self.next(300)
        if ready.get("type") != "ready":
            raise RuntimeError(f"speech.cpp did not start: {ready}")
        self.ready_seconds = time.monotonic() - self.started
        self.count = 0

    def read(self):
        for line in self.child.stdout:
            self.lines.put(json.loads(line))
        self.lines.put(None)

    def next(self, seconds):
        try:
            message = self.lines.get(timeout=seconds)
        except queue.Empty:
            raise Hang() from None
        if message is None:
            raise Hang()
        return message

    def say(self, text, **options):
        self.count += 1
        request = str(self.count)
        sent = time.monotonic()
        self.child.stdin.write(json.dumps(dict(type="synthesize", id=request, text=text, voice="nemu", language="ja",
                                               **options), ensure_ascii=False) + "\n")
        self.child.stdin.flush()
        first, pcm = None, []
        while True:
            message = self.next(LINE_SECONDS)
            if message.get("id") != request:
                continue
            if message["type"] == "chunk":
                if first is None:
                    first = time.monotonic() - sent
                pcm.append(base64.b64decode(message["pcm"]))
            elif message["type"] == "end":
                break
            elif message["type"] == "progress":
                continue
            else:
                raise RuntimeError(f"speech.cpp: {message}")
        whole = time.monotonic() - sent
        data = b"".join(pcm)
        audio = len(data) / 2 / 48000
        return {"first": round(first, 3), "whole": round(whole, 3), "audio": round(audio, 3),
                "rtf": round(whole / audio, 3) if audio else None}, data

    def close(self):
        try:
            self.child.stdin.close()
            self.child.wait(timeout=30)
        except (OSError, subprocess.TimeoutExpired):
            self.child.kill()


def stats(values):
    values = sorted(values)
    if not values:
        return None
    p95 = values[min(len(values) - 1, max(0, round(0.95 * len(values) + 0.5) - 1))]
    return {"n": len(values), "median": round(statistics.median(values), 3), "p95": round(p95, 3),
            "max": round(values[-1], 3), "min": round(values[0], 3), "mean": round(statistics.mean(values), 3)}


def wave_bytes(data):
    out = io.BytesIO()
    with wav.open(out, "wb") as clip:
        clip.setnchannels(1)
        clip.setsampwidth(2)
        clip.setframerate(48000)
        clip.writeframes(data)
    return out.getvalue()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("home", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--model", type=Path)
    parser.add_argument("--voice", type=Path, help="voice file (default: the first in <home>/cache/speech-voice)")
    parser.add_argument("--threads", type=int, default=8)
    parser.add_argument("--decoder", default="w384-48k")
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--runs", type=int, default=30)
    parser.add_argument("--sets", default="short,normal")
    parser.add_argument("--option", action="append", default=[], help="a request option for every line, name=value")
    parser.add_argument("--tag", default="", help="put in front of each line, as the app does, such as [gentle]")
    parser.add_argument("--instructions", default="")
    parser.add_argument("--label", default="run")
    parser.add_argument("--save", type=int, default=0, help="WAVE files to keep of each set")
    args = parser.parse_args()
    exe = args.home / "bin/speech.exe"
    model = args.model or args.home / "models/Irodori-TTS-1.3B-PDD-4step-v5-Q8_0.gguf"
    voice = args.voice or next(p for p in (args.home / "cache/speech-voice").glob("*.voice.gguf"))
    args.out.mkdir(parents=True, exist_ok=True)
    options = {}
    for option in args.option:
        name, _, value = option.partition("=")
        try:
            options[name] = json.loads(value)
        except ValueError:
            options[name] = value
    if args.instructions:
        options["instructions"] = args.instructions

    result = {"label": args.label, "model": model.name, "threads": args.threads, "decoder": args.decoder,
              "device": args.device, "options": options, "tag": args.tag, "cores": os.cpu_count(),
              "load_before": machine_load(), "when": time.strftime("%Y-%m-%d %H:%M:%S")}
    log = open(args.out / f"stderr-{args.label}.log", "w", encoding="utf-8")
    start = lambda: Worker(exe, model, voice, args.threads, args.decoder, args.device, log=log)
    worker = start()
    usage = Usage(worker.child)
    result["hangs"] = []
    save = lambda: (args.out / f"result-{args.label}.json").write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
    result["ready_seconds"] = round(worker.ready_seconds, 3)
    result["memory_after_load"] = usage.memory_mb()

    sets = {}
    for name in args.sets.split(","):
        lines = unknown_lines(args.runs) if name == "unknown" else SETS[name]
        rows = []
        cpu, began = usage.cpu_seconds(), time.monotonic()
        for index in range(max(args.runs, len(lines)) if name != "unknown" else len(lines)):
            text = lines[index % len(lines)]
            try:
                row, data = worker.say(args.tag + text, **options)
            except Hang:
                # recorded, not hidden: the app would skip this line (its own limit is 60 s) and restart the worker
                result["hangs"].append({"set": name, "index": index, "text": text, "after_lines": worker.count,
                                        "cpu_seconds": round(usage.cpu_seconds(), 1)})
                print(f"{args.label} {name}: HANG at line {index + 1}", flush=True)
                worker.child.kill()
                worker = start()
                usage = Usage(worker.child)
                cpu, began = usage.cpu_seconds(), time.monotonic()
                continue
            row["text"] = text
            row["chars"] = len(text)
            rows.append(row)
            if index < args.save:
                (args.out / f"{args.label}-{name}-{index + 1}.wav").write_bytes(wave_bytes(data))
        elapsed = time.monotonic() - began
        sets[name] = {
            "first": stats([r["first"] for r in rows]), "whole": stats([r["whole"] for r in rows]),
            "rtf": stats([r["rtf"] for r in rows if r["rtf"]]), "audio": stats([r["audio"] for r in rows]),
            "cpu_percent": round((usage.cpu_seconds() - cpu) / elapsed / usage.cores * 100, 1),
            "rows": rows,
        }
        if "cold" not in result:
            result["cold"] = rows[0]  # the first line after the worker started
        result["sets"] = sets
        save()
        print(f"{args.label} {name}: first {sets[name]['first']['median']}/{sets[name]['first']['p95']}/"
              f"{sets[name]['first']['max']}  whole {sets[name]['whole']['median']}/{sets[name]['whole']['p95']}/"
              f"{sets[name]['whole']['max']}  rtf {sets[name]['rtf']['median']}", flush=True)
    result["sets"] = sets
    result["memory_after"] = usage.memory_mb()
    cpu, began = usage.cpu_seconds(), time.monotonic()
    time.sleep(5)
    result["idle_cpu_percent"] = round((usage.cpu_seconds() - cpu) / (time.monotonic() - began) / usage.cores * 100, 2)
    result["load_after"] = machine_load()
    worker.close()
    save()


if __name__ == "__main__":
    sys.exit(main())
