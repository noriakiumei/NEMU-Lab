"""用語辞書（docs/glossary.md）を読む部品。どのリポジトリでも使う言葉は、共通の用語辞書（docs/glossary.common.md。正本は study-plan）にあり、合わせて読む。
ほかのチェック（check.py・terms.py・code_map.py など）が使う。"""
import re
from pathlib import Path

DEFINED, PENDING, BANNED = "定義済み", "未定義", "使わない"


COMMON = "glossary.common.md"


def read_common(path):
    """用語辞書のとなりにある、共通の用語辞書の中身。なければ空。"""
    common = Path(path).with_name(COMMON)
    return common.read_text(encoding="utf-8") if common.exists() and Path(path).name != COMMON else ""


def read_all(path):
    """用語辞書と、共通の用語辞書を合わせた文。同じ見出しの表は、parse が 1 つにまとめる。"""
    return Path(path).read_text(encoding="utf-8") + "\n\n" + read_common(path)


def parse(text):
    """「## 見出し」の欄ごとに {表の1列目: (行全体, 列のリスト)} と、参照リンクの名前の集合を返す。

    表の見出しの行（「| --- |」のすぐ上の行）は入れない。
    """
    sections, refs, current, last = {}, set(), None, None
    for line in text.splitlines():
        h = re.match(r"^##\s+(.+?)\s*$", line)
        if h:
            current, last = h.group(1), None
            sections.setdefault(current, {})
            continue
        r = re.match(r"^\[([^\]]+)\]:\s*\S+", line)
        if r:
            refs.add(r.group(1))
            continue
        if current is None or not line.startswith("|"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if cells and all(re.fullmatch(r":?-+:?", c) for c in cells):
            # 区切りの行。すぐ上の行は表の見出しなので取り消す
            if last is not None:
                sections[current].pop(last, None)
            last = None
            continue
        if not cells or not cells[0]:
            continue
        sections[current][cells[0]] = (line.strip(), cells)
        last = cells[0]
    return sections, refs


def is_ani(name):
    """動きの名前か（頭の「ani_」そのものは、名前ではないので除く）。"""
    return name.startswith("ani_") and name != "ani_"


class Glossary:
    """用語辞書の3つの欄。defined・pending は用語の集合、banned は {使わない表記: 使う表記}。"""

    def __init__(self, text):
        self.sections, self.refs = parse(text)
        self.defined = set(self.sections.get(DEFINED, {}))
        self.pending = set(self.sections.get(PENDING, {}))
        self.banned = {
            t: (cells[1] if len(cells) > 1 else "") for t, (_, cells) in self.sections.get(BANNED, {}).items()
        }
