"""文章が用語辞書（docs/glossary.md）に従っているかを確かめる。AI は使わず、文字を比べるだけ。

見ること：
1. 動きの名前（ani_ で始まる名前）
   - 「定義済み」の名前は、どこに書いてもよい。
   - 「未定義」「使わない」の名前は、その名前そのものの話をするとき（下の「囲んだところ」）だけ書ける。
   - 用語辞書のどこにもない名前は、` で囲んでも出す（新しい名前は、先に「未定義」に足して人に聞く決まりなので）。
     > の引用と <!-- --> のコメントの中だけは見ない（人の発言をそのまま写すことがあるので）。
   - 日本語は言葉の切れ目が分からないので、「ani_」が出てくるたびに、そこから用語辞書のどれかの名前が始まっているかを見る
     （いちばん長い名前を選ぶ）。漢字かカタカナで終わる名前のすぐあとに、漢字かカタカナが続くときは、
     別の名前（「ani_ジャンプ台」など）とみなして出す。「ani_ジャンプ の高さ」のように、空白か「の」を入れれば出さない。
   - 「ani_」のあとが日本語の文字でないもの（`ani_names.py`、「ani_ の名前」など）と、前に英数字や「/」が付くものは、名前として扱わない。
2. 「使わない」の表記（ani_ で始まらないもの）
   - その言葉を含む、用語辞書の別の言葉の一部になっているとき（「タスクトレイ」の中の「トレイ」など）は見ない。
   - 1文字の漢字は、前後に漢字が付いた別の言葉（「窓」に対する「窓口」）を見ない。
   - カタカナで始まる・終わる言葉は、前後にカタカナが続く別の言葉（「ポチ」に対する「ポチポチ」）を見ない。
   - 英数字で始まる・終わる言葉は、前後に英数字・「_」・「-」が続くものを見ない。

囲んだところ（その言葉そのものの話）：` で囲んだもの、``` のコードのかたまり、> で始まる引用の行、<!-- --> のコメント。
URL と、リンクの行き先（[文字](ここ)）は見ない。

使い方: python3 terms.py <docs/glossary.md> [--label 表示する名前] <調べるテキストのファイル>...
"""
import re
import sys
from pathlib import Path

from glossary import Glossary, is_ani

JP = "ぁ-ゖァ-ヺー一-龯々"
STOP = r"\s、。，．,.・:：;；!！?？（）()「」『』\[\]【】{}|`*'\"<>/\\→←〜~＋+＝=@#$%&◯○〇…"
ANI = re.compile(r"(?<![A-Za-z0-9_/.\-])ani_(?=[" + JP + r"])")
TAIL = re.compile(r"[^" + STOP + r"]{1,12}")
KATA = re.compile(r"[ァ-ヺー]")
KANJI = re.compile(r"[一-龯々]")
WORD = re.compile(r"[A-Za-z0-9_\-]")
FENCE = re.compile(r"^\s{0,3}(`{3,}|~{3,})")
CODE = re.compile(r"(`+)(?!`)(.+?)(?<!`)\1(?!`)")
COMMENT = re.compile(r"<!--.*?-->", re.S)
URL = re.compile(r"https?://[^\s)>\]）」]+")
LINK_TARGET = re.compile(r"\]\(([^)\s]+)\)")

# 残すところの種類
USE, CODE_SPAN, QUOTE, NONE = 0, 1, 2, 3


def classify(text):
    """文字ごとに、使っているところ（USE）・` や ``` で囲んだところ（CODE_SPAN）・引用やコメント（QUOTE）・見ないところ（NONE）を返す。"""
    kinds = [USE] * len(text)

    def mark(start, end, kind):
        for i in range(start, end):
            kinds[i] = kind

    pos, fence = 0, None
    for line in text.split("\n"):
        end = pos + len(line)
        f = FENCE.match(line)
        if fence:
            mark(pos, end, CODE_SPAN)
            if f and f.group(1)[0] == fence[0] and len(f.group(1)) >= len(fence):
                fence = None
        elif f:
            fence = f.group(1)
            mark(pos, end, CODE_SPAN)
        elif line.lstrip().startswith(">"):
            mark(pos, end, QUOTE)
        else:
            for m in CODE.finditer(line):
                mark(pos + m.start(), pos + m.end(), CODE_SPAN)
        pos = end + 1
    for m in COMMENT.finditer(text):
        mark(m.start(), m.end(), QUOTE)
    for m in URL.finditer(text):
        mark(m.start(), m.end(), NONE)
    for m in LINK_TARGET.finditer(text):
        mark(m.start(1), m.end(1), NONE)
    return kinds


def joined(a, b):
    """名前の最後の文字 a と、すぐあとの文字 b がつながって、別の名前に見えるか。"""
    return bool((KATA.match(a) or KANJI.match(a)) and (KATA.match(b) or KANJI.match(b)))


