"""Measure the voice as the app hears it (NEMU-Lab #78): answers go into the voice worker (irodori_voice.py) as the
app sends them, and the time to the first sound, the quiet between lines and the lines played come out.

    python tools/voice/bench_app_p0.py <speech home> <result folder> [--model FILE] [--device auto] [--answers 30]
                                       [--stream 40] [--volume 0] [--label name]

The worker plays each line through Windows as the app does; with --volume 0 (the default) the line's own volume is 0,
so nothing is heard and the Windows volume is not touched. Every answer is made up here; no AI is asked and nothing
leaves this PC (the worker gets no ElevenLabs key). --stream N sends the answer N characters a second, as a chat AI
streams it; without it the whole answer comes at once.

Per answer (seconds):
- start: from the moment its first sentence could be read (the whole answer, or the first sentence's end when
  streamed) to the first line handed to Windows (play_start)
- gaps: the quiet between the end of a line and the start of the next
- end: to the end of the last line; played / expected lines; failed and dropped lines in the worker's log"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from threading import Thread
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bench_p0 as bench  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
ASSETS = REPO / "app/src-tauri/voice"

ANSWERS = (bench.SETS["normal"] + bench.SETS["emotion"] + bench.SETS["numbers"] + bench.SETS["english"]
           + bench.SETS["programming"] + bench.SETS["long50"] + bench.SETS["long100"]
           + ["".join(bench.SETS["conversation"]), "おかえり。", "うん！", "どうしたの？"])


def expected_lines(voice, text, speech=True):
    parts = list(voice.speech_parts(text, True))
    if speech and parts and hasattr(voice, "quick_start"):
        # the first sentence is cut by its feeling (#82, #84); an older worker cuts by the words alone
        feeling = [voice.delivery.choose(parts[0])] if hasattr(voice, "delivery") else []
        parts = voice.quick_start(parts[0], *feeling) + parts[1:]
    return len(parts)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("home", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--model", default="Irodori-TTS-1.3B-PDD-2step-v5-Q8_0.gguf")
    parser.add_argument("--device", default="auto")
    parser.add_argument("--answers", type=int, default=30)
    parser.add_argument("--stream", type=float, default=0)
    parser.add_argument("--volume", type=float, default=0.0)
    parser.add_argument("--label", default="app")
    parser.add_argument("--python", default=sys.executable)
    parser.add_argument("--assets", type=Path, default=ASSETS, help="the voice folder of another checkout, to compare")
    parser.add_argument("--pattern", default="", help="the voice pattern (patterns.py); none is the first voice")
    parser.add_argument("--set", default="", help="short, normal or long: answers of one sentence of that kind alone")
    args = parser.parse_args()
    assets = args.assets
    sys.path.insert(0, str(assets))
    args.out.mkdir(parents=True, exist_ok=True)
    import irodori_voice as voice  # only for speech_parts / quick_start (nothing runs)

    cache = args.out / "cache"
    cache.mkdir(exist_ok=True)
    # the voice file the app made, so that the first answer does not wait for it
    for found in (args.home / "cache/speech-voice").glob("*.voice.gguf"):
        (cache / "speech-voice").mkdir(exist_ok=True)
        target = cache / "speech-voice" / found.name
        if not target.exists():
            target.write_bytes(found.read_bytes())
    environment = dict(
        os.environ, NEMU_VOICE_ENGINE="speechcpp", NEMU_SPEECH_EXE=str(args.home / "bin/speech.exe"),
        NEMU_SPEECH_MODEL=str(args.home / "models" / args.model), NEMU_SPEECH_CACHE=str(cache),
        NEMU_SPEECH_DEVICE=args.device, NEMU_VOICE_TIMING="1", SPEECH_NO_UPDATE_CHECK="1", OPENBLAS_NUM_THREADS="1",
    )
    log = open(args.out / f"voice-{args.label}.log", "w", encoding="utf-8")
    began = time.time()
    worker = subprocess.Popen(
        [args.python, "-I", "-X", "utf8", "-B", "-u", str(assets / "irodori_voice.py"), str(args.home), str(assets)],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log, encoding="utf-8", env=environment, cwd=args.home,
    )
    events = []

    def read():
        for line in worker.stdout:
            try:
                message = json.loads(line)
            except ValueError:
                continue
            message.setdefault("at", time.time())
            events.append(message)

    Thread(target=read, daemon=True).start()

    def send(**message):
        worker.stdin.write(json.dumps(message, ensure_ascii=False) + "\n")
        worker.stdin.flush()

    def wait(check, seconds=120):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if any(check(m) for m in list(events)):
                return True
            time.sleep(0.005)
        return False

    answers = ANSWERS
    if args.set:
        # one sentence an answer, by its length: every sentence of the sets, and a few more short and long ones
        pool = [sentence for texts in bench.SETS.values() for text in texts for sentence in voice.speech_parts(text, True)]
        pool += ["うん、いいよ。", "ガチャ回してる。", "できた。", "ねむい……。", "えっ、ほんと？", "ふふ、そうだね。", "わかった。",
                 "それはね、たぶん設定のファイルが古いままなんだと思うから、いちど消して作り直してみてね。",
                 "さっき窓の外を見たら、白くて小さな雲がひとつだけ、ゆっくり流れていったんだよ。",
                 "もし時間があったら、あとでいっしょにきのうの写真を見返して、どれがいちばん好きか教えてほしいな。"]
        kind = {"short": lambda n: n <= 10, "normal": lambda n: 10 < n <= 28, "long": lambda n: n > 28}[args.set]
        answers = list(dict.fromkeys(text for text in pool if kind(len(text))))
    if args.pattern:
        send(type="pattern", id=args.pattern)  # the app sends it before the key, at its start
    send(type="cloud", key="", voice="", nelka="")
    send(type="volume", volume=args.volume)
    send(type="warm")  # the app sends this at its start: the voice file and (#78) the model
    ready = wait(lambda m: m.get("event") == "speech_ready", 60)  # an older worker loads at the first answer
    result = {"label": args.label, "model": args.model, "device": args.device, "stream": args.stream,
              "start_to_ready": round(time.time() - began, 2) if ready else None, "answers": []}
    for number in range(args.answers):
        text = answers[number % len(answers)]
        del events[:]
        if args.set:
            send(type="forget")  # nothing made before is kept: every answer is made anew
        send(type="chatStart")
        send(type="chatNext")
        if args.stream:
            t0 = None
            for index, char in enumerate(text):
                send(type="chatDelta", text=char)
                if t0 is None and char in "。！？!?":
                    t0 = time.time()
                time.sleep(1 / args.stream)
            t0 = t0 or time.time()
            send(type="chatFinish", text=text)
        else:
            t0 = time.time()
            send(type="chatFinish", text=text)
        finished = wait(lambda m: m.get("stage") == "終わり", 120)
        time.sleep(0.2)
        starts = [m["at"] for m in events if m.get("event") == "play_start"]
        ends = [m["at"] for m in events if m.get("event") == "play_end"]
        gaps = [round(s - e, 3) for s, e in zip(starts[1:], ends)]
        row = {"text_chars": len(text), "expected": expected_lines(voice, text), "played": len(starts),
               "start": round(starts[0] - t0, 3) if starts else None, "gaps": gaps,
               "max_gap": max(gaps) if gaps else 0.0, "end": round(ends[-1] - t0, 3) if ends else None,
               "finished": finished,
               # speech.cpp's own times for each line: to its first sound, and to the whole of it
               "first": [m.get("first") for m in events if m.get("event") == "rendered"],
               "made": [m.get("seconds") for m in events if m.get("event") == "rendered"],
               # from the answer's arrival to the moment its last line was whole (made, not played)
               "whole": round(max([m["at"] for m in events if m.get("event") == "rendered"], default=t0) - t0, 3),
               "sources": sorted({m.get("source") for m in events if m.get("event") == "play_start"})}
        result["answers"].append(row)
        print(args.label, number + 1, row, flush=True)
        time.sleep(0.5)
    rows = result["answers"]
    live = [r for r in rows if "live" in r["sources"]]
    result["summary"] = {
        "start": bench.stats([r["start"] for r in live if r["start"] is not None]),
        "max_gap": bench.stats([r["max_gap"] for r in live]),
        "first_sound_made": bench.stats([r["first"][0] for r in live if r["first"]]),
        "one_line_made": bench.stats([r["made"][0] for r in live if len(r["made"]) == 1 and r["expected"] == 1]),
        "one_line_made_within_1s": [sum(r["made"][0] <= 1 for r in live if len(r["made"]) == 1 and r["expected"] == 1),
                                    sum(1 for r in live if len(r["made"]) == 1 and r["expected"] == 1)],
        "whole_made": bench.stats([r["whole"] for r in live if r["made"]]),
        "whole_made_within_1s": [sum(r["whole"] <= 1 for r in live if r["made"]), sum(1 for r in live if r["made"])],
        "start_within_1s": [sum(r["start"] <= 1 for r in live if r["start"] is not None), len(live)],
        "lines_expected": sum(r["expected"] for r in rows), "lines_played": sum(r["played"] for r in rows),
        "not_finished": sum(not r["finished"] for r in rows),
    }
    worker.stdin.close()
    try:
        worker.wait(timeout=30)
    except subprocess.TimeoutExpired:
        worker.kill()
    log.close()
    text = (args.out / f"voice-{args.label}.log").read_text(encoding="utf-8", errors="replace")
    result["log"] = {kind: len(re.findall(rf"^voice \S+ {kind}\b", text, re.M))
                     for kind in ("failed", "dropped", "play_error", "silent", "quiet_device", "uncut", "cut_end")}
    # the answers whose first sentence had no natural place to cut, and so started late on purpose (#84)
    late = [r for r in rows if r["start"] is not None and r["start"] > 1.0]
    result["late"] = {"answers": len(late), "of": len(rows), "starts": sorted(r["start"] for r in late)}
    result["left_running"] = worker.poll() is None
    (args.out / f"app-{args.label}.json").write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({k: result[k] for k in ("start_to_ready", "summary", "log", "late", "left_running")}, ensure_ascii=False))


if __name__ == "__main__":
    main()
