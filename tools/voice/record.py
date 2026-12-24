"""NEMU. のよく使うセリフを Irodori-TTS で録音し、app/src-tauri/voice/presets.json に足す。docs/voice.md

使い方：<Irodori の環境>/env/Scripts/python.exe tools/voice/record.py <Irodori の環境>
録音ずみの文は飛ばす。録り直すときは、その音声のファイルを消してから動かす。
"""

import json
import os
from pathlib import Path
import sys

REPO = Path(__file__).resolve().parents[2]
ASSETS = REPO / "app/src-tauri/voice"


def main():
    root = Path(sys.argv[1]).resolve()
    os.environ.setdefault("HF_HOME", str(root / "hf-cache"))
    sys.dont_write_bytecode = True  # voice フォルダはアプリに同梱するので、__pycache__ を作らない
    sys.path.insert(0, str(ASSETS))
    import irodori_voice

    presets_file = ASSETS / "presets.json"
    presets = json.loads(presets_file.read_text(encoding="utf-8"))
    texts = {entry["text"] for entry in presets}
    engine = None
    for line in json.loads((Path(__file__).parent / "lines.json").read_text(encoding="utf-8")):
        target = ASSETS / line["file"]
        if not target.exists():
            engine = engine or irodori_voice.Engine(root, ASSETS / "reference.pt")
            target.write_bytes(engine.render(line["text"], line["style"]))
            print(line["file"], line["text"], flush=True)
        if line["text"] not in texts:
            presets.append(line)
        rows = ",\n".join("  " + json.dumps(p, ensure_ascii=False) for p in presets)
        presets_file.write_text(f"[\n{rows}\n]\n", encoding="utf-8")
        texts.add(line["text"])


if __name__ == "__main__":
    main()
