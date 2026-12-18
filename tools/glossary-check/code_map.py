"""動きとコードの対応（docs/motions.md）が、用語辞書・コード・メニューの表示に合っているかを確かめる。

1. 用語辞書の「定義済み」の ani_ が、すべて「名前のある動き」にあるか。「名前のある動き」の名前が、すべて「定義済み」にあるか。
2. ` で囲んで書いたコードでの名前（`walkTo`、`"stretch"` など）が、コードに本当にあるか。
   「名前のある動き」は「場所」の列のファイル（app/src/ の中）を見る。ほかの表は、動きを決めているファイル（CODE_FILES）を見る。
3. コードにある体への指示（BodyCommand の type）、待機の動き（IdleAct）、押し方（PressStyle、Low の kind、LowSample）、
   マウスとのかかわり方（followCursor の mode）、状態（AgentState）が、すべて docs/motions.md のどこかに ` で囲んで書いてあるか。
4. 「」で書いたメニューの項目が、タスクトレイのメニュー（app/src-tauri/src/tray.rs）に本当にあるか。
   「動きを見る」の項目は、動きの一覧（app/src/motions.json）から作られるので、一覧の名前も見る。
5. 動きの一覧の項目の名前に、動きの名前から ani_ を取ったものが入っているか（設定画面とタスクトレイは、同じ一覧から作る）。
6. 「定義済み」の ani_ が、すべて動きの一覧にあるか（設定画面とタスクトレイから動かせるか）。
7. 動きの一覧の項目を選んだときにすることが、tray.rs の play_motion にあるか。
8. 「定義済み」の ani_ が、足もとの札に出る名前（actor.ts・main.ts）にあるか。

使い方: python3 code_map.py <docs/glossary.md> <docs/motions.md> <app のフォルダ>
"""
import json
import os
import re
import sys
from pathlib import Path

from glossary import Glossary, is_ani, parse

NAMED = "名前のある動き"
OTHER_TABLES = ("今ある名前で書くもの", "名前のない動き", "動きではない指示")
CODE_FILES = ("messages.ts", "character.ts", "actor.ts", "actor/base.ts", "actor/press.ts", "actor/follow.ts", "actor/sit.ts", "idle.ts", "main.ts")
MENU = "動きを見る"
REGISTRY = "motions.json"
GROUPS = ("motion", "state", "idle", "pointer")
LABEL_FILES = ("actor.ts", "main.ts")
FILE = re.compile(r"^[\w\-/.]+\.(?:ts|tsx|rs|css|html)$")
TOKEN = re.compile(r'"[^"]+"|[A-Za-z_]\w*')
SPAN = re.compile(r"`([^`]+)`")
LABEL = re.compile(r"「([^」]+)」")
CHAIN = re.compile(r"「" + MENU + r"」((?:\s*→\s*「[^」]+」)+)")


def read(path):
    try:
        return Path(path).read_text(encoding="utf-8")
    except OSError:
        return None


def spans(cell):
    return SPAN.findall(cell)


def tokens(names):
    """`Motion.rest` や `followCursor` の `"chase"` を、区切った1つずつ（Motion・rest、followCursor・"chase"）にする。"""
    return [t for n in names for t in TOKEN.findall(n)]


def code_names(text_messages, text_character):
    """コードから、{種類: 名前のリスト} を取り出す。読めなかった種類は None。"""
    def union(text, pattern):
        m = re.search(pattern, text, re.S)
        return re.findall(r'"(\w+)"', m.group(1)) if m else None

    body = re.search(r"export type BodyCommand =(.*?)(?=\nexport |\Z)", text_messages, re.S)
    low = re.search(r"export interface Low \{(.*?)\n\}", text_character, re.S)
    return {
        "体への指示（BodyCommand の type）": re.findall(r'^\s*\|\s*\{\s*type:\s*"(\w+)"', body.group(1), re.M) if body else None,
        "マウスとのかかわり方（followCursor の mode）": union(body.group(1), r"\bmode:\s*([^;}]+)") if body else None,
        "待機の動き（IdleAct）": union(text_character, r"export type IdleAct =(.*?);"),
        "押し方（PressStyle）": union(text_messages, r"export type PressStyle =(.*?);"),
        "低いところの押し方（Low の kind）": union(low.group(1), r"\bkind:\s*([^;]+);") if low else None,
        "低いところを押す見本（LowSample）": union(text_messages, r"export type LowSample =(.*?);"),
        "状態（AgentState）": union(text_messages, r"export type AgentState =(.*?);"),
    }


