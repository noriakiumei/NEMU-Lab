"""用語辞書（docs/glossary.md）そのものを確かめる。人が決めたものを、AI がまちがえて変えたり消したりしないようにする。

変更前と比べて見ること（「定義済み」と「使わない」。「未定義」は足しても消してもよい）：
- 足したり変えたりした行に、出どころ（リンク）があるか。
- 「定義済み」の意味を変えた行の出どころに、「変更：」（日付、誰が、前の定義）を足したか（前に変えたときの「変更：」とは別に、もう1つ）。
- 行を消していないか。消してよいのは次のときだけ。
  - 「定義済み」の用語を「使わない」に移した（名前を変えた・使うのをやめた）。「使わない」の行にも出どころが要る。
    「使う表記」が「定義済み」の新しい用語で、意味も変わっているなら、新しい行に「変更：」が要る。
  - 意味の列が同じで用語名だけ変わった（ani_ で始まらない用語だけ。ani_ の名前を変えたら、変える前の名前を必ず「使わない」に入れる）。
  - 共通の用語辞書（docs/glossary.common.md）に、同じ意味の行を移した。
  - それ以外で消すなら、人がこのチェックを通さずにマージする。

いまの用語辞書だけで見ること：
- 同じ用語が2つの欄に入っていないか。
- 「定義済み」の意味の列と、「使わない」の「使う表記」の列に、「使わない」の表記や、「定義済み」にない動きの名前が残っていないか
  （名前を変えたのに、ほかの行の説明を直し忘れたとき）。

使い方: python3 check.py <変更前の glossary.md> <変更後の glossary.md>
変更前のファイルがなければ（初めて作るとき）、空として扱う。
"""
import re
import sys
from pathlib import Path

from glossary import BANNED, DEFINED, Glossary, is_ani, parse, read_common
from terms import find

GUARDED = (DEFINED, BANNED)
LINK = re.compile(r"\[[^\]]+\](?:\((https?://[^)\s]+)\)|\[([^\]]*)\])?")


def has_source(cell, refs):
    for m in LINK.finditer(cell):
        url, ref = m.group(1), m.group(2)
        name = ref if ref else re.match(r"\[([^\]]+)\]", m.group(0)).group(1)
        if url or name in refs:
            return True
    return False


def meaning(cells):
    return cells[1:-1]


def check(before, after, common=""):
    """変更前と変更後を比べる。共通の用語辞書（common）に同じ行があるものは、移したとみなして、消えていてもよい。"""
    shared, _ = parse(common)
    old, _ = parse(before)
    new, refs = parse(after)
    errors = []
    for sec in GUARDED:
        o, n = old.get(sec, {}), new.get(sec, {})
        for term, (line, cells) in n.items():
            if o.get(term, (None,))[0] == line:
                continue
            source = cells[-1] if len(cells) >= 3 else ""
            if not has_source(source, refs):
                errors.append(f"「{sec}」の「{term}」に出どころ（誰が・いつ・リンク）がない: {line}")
            if sec == DEFINED and term in o and meaning(o[term][1]) != meaning(cells):
                # 前にも意味を変えた行は、もう「変更：」がある。今回のぶんが足されているかを、数で見る
                source_before = o[term][1][-1] if len(o[term][1]) >= 3 else ""
                if source.count("変更：") <= source_before.count("変更："):
                    errors.append(
                        f"「定義済み」の「{term}」の意味が変わったのに、出どころに「変更：日付、誰が、前の定義」が足されていない"
                    )
    od, nd, nb = old.get(DEFINED, {}), new.get(DEFINED, {}), new.get(BANNED, {})
    added = {t: cells for t, (_, cells) in nd.items() if t not in od}
    for term in od:
        if term in nd or meaning(shared.get(DEFINED, {}).get(term, ("", []))[1]) == meaning(od[term][1]):
            continue
        before_meaning = meaning(od[term][1])
        if term in nb:
            to = nb[term][1][1] if len(nb[term][1]) > 1 else ""
            if to in added and meaning(added[to]) != before_meaning and "変更：" not in added[to][-1]:
                errors.append(
                    f"「{term}」を「{to}」に変えた行の意味も変わっているのに、出どころに「変更：日付、誰が、前の定義」がない"
                )
        elif any(meaning(cells) == before_meaning for cells in added.values()):
            if is_ani(term):
                errors.append(
                    f"動きの名前「{term}」を変えたのに、「使わない」に入っていない。変える前の名前を「使わない」に入れ、「使う表記」に新しい名前を書く"
                )
        else:
            errors.append(
                f"「定義済み」から「{term}」が消えている。名前を変えた・使うのをやめたなら「使わない」に入れる。それ以外で消すなら、人がこのチェックを通さずにマージする"
            )
    for term in old.get(BANNED, {}):
        moved = shared.get(BANNED, {}).get(term, ("", []))[1][1:2] == old[BANNED][term][1][1:2]
        if term not in nb and not moved:
            errors.append(f"「使わない」から「{term}」が消えている。人が決めたものなので、消すなら人がこのチェックを通さずにマージする")
    return errors


def consistency(text):
    """いまの用語辞書だけで分かるまちがいを見る。"""
    glossary = Glossary(text)
    sections = glossary.sections
    errors = []
    banned = set(glossary.banned)
    for term in sorted(glossary.defined & banned):
        errors.append(f"「{term}」が「定義済み」と「使わない」の両方にある")
    for term in sorted(glossary.defined & glossary.pending):
        errors.append(f"「{term}」が「定義済み」と「未定義」の両方にある。決まったものは「未定義」から消す")
    for term in sorted(glossary.pending & banned):
        errors.append(f"「{term}」が「未定義」と「使わない」の両方にある")
    for term, use in glossary.banned.items():
        if not use:
            errors.append(f"「使わない」の「{term}」に「使う表記」がない")
    for sec, columns in ((DEFINED, slice(1, -1)), (BANNED, slice(1, 2))):
        for term, (_, cells) in sections.get(sec, {}).items():
            for f in find(" ".join(cells[columns]), glossary):
                errors.append(f"「{sec}」の「{term}」の説明：{f['message']}")
    return errors


def main():
    try:
        before = Path(sys.argv[1]).read_text(encoding="utf-8")
    except FileNotFoundError:
        before = ""
    after = Path(sys.argv[2]).read_text(encoding="utf-8")
    common = read_common(sys.argv[2])
    own, shared = Glossary(after), Glossary(common)
    mine = own.defined | own.pending | set(own.banned)
    twice = sorted(mine & (shared.defined | shared.pending | set(shared.banned)))
    errors = check(before, after, common) + consistency(after + "\n\n" + common)
    errors += [f"「{t}」が、共通の用語辞書（glossary.common.md）にもある。どちらか 1 つにする" for t in twice]
    for e in errors:
        print(f"::error file={sys.argv[2]}::{e}")
    if errors:
        sys.exit(1)
    print("用語辞書のチェック：問題なし")


if __name__ == "__main__":
    main()