def blocked_by_edge(text, start, end, word):
    """前後の文字とつながって、別の言葉になっているか。"""
    before = text[start - 1] if start > 0 else ""
    after = text[end] if end < len(text) else ""
    if len(word) == 1 and KANJI.match(word) and (KANJI.match(before) or KANJI.match(after)):
        return True
    if (KATA.match(word[0]) and KATA.match(before)) or (KATA.match(word[-1]) and KATA.match(after)):
        return True
    return bool((WORD.match(word[0]) and WORD.match(before)) or (WORD.match(word[-1]) and WORD.match(after)))


def inside_longer(text, start, word, longer):
    """word を含む、用語辞書の別の言葉（longer のどれか）の一部になっているか。"""
    for term in longer:
        k = term.find(word)
        while k != -1:
            if start - k >= 0 and text.startswith(term, start - k):
                return True
            k = term.find(word, k + 1)
    return False


MESSAGES = {
    "unknown": "「{name}」は用語辞書にない動きの名前。「定義済み」の名前で書く。組み合わせの動きは名前を並べて書き、名前のない動きはコードでの名前で書く。"
    "新しい名前が要るなら、用語辞書の「未定義」に足して人に聞く（「ani_」そのものの話なら、あとに空白を入れる）",
    "joined": "「{name}」は用語辞書にない動きの名前（「{hit}」のすぐあとに文字が続いて、別の名前に見える）。「{hit} の◯◯」のように、あいだに空白か「の」を入れる",
    "pending": "「{name}」は用語辞書の「未定義」にあり、人がまだ決めていない。決まるまでは、コードでの名前で書く（名前そのものの話をするなら ` で囲む）",
    "banned": "「{name}」は用語辞書の「使わない」にある。使う表記：{use}（その言葉そのものの話をするなら ` で囲む）",
    "unknown_code": "「{name}」は用語辞書のどこにもない動きの名前（` で囲んでも、辞書にない名前は出す）。新しい名前が要るなら、用語辞書の「未定義」に足して人に聞く",
}


def find(text, glossary):
    """見つけたずれを、{"line": 行番号, "term": 言葉, "kind": 種類, "message": 文} のリストで返す（出てきた順）。"""
    kinds = classify(text)
    found = []

    def add(pos, name, kind, **more):
        found.append({
            "pos": pos,
            "line": text.count("\n", 0, pos) + 1,
            "term": name,
            "kind": kind,
            "message": MESSAGES[kind].format(name=name, **more),
        })

    names = sorted(
        {n for n in glossary.defined | glossary.pending | set(glossary.banned) if is_ani(n)}, key=len, reverse=True
    )
    for m in ANI.finditer(text):
        where = kinds[m.start()]
        if where in (QUOTE, NONE):
            continue
        tail = TAIL.match(text, m.end())
        raw = "ani_" + (tail.group(0) if tail else "")
        hit = next((n for n in names if text.startswith(n, m.start())), None)
        if hit is None:
            add(m.start(), raw, "unknown" if where == USE else "unknown_code")
            continue
        end = m.start() + len(hit)
        if end < len(text) and joined(hit[-1], text[end]):
            if where == USE:
                add(m.start(), raw, "joined", hit=hit)
            else:
                add(m.start(), raw, "unknown_code")
        elif where == CODE_SPAN or hit in glossary.defined:
            continue
        elif hit in glossary.banned:
            add(m.start(), hit, "banned", use=glossary.banned[hit])
        else:
            add(m.start(), hit, "pending")

    longer = glossary.defined | set(glossary.banned)
    for word in sorted((w for w in glossary.banned if not is_ani(w)), key=len, reverse=True):
        containers = [t for t in longer if word in t and t != word]
        for m in re.finditer(re.escape(word), text):
            if any(k != USE for k in kinds[m.start():m.end()]):
                continue
            if blocked_by_edge(text, m.start(), m.end(), word) or inside_longer(text, m.start(), word, containers):
                continue
            add(m.start(), word, "banned", use=glossary.banned[word])
    return sorted(found, key=lambda f: f["pos"])


def problems(text, glossary_text):
    """見つけたずれを、人が読める文のリストで返す（同じ言葉は1回だけ）。"""
    out, seen = [], set()
    for f in find(text, Glossary(glossary_text)):
        if (f["term"], f["kind"]) not in seen:
            seen.add((f["term"], f["kind"]))
            out.append(f["message"])
    return out


def main():
    args = sys.argv[1:]
    glossary = Path(args.pop(0)).read_text(encoding="utf-8")
    label = None
    if args and args[0] == "--label":
        label = args[1]
        args = args[2:]
    errors = []
    for path in args:
        try:
            text = Path(path).read_text(encoding="utf-8")
        except FileNotFoundError:
            continue
        errors += [f"{p}（{label or path}）" for p in problems(text, glossary)]
    for e in errors:
        print(f"::error::{e}")
    if errors:
        sys.exit(1)
    print("用語辞書の名前と表記のチェック：問題なし")


if __name__ == "__main__":
    main()
