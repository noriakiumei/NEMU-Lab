"""声のワーカー（src-tauri/voice/ と tools/voice/）のテストを動かす。CI と `node tools/dev/dev.mjs test` が使う。

    python3 app/tests/run_voice.py

numpy がなければ、決まった版を .git の中に取って使う（この PC の Python には入れない）。
飛ばしたテストがあれば、理由を出して失敗にする。通ったことにしない。
"""
import importlib
import importlib.util
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
REQUIREMENTS = HERE / "requirements.txt"
# この OS では動かせないと分かっているものだけ。飛ばしてよいが、数と理由は出す
ALLOWED = set() if os.name == "nt" else {"Windows priorities"}


def numpy_home():
    """置き場所。全部の worktree で共有する .git の中で、版と Python ごとに分ける"""
    git = subprocess.run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], cwd=HERE, capture_output=True, text=True, encoding="utf-8", check=True)
    version = next(line.split()[0].replace("==", "-") for line in REQUIREMENTS.read_text(encoding="utf-8").splitlines() if line.startswith("numpy=="))
    return Path(git.stdout.strip()) / "nemu-dev" / "python" / f"{version}-{sys.implementation.cache_tag}-{sys.platform}"


def need_numpy():
    """テストが使えるようにして、その版を返す"""
    if importlib.util.find_spec("numpy"):
        return importlib.import_module("numpy").__version__
    home = numpy_home()
    if not home.is_dir():
        print(f"numpy を取る：{home.name}", flush=True)
        home.parent.mkdir(parents=True, exist_ok=True)
        # 取り終わってから名前を変える。途中で止まったものや、同時に動いたほかの作業のものを使わない
        part = Path(tempfile.mkdtemp(prefix=".part-", dir=home.parent))
        try:
            subprocess.run([sys.executable, "-m", "pip", "install", "--quiet", "--disable-pip-version-check", "--no-deps", "--only-binary=:all:",
                            "--require-hashes", "--target", str(part / "lib"), "-r", str(REQUIREMENTS)], check=True)
            try:
                (part / "lib").rename(home)
            except OSError:
                if not home.is_dir():
                    raise
        finally:
            shutil.rmtree(part, ignore_errors=True)
    sys.path.insert(0, str(home))
    try:
        return importlib.import_module("numpy").__version__
    except (ImportError, AttributeError) as error:
        raise OSError(f"取ってある numpy が壊れている。{home} を消して、もう一度動かす（{error}）") from error


def verdict(result, allowed=ALLOWED):
    """通ったか。飛ばしたテストは、許したものでも数と理由を出す"""
    bad = []
    for case, why in result.skipped:
        ok = why in allowed
        print(f"飛ばした{'（この OS では動かせない）' if ok else ''}：{case.id()}：{why}")
        if not ok:
            bad.append(case)
    if not result.testsRun:
        print("テストが 1 つも見つからない。通ったことにしない")
        return False
    if bad:
        print(f"{len(bad)} 件を飛ばしたので、通ったことにしない")
    return result.wasSuccessful() and not bad


def main():
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    sys.dont_write_bytecode = True
    try:
        print(f"numpy {need_numpy()}")
    except (OSError, subprocess.CalledProcessError) as error:
        print(f"numpy を用意できなかった。テストを飛ばして通ったことにはしない：{error}")
        return 1
    suite = unittest.defaultTestLoader.discover(str(HERE), pattern="*_test.py")
    result = unittest.TextTestRunner(stream=sys.stdout, buffer=True).run(suite)
    return 0 if verdict(result) else 1


if __name__ == "__main__":
    sys.exit(main())