def registry(path, errors):
    """動きの一覧（motions.json）を読む。読めなければ None。"""
    text = read(path)
    try:
        entries = json.loads(text) if text is not None else None
    except ValueError:
        entries = None
    if not isinstance(entries, list) or not all(isinstance(e, dict) and {"id", "group", "label"} <= set(e) for e in entries):
        errors.append(f"動きの一覧（{path}）が読めない。id・group・label のある項目の並びにする")
        return None
    ids = [e["id"] for e in entries]
    for item in sorted({i for i in ids if ids.count(i) > 1}):
        errors.append(f"動きの一覧（{path}）に、同じ id「{item}」が 2 つある")
    for e in entries:
        if e["group"] not in GROUPS:
            errors.append(f"動きの一覧（{path}）の「{e['id']}」の group「{e['group']}」は、{'・'.join(GROUPS)} のどれでもない（メニューに出ない）")
    return entries


def menu_label(entry):
    """タスクトレイのメニューに出る名前（tray.rs が、状態ごとの動きには「状態：」を付ける）。"""
    return f"状態：{entry['label']}" if entry["group"] == "state" else entry["label"]


def check(glossary_text, motions_text, app_dir):
    src = os.path.join(app_dir, "src")
    errors = []
    defined = {t for t in Glossary(glossary_text).defined if is_ani(t)}
    sections, _ = parse(motions_text)
    named = {t: cells for t, (_, cells) in sections.get(NAMED, {}).items()}

    # 1. 用語辞書と同じ名前がそろっているか
    for t in sorted(defined - set(named)):
        errors.append(f"用語辞書の「定義済み」の「{t}」が、docs/motions.md の「{NAMED}」にない。コードでの名前・場所・見かたを足す")
    for t in sorted(set(named) - defined):
        errors.append(f"docs/motions.md の「{NAMED}」の「{t}」が、用語辞書の「定義済み」にない")

    # 2. コードでの名前が、コードにあるか
    files = {}

    def text_of(name):
        if name not in files:
            files[name] = read(os.path.join(src, name))
        return files[name]

    def look(names, where_files, row):
        texts = []
        for f in where_files:
            text = text_of(f)
            if text is None:
                errors.append(f"docs/motions.md の「{row}」の場所「{f}」が {src} にない")
            else:
                texts.append(text)
        if not texts:
            return
        for tok in tokens(names):
            if not any(tok in text for text in texts):
                errors.append(f"docs/motions.md の「{row}」のコードでの名前「{tok}」が、{'・'.join(where_files)} にない。コードに合わせて直す")

    for t, cells in named.items():
        if len(cells) < 4:
            errors.append(f"docs/motions.md の「{t}」の列が足りない（動きの名前・コードでの名前・場所・見かた）")
            continue
        where = [n for n in spans(cells[2]) if FILE.match(n)]
        if not where:
            errors.append(f"docs/motions.md の「{t}」の「場所」に、ファイルの名前（` で囲む）がない")
            continue
        look([n for n in spans(cells[1]) if not FILE.match(n)], where, t)
    for table in OTHER_TABLES:
        for t, (_, cells) in sections.get(table, {}).items():
            code = cells[-1] if table == "今ある名前で書くもの" else cells[0]
            look([n for n in spans(code) if not FILE.match(n)], CODE_FILES, t)

    # 3. コードにある動きが、もれなく書いてあるか
    messages, character = text_of("messages.ts"), text_of("character.ts")
    if messages is None or character is None:
        errors.append(f"{src} の messages.ts か character.ts が読めない")
    else:
        written = set(tokens(spans(motions_text)))
        for kind, names in code_names(messages, character).items():
            if not names:
                errors.append(f"コードから「{kind}」を読み取れなかった。コードの形が変わったなら tools/glossary-check/code_map.py を直す")
                continue
            for name in names:
                token = name if kind.startswith("体への指示") else f'"{name}"'
                if token not in written:
                    errors.append(
                        f"コードの{kind}に `{name}` があるのに、docs/motions.md に書いていない。"
                        "名前の付いた動きなら「名前のある動き」、今ある名前で書けるなら「今ある名前で書くもの」、"
                        "動きでなければ「動きではない指示」、まだ名前がなければ「名前のない動き」に足す"
                    )

    # 4・5. メニューの表示。「動きを見る」の項目は、動きの一覧（app/src/motions.json）から作られる
    tray = read(os.path.join(app_dir, "src-tauri", "src", "tray.rs"))
    if tray is None:
        errors.append(f"{app_dir}/src-tauri/src/tray.rs が読めない")
        return errors
    entries = registry(os.path.join(src, REGISTRY), errors)
    if entries is None:
        return errors
    literals = set(re.findall(r'"((?:[^"\\]|\\.)*)"', tray))
    literals |= {menu_label(e) for e in entries}
    rows = [(t, cells[3]) for t, cells in named.items() if len(cells) >= 4]
    rows += [(t, t) for t in sections.get("今ある名前で書くもの", {})]
    for t, cell in rows:
        for label in LABEL.findall(cell):
            if label not in literals:
                errors.append(
                    f"docs/motions.md の「{t}」に書いたメニューの項目「{label}」が、タスクトレイのメニュー（tray.rs と app/src/{REGISTRY}）にない"
                )
    for t, cells in named.items():
        if len(cells) < 4:
            continue
        bare = t[len("ani_"):]
        for chain in CHAIN.findall(cells[3]):
            label = LABEL.findall(chain)[-1]
            if bare not in label:
                errors.append(
                    f"「{MENU}」の項目「{label}」に、動きの名前「{bare}」が入っていない。メニューの表示は、動きの名前から ani_ を取ったものと同じにする（{t}）"
                )
    for e in entries:
        ani = e.get("ani")
        if ani and ani[len("ani_"):] not in e["label"]:
            errors.append(
                f"動きの一覧（app/src/{REGISTRY}）の「{e['label']}」に、動きの名前「{ani[len('ani_'):]}」が入っていない。"
                f"メニューの表示は、動きの名前から ani_ を取ったものと同じにする（{ani}）"
            )

    # 6. 「定義済み」の ani_ が、すべて設定の画面とタスクトレイから動かせるか（動きの一覧にあるか）
    listed = {e["ani"] for e in entries if e.get("ani")}
    for t in sorted(defined - listed):
        errors.append(
            f"用語辞書の「定義済み」の「{t}」が、動きの一覧（app/src/{REGISTRY}）にない。"
            "設定の画面とタスクトレイから動かせるように、\"ani\" にこの名前を書いた項目を足す（足し方は docs/motions.md の「動きを足すとき」）"
        )
    for t in sorted(listed - defined):
        errors.append(f"動きの一覧（app/src/{REGISTRY}）の「{t}」が、用語辞書の「定義済み」にない")

    # 7. 一覧の項目を選んだときにすることが、tray.rs の play_motion にあるか
    play = re.search(r"pub fn play_motion\(.*?\n\}\n", tray, re.S)
    handled = set(re.findall(r'^\s*"([\w-]+)"\s*=>', play.group(0), re.M)) if play else set()
    idle_acts = set((code_names(messages or "", character or "").get("待機の動き（IdleAct）") or [])) | {"skip"}
    if not handled:
        errors.append("tray.rs の play_motion から、選べる項目を読み取れなかった。コードの形が変わったなら tools/glossary-check/code_map.py を直す")
    for e in entries:
        item = e["id"]
        ok = item[len("idle-"):] in idle_acts if item.startswith("idle-") else item in handled
        if handled and not ok:
            errors.append(
                f"動きの一覧（app/src/{REGISTRY}）の「{item}」を選んでも、何も起きない。"
                "tray.rs の play_motion に、この id のときにすることを足す"
            )

    # 8. 「定義済み」の ani_ が、足もとの札（いま動いているアニメーションの名前）に出るか
    label_code = "".join(text_of(f) or "" for f in LABEL_FILES)
    for t in sorted(defined):
        if f'"{t}"' not in label_code:
            errors.append(
                f"用語辞書の「定義済み」の「{t}」が、足もとの札に出る名前（{'・'.join(LABEL_FILES)}）にない。"
                "その動きをしているあいだ、この名前が出るようにする（actor.ts の motionNames）"
            )
    return errors


def main():
    glossary = Path(sys.argv[1]).read_text(encoding="utf-8")
    motions = Path(sys.argv[2]).read_text(encoding="utf-8")
    errors = check(glossary, motions, sys.argv[3])
    for e in errors:
        print(f"::error file=docs/motions.md::{e}")
    if errors:
        sys.exit(1)
    print("動きとコードの対応のチェック：問題なし")


if __name__ == "__main__":
    main()
