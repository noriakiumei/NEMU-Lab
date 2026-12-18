"""Make the lines to listen to for NEMU-Lab #78: the same lines in each way of making them, and a page to play them.

    python tools/voice/listen_p0.py <speech home> <folder> [--voice FILE]

<folder> (keep it outside the repository) gets one WAVE file per line and way, and index.html, which plays them in
a browser on this PC (nothing is sent anywhere). Every line is made up here."""
import argparse
import html
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bench_p0 as bench  # noqa: E402

TAG, INSTRUCTIONS = "[gentle]", "友だちに話しかける。自然でやわらかく、少しだけ気だるそう。"
LINES = [
    ("短文", "おかえり。"), ("短文", "ありがと〜！"), ("短文", "どうしたの？"),
    ("会話", "ちょっと疲れてる？少し休憩しよっか。"), ("会話", "それ、私も一緒に考えてみたいな。"),
    ("感情", "えへへ、ほめられると照れちゃうな。"), ("感情", "えっ、それはちょっと悲しいな……。"),
    ("数字", "あと3分で、15時30分になるよ。"), ("英語", "そのファイル、Google Driveに置いておいたよ。"),
    ("プログラミング", "TypeScriptの型が合ってないみたいだよ。"),
    ("長文", bench.SETS["long50"][0]),
]
WAYS = [
    ("before", "前（main）：4 ステップ・CPU", "Irodori-TTS-1.3B-PDD-4step-v5-Q8_0.gguf", "cpu"),
    ("after", "後：2 ステップ・内蔵 GPU", "Irodori-TTS-1.3B-PDD-2step-v5-Q8_0.gguf", "auto"),
    ("pdd4gpu", "候補：4 ステップ・内蔵 GPU", "Irodori-TTS-1.3B-PDD-4step-v5-Q8_0.gguf", "auto"),
]
SEED = 7  # the same seed for every way, so that only the way differs


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("home", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--voice", type=Path)
    args = parser.parse_args()
    voice = args.voice or next((args.home / "cache/speech-voice").glob("*.voice.gguf"))
    args.out.mkdir(parents=True, exist_ok=True)
    rows = {}
    for key, title, model, device in WAYS:
        worker = bench.Worker(args.home / "bin/speech.exe", args.home / "models" / model, voice, 8, "w384-48k", device)
        for index, (_, text) in enumerate(LINES):
            row, data = worker.say(TAG + text, instructions=INSTRUCTIONS, seed=SEED)
            name = f"{index + 1:02d}-{key}.wav"
            (args.out / name).write_bytes(bench.wave_bytes(data))
            rows.setdefault(index, []).append((title, name, row))
            print(key, index + 1, row, flush=True)
        worker.close()
    head = "".join(f"<th>{html.escape(title)}</th>" for _, title, _, _ in WAYS)
    body = []
    for index, (kind, text) in enumerate(LINES):
        cells = "".join(
            f'<td><audio controls preload="none" src="{name}"></audio><br><small>作る {row["whole"]:.2f} 秒・音声 {row["audio"]:.2f} 秒</small></td>'
            for _, name, row in rows[index])
        body.append(f"<tr><td>{index + 1}</td><td>{html.escape(kind)}</td><td>{html.escape(text)}</td>{cells}</tr>")
    (args.out / "index.html").write_text(
        "<!doctype html><meta charset=utf-8><title>ネムの声 聞き比べ（#78）</title>"
        "<style>body{font-family:sans-serif;margin:24px}td,th{border:1px solid #ccc;padding:6px;vertical-align:top}"
        "table{border-collapse:collapse}</style><h1>ネムの声 聞き比べ（#78）</h1>"
        "<p>同じ文を、作り方だけ変えて作った（シードも同じ）。参照の声は ref.wav。</p>"
        '<p><audio controls preload="none" src="ref.wav"></audio> 参照の声（音声14）</p>'
        f"<table><tr><th>#</th><th>種類</th><th>文</th>{head}</tr>{''.join(body)}</table>", encoding="utf-8")


if __name__ == "__main__":
    main()
