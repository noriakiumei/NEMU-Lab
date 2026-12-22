"""リポジトリのファイル（ドキュメント・ひな形・コード）が用語辞書に従っているかを確かめる。見ることは terms.py と同じ。

- --base を付けると（PR のチェック）、その PR で足した行のずれだけで落とす。ほかの行のずれは、注意として出すだけ。
  ただし、用語辞書（docs/glossary.md・共通の docs/glossary.common.md）を変える PR では、リポジトリ全体のずれで落とす
  （名前を変えたら、同じ PR でリポジトリの中の古い名前も直すため）。
- --base を付けないと、リポジトリ全体のずれで落とす。

見ないファイル：用語辞書そのもの、README.md（コンテストのアピールシート）、このチェックのフォルダ（例として使わない言葉を書くので）、
package-lock.json・Cargo.lock、文字でないファイル。

使い方: python3 repo.py <docs/glossary.md> [--base <比べる元のコミット>]
リポジトリのいちばん上のフォルダで動かす。
"""
import re
import subprocess
import sys
from pathlib import Path

from glossary import Glossary, read_all
from terms import find

GLOSSARY = "docs/glossary.md"
COMMON = "docs/glossary.common.md"
EXTENSIONS = (
    ".md", ".txt", ".yml", ".yaml", ".toml", ".json",
    ".ts", ".tsx", ".js", ".mjs", ".cjs", ".rs", ".py", ".css", ".html",
)
SKIP_FILES = (GLOSSARY, COMMON, "README.md")
SKIP_NAMES = ("package-lock.json", "Cargo.lock")
SKIP_FOLDERS = ("tools/glossary-check/",)
MAX_BYTES = 1_000_000
HUNK = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@")


def git(*args):
    return subprocess.run(["git", *args], check=True, capture_output=True).stdout.decode("utf-8", "replace")


def wanted(path):
    if path in SKIP_FILES or path.rsplit("/", 1)[-1] in SKIP_NAMES or path.startswith(SKIP_FOLDERS):
        return False
    return path.endswith(EXTENSIONS)


def added_lines(diff):
    """git diff -U0 の出力から、{ファイル: 足した行番号の集合} を返す。"""
    added, path = {}, None
    for line in diff.splitlines():
        if line.startswith("+++ "):
            path = line[6:] if line.startswith("+++ b/") else None
            continue
        m = HUNK.match(line)
        if m and path:
            start, count = int(m.group(1)), int(m.group(2) or 1)
            added.setdefault(path, set()).update(range(start, start + count))
    return added


def scan(paths, glossary, read):
    """ファイルごとのずれを [(ファイル, 行番号, 文)] で返す。read(path) は中身（読めなければ None）を返す。"""
    out = []
    for path in paths:
        text = read(path)
        if text is None:
            continue
        seen = set()
        for f in find(text, glossary):
            key = (f["line"], f["term"], f["kind"])
            if key not in seen:
                seen.add(key)
                out.append((path, f["line"], f["message"]))
    return out


def read_file(path):
    try:
        data = Path(path).read_bytes()
    except OSError:
        return None
    if len(data) > MAX_BYTES or b"\0" in data:
        return None
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return None


def main():
    args = sys.argv[1:]
    glossary = Glossary(read_all(args[0]))
    base = args[args.index("--base") + 1] if "--base" in args else None
    paths = [p for p in git("ls-files", "-z").split("\0") if p and wanted(p)]
    found = scan(paths, glossary, read_file)
    added, whole = None, True
    if base:
        added = added_lines(git("diff", "-U0", "--no-color", base, "HEAD"))
        whole = bool({GLOSSARY, COMMON} & set(git("diff", "--name-only", base, "HEAD").splitlines()))
    failed = 0
    for path, line, message in found:
        blocking = whole or line in added.get(path, ())
        failed += blocking
        print(f"::{'error' if blocking else 'warning'} file={path},line={line}::{message}")
    if failed:
        if base and whole:
            print("用語辞書を変える PR なので、リポジトリ全体を見ています。名前を変えたら、同じ PR でリポジトリの中の古い名前も直してください。")
        sys.exit(1)
    print(f"リポジトリの名前と表記のチェック：問題なし（{len(paths)} ファイル）")


if __name__ == "__main__":
    main()
