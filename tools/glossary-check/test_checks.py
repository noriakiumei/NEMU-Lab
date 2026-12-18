"""tools/glossary-check のテスト。チェックがまちがって止めたり、見のがしたりしないかを確かめる。

使い方: python3 -m unittest discover -s tools/glossary-check -p "test_*.py"
"""
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import check  # noqa: E402
import code_map  # noqa: E402
import issues  # noqa: E402
import repo  # noqa: E402
import terms  # noqa: E402
from glossary import Glossary, parse  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SRC = "[記録](https://example.com/1)"

GLOSSARY = f"""# 用語辞書

## 定義済み

| 用語 | 意味・使い方 | 出どころ |
| --- | --- | --- |
| ウィンドウ | アプリの表示領域。 | {SRC} |
| タスクトレイ | 画面右下のアイコンが並ぶ場所。 | {SRC} |
| NEMU. | キャラクターとアプリの名前。 | {SRC} |
| ani_ | 単体のアニメーションの名前の頭に付ける（例：ani_歩く）。 | {SRC} |
| ani_歩く | 歩く動き。 | {SRC} |
| ani_ジャンプ | その場でジャンプする動き。 | {SRC} |
| ani_クリック | クリックしているように見せる動き。 | {SRC} |
| ani_のび | 体をのばす動き。 | {SRC} |
| ani_大ジャンプで押す | 大きく跳んで押す。 | {SRC} |
| ani_退場 | 終了のときに消える動き。 | {SRC} |

## 未定義

| 用語 | 資料での使われ方 | 出どころ |
| --- | --- | --- |
| ani_おじぎ | PR で使われている。 | {SRC} |

## 使わない

| 使わない表記 | 使う表記 | 出どころ |
| --- | --- | --- |
| 窓 | ウィンドウ | {SRC} |
| 用語集 | 用語辞書 | {SRC} |
| トレイ | タスクトレイ | {SRC} |
| NEMU | NEMU. | {SRC} |
| ポチ | ani_クリック | {SRC} |
| ani_ポチ | ani_クリック | {SRC} |
| ani_大ジャンプ | ani_大ジャンプで押す | {SRC} |
| ani_押す | 名前を並べて書く（例：ani_歩く → ani_クリック） | {SRC} |
"""


def found(text, glossary=GLOSSARY):
    return [(f["term"], f["kind"]) for f in terms.find(text, Glossary(glossary))]


class ParseTest(unittest.TestCase):
    def test_sections_without_headers(self):
        sections, _ = parse(GLOSSARY)
        self.assertIn("ani_歩く", sections["定義済み"])
        self.assertNotIn("用語", sections["定義済み"])
        self.assertNotIn("使わない表記", sections["使わない"])
        self.assertEqual(sections["使わない"]["窓"][1][1], "ウィンドウ")

    def test_empty_table(self):
        sections, _ = parse("## 未定義\n\n| 用語 | 使われ方 | 出どころ |\n| --- | --- | --- |\n\n## 使わない\n")
        self.assertEqual(sections["未定義"], {})


class AniNameTest(unittest.TestCase):
    def test_defined_names_pass(self):
        self.assertEqual(found("ani_歩く → ani_ジャンプ（下へ）のあと、ani_クリックする。ani_大ジャンプで押すとき"), [])

    def test_prefix_alone_is_not_a_name(self):
        self.assertEqual(found("ani_ の名前は人が決める。`ani_` を付ける。ani_names.py、tools/ani_x、ani_◯◯"), [])

    def test_unknown_name(self):
        self.assertEqual(found("ここで ani_ダンス を出す"), [("ani_ダンス", "unknown")])

    def test_pending_name_only_in_code_span(self):
        self.assertEqual(found("ani_おじぎ を足す"), [("ani_おじぎ", "pending")])
        self.assertEqual(found("`ani_おじぎ` を「未定義」に足した"), [])

    def test_banned_name_only_in_code_span(self):
        self.assertEqual(found("ani_ポチ を直す"), [("ani_ポチ", "banned")])
        self.assertEqual(found("`ani_ポチ` を `ani_クリック` に変えた"), [])
        self.assertEqual(found("```\nani_ポチ\n```"), [])

    def test_old_name_inside_new_name(self):
        self.assertEqual(found("ani_大ジャンプで押す"), [])
        self.assertEqual(found("ani_大ジャンプでも届かない"), [("ani_大ジャンプ", "banned")])

    def test_name_joined_with_same_kind_of_letters(self):
        self.assertEqual(found("ani_ジャンプ台"), [("ani_ジャンプ台", "joined")])
        self.assertEqual(found("ani_退場後に"), [("ani_退場後に", "joined")])
        self.assertEqual(found("ani_退場 のあとに、ani_ジャンプの高さ"), [])

    def test_unknown_name_is_reported_even_in_code_span(self):
        self.assertEqual(found("`ani_ダンス` を作りたい"), [("ani_ダンス", "unknown_code")])

    def test_quotes_and_comments_are_not_checked(self):
        self.assertEqual(found("> アニメーションをani_に置換\n> ani_ダンスがほしい"), [])
        self.assertEqual(found("<!-- ani_ダンス 窓 -->"), [])

    def test_urls_are_not_checked(self):
        self.assertEqual(found("https://example.com/ani_ダンス/窓 と [リンク](docs/窓.md)"), [])

    def test_message_cannot_mention_users(self):
        for f in terms.find("ani_あ@someone と ani_い#12", Glossary(GLOSSARY)):
            self.assertNotIn("@", f["message"].replace("ani_", ""))
            self.assertNotIn("#", f["message"])


class BannedWordTest(unittest.TestCase):
    def test_banned_word(self):
        self.assertEqual(found("窓を透明にする。用語集を読む"), [("窓", "banned"), ("用語集", "banned")])

    def test_word_itself_in_code_span_or_quote(self):
        self.assertEqual(found("`窓` ではなく `ウィンドウ` と書く\n> 用語集を直して"), [])

    def test_corner_brackets_do_not_hide_a_word(self):
        self.assertEqual(found("「窓」を透明にする"), [("窓", "banned")])

    def test_single_kanji_inside_another_word(self):
        self.assertEqual(found("窓口に聞く。同窓会"), [])

    def test_katakana_inside_another_word(self):
        self.assertEqual(found("ポチポチ押す。ポチッと。トレインに乗る。ポートレイト"), [])
        self.assertEqual(found("ポチの動き。ポチ（クリック）"), [("ポチ", "banned"), ("ポチ", "banned")])

    def test_inside_a_longer_term(self):
        self.assertEqual(found("タスクトレイのメニュー。NEMU. を終了。NEMU.の土台"), [])
        self.assertEqual(found("トレイのメニュー"), [("トレイ", "banned")])

    def test_ascii_word_edges(self):
        self.assertEqual(found("NEMU-pr12-setup.exe と mcp__NEMU__inbox と NEMU_URL"), [])
        self.assertEqual(found("NEMU の README"), [("NEMU", "banned")])

    def test_banned_word_inside_banned_name_is_reported_once(self):
        self.assertEqual(found("ani_ポチ"), [("ani_ポチ", "banned")])

    def test_line_numbers(self):
        self.assertEqual([f["line"] for f in terms.find("a\n窓\n\nani_ダンス", Glossary(GLOSSARY))], [2, 4])

    def test_problems_lists_each_word_once(self):
        self.assertEqual(len(terms.problems("窓と窓と窓", GLOSSARY)), 1)


def glossary_with(defined="", banned=""):
    return GLOSSARY.replace("\n## 未定義", defined + "\n## 未定義") + banned


class GlossaryChangeTest(unittest.TestCase):
    def test_no_change(self):
        self.assertEqual(check.check(GLOSSARY, GLOSSARY), [])
        self.assertEqual(check.consistency(GLOSSARY), [])

    def test_added_row_needs_source(self):
        after = glossary_with("| ani_はねる | はねる動き。 | 誰かが言った |\n")
        self.assertEqual(len(check.check(GLOSSARY, after)), 1)
        after = glossary_with(f"| ani_はねる | はねる動き。 | {SRC} |\n")
        self.assertEqual(check.check(GLOSSARY, after), [])

    def test_changed_meaning_needs_note(self):
        after = GLOSSARY.replace("| ani_歩く | 歩く動き。 |", "| ani_歩く | 歩いて移動する動き。 |")
        self.assertEqual(len(check.check(GLOSSARY, after)), 1)
        after = after.replace(f"歩いて移動する動き。 | {SRC} |", f"歩いて移動する動き。 | {SRC}。変更：12月8日、誰が、前の定義 |")
        self.assertEqual(check.check(GLOSSARY, after), [])

    def test_second_change_of_meaning_needs_another_note(self):
        once = GLOSSARY.replace(f"| ani_歩く | 歩く動き。 | {SRC} |", f"| ani_歩く | 歩いて移動する動き。 | {SRC}。変更：12月8日、誰が、前の定義 |")
        twice = once.replace("歩いて移動する動き。", "歩いて、横へ移動する動き。")
        self.assertEqual(len(check.check(once, twice)), 1)
        twice = twice.replace("前の定義 |", "前の定義。変更：12月9日、誰が、前の定義 |")
        self.assertEqual(check.check(once, twice), [])

    def test_deleted_row(self):
        after = GLOSSARY.replace(f"| ani_のび | 体をのばす動き。 | {SRC} |\n", "")
        self.assertEqual(len(check.check(GLOSSARY, after)), 1)
        after = GLOSSARY.replace(f"| 用語集 | 用語辞書 | {SRC} |\n", "")
        self.assertEqual(len(check.check(GLOSSARY, after)), 1)

    def test_rename_of_motion_must_ban_old_name(self):
        renamed = GLOSSARY.replace("| ani_のび | 体をのばす動き。 |", "| ani_せのび | 体をのばす動き。 |")
        self.assertEqual(len(check.check(GLOSSARY, renamed)), 1)
        self.assertEqual(check.check(GLOSSARY, renamed + f"| ani_のび | ani_せのび | {SRC} |\n"), [])

    def test_rename_with_changed_meaning_needs_note(self):
        renamed = GLOSSARY.replace("| ani_のび | 体をのばす動き。 |", "| ani_せのび | 背すじをのばす動き。 |")
        renamed += f"| ani_のび | ani_せのび | {SRC} |\n"
        self.assertEqual(len(check.check(GLOSSARY, renamed)), 1)
        noted = renamed.replace(f"背すじをのばす動き。 | {SRC} |", f"背すじをのばす動き。 | {SRC}。変更：前の定義 |")
        self.assertEqual(check.check(GLOSSARY, noted), [])

    def test_rename_of_plain_word_with_same_meaning(self):
        renamed = GLOSSARY.replace("| タスクトレイ | 画面右下", "| NEMU.のタスクトレイ | 画面右下")
        self.assertEqual(check.check(GLOSSARY, renamed), [])

    def test_moved_to_banned_without_new_name(self):
        after = GLOSSARY.replace(f"| ani_のび | 体をのばす動き。 | {SRC} |\n", "") + f"| ani_のび | 使わない | {SRC} |\n"
        self.assertEqual(check.check(GLOSSARY, after), [])

    def test_pending_rows_are_free(self):
        after = GLOSSARY.replace(f"| ani_おじぎ | PR で使われている。 | {SRC} |\n", "| なにか | どこかで使われている。 | なし |\n")
        self.assertEqual(check.check(GLOSSARY, after), [])

    def test_same_term_in_two_sections(self):
        after = GLOSSARY + f"| ani_歩く | ani_ジャンプ | {SRC} |\n"
        self.assertTrue(any("両方" in e for e in check.consistency(after)))

    def test_stale_name_inside_a_definition(self):
        after = GLOSSARY.replace("（例：ani_歩く）", "（例：ani_歩く、ani_ポチ）")
        self.assertEqual(len(check.consistency(after)), 1)
        after = GLOSSARY.replace("| 用語集 | 用語辞書 |", "| 用語集 | 窓の用語辞書 |")
        self.assertEqual(len(check.consistency(after)), 1)


class RepoTest(unittest.TestCase):
    def test_which_files(self):
        self.assertTrue(repo.wanted("docs/setup.md"))
        self.assertTrue(repo.wanted("app/README.md"))
        self.assertTrue(repo.wanted("app/src/actor.ts"))
        self.assertTrue(repo.wanted(".github/ISSUE_TEMPLATE/feature.yml"))
        self.assertFalse(repo.wanted("README.md"))
        self.assertFalse(repo.wanted("docs/glossary.md"))
        self.assertFalse(repo.wanted("tools/glossary-check/terms.py"))
        self.assertFalse(repo.wanted("app/package-lock.json"))
        self.assertFalse(repo.wanted("app/public/models/nemu.vrm"))

    def test_added_lines(self):
        diff = (
            "diff --git a/docs/a.md b/docs/a.md\n--- a/docs/a.md\n+++ b/docs/a.md\n"
            "@@ -3,0 +4,2 @@\n+x\n+y\n@@ -10 +12 @@\n-old\n+new\n@@ -20,2 +21,0 @@\n-gone\n-gone\n"
            "diff --git a/b.md b/b.md\n--- a/b.md\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n"
        )
        self.assertEqual(repo.added_lines(diff), {"docs/a.md": {4, 5, 12}})

    def test_scan(self):
        files = {"a.md": "窓\n\nani_ダンス と 窓", "b.ts": "// ani_歩く", "c.bin": None}
        got = repo.scan(files, Glossary(GLOSSARY), files.get)
        self.assertEqual([(p, line) for p, line, _ in got], [("a.md", 1), ("a.md", 3), ("a.md", 3)])


def issue(body, title="タイトル", labels=(), pr=False):
    data = {"number": 1, "title": title, "body": body, "labels": [{"name": n} for n in labels]}
    if pr:
        data["pull_request"] = {}
    return data


def comment(body, login=issues.BOT, comment_id=7):
    return {"id": comment_id, "body": body, "user": {"login": login}}


class FakeApi:
    repo = "o/r"

    def __init__(self, comments):
        self.comments, self.calls = comments, []

    def pages(self, path):
        return self.comments

    def call(self, method, path, body=None):
        self.calls.append((method, path, body))


class IssueTest(unittest.TestCase):
    def decide(self, *args):
        return issues.decide(*args, GLOSSARY, "o/r")[0]

    def test_clean_issue_gets_no_comment(self):
        self.assertEqual(self.decide(issue("ani_歩く を直す"), []), "none")

    def test_first_comment(self):
        action, body, _ = issues.decide(issue("窓を直す"), [], GLOSSARY, "o/r")
        self.assertEqual(action, "post")
        self.assertTrue(body.startswith(issues.MARK))
        self.assertIn("ウィンドウ", body)

    def test_title_is_checked(self):
        self.assertEqual(self.decide(issue("本文", title="ani_ポチ を直す"), []), "post")

    def test_same_problems_do_not_write_again(self):
        _, body, _ = issues.decide(issue("窓を直す"), [], GLOSSARY, "o/r")
        self.assertEqual(self.decide(issue("窓を直す"), [comment(body)]), "none")

    def test_changed_problems_update_the_comment(self):
        _, body, _ = issues.decide(issue("窓を直す"), [], GLOSSARY, "o/r")
        self.assertEqual(self.decide(issue("用語集を直す"), [comment(body)]), "update")

    def test_fixed(self):
        _, body, _ = issues.decide(issue("窓を直す"), [], GLOSSARY, "o/r")
        action, text, comment_id = issues.decide(issue("ウィンドウを直す"), [comment(body)], GLOSSARY, "o/r")
        self.assertEqual((action, text, comment_id), ("update", issues.FIXED, 7))
        self.assertEqual(self.decide(issue("ウィンドウを直す"), [comment(issues.FIXED)]), "none")

    def test_broken_again_after_fixed_posts_a_new_comment(self):
        self.assertEqual(self.decide(issue("窓を直す"), [comment(issues.FIXED)]), "repost")

    def test_other_people_cannot_take_over_the_marker(self):
        fake = comment(issues.MARK + "\nなりすまし", login="someone")
        self.assertEqual(self.decide(issue("窓を直す"), [fake]), "post")
        self.assertEqual(self.decide(issue("ウィンドウを直す"), [fake]), "none")

    def test_term_label_and_pull_requests_are_skipped(self):
        self.assertEqual(self.decide(issue("窓を直す", labels=["用語"]), []), "none")
        self.assertEqual(self.decide(issue("窓を直す", pr=True), []), "none")
        _, body, _ = issues.decide(issue("窓を直す"), [], GLOSSARY, "o/r")
        self.assertEqual(issues.decide(issue("窓を直す", labels=["用語"]), [comment(body)], GLOSSARY, "o/r")[1], issues.EXEMPT)

    def test_handle_writes_through_the_api(self):
        api = FakeApi([])
        issues.handle(api, issue("窓を直す"), GLOSSARY, False, log=lambda _: None)
        self.assertEqual([(m, p) for m, p, _ in api.calls], [("POST", "issues/1/comments")])
        api = FakeApi([comment(issues.FIXED)])
        issues.handle(api, issue("窓を直す"), GLOSSARY, False, log=lambda _: None)
        self.assertEqual([(m, p) for m, p, _ in api.calls], [("DELETE", "issues/comments/7"), ("POST", "issues/1/comments")])
        api = FakeApi([])
        issues.handle(api, issue("窓を直す"), GLOSSARY, True, log=lambda _: None)
        self.assertEqual(api.calls, [])


class RealFilesTest(unittest.TestCase):
    """リポジトリの本物のファイルで確かめる。"""

    def read(self, *parts):
        return Path(ROOT, *parts).read_text(encoding="utf-8")

    def test_glossary_is_consistent(self):
        self.assertEqual(check.consistency(self.read("docs", "glossary.md")), [])

    def test_motions_match_glossary_code_and_menu(self):
        errors = code_map.check(self.read("docs", "glossary.md"), self.read("docs", "motions.md"), os.path.join(ROOT, "app"))
        self.assertEqual(errors, [])

    def test_missing_motion_is_found(self):
        motions = "\n".join(line for line in self.read("docs", "motions.md").splitlines() if not line.startswith(("| ani_歩く ", "| ani_ゆっくり歩く ")))
        errors = code_map.check(self.read("docs", "glossary.md"), motions, os.path.join(ROOT, "app"))
        self.assertTrue(any("ani_歩く" in e and "名前のある動き" in e for e in errors))
        self.assertTrue(any("walkTo" in e for e in errors))

    def test_wrong_code_name_and_menu_label_are_found(self):
        motions = self.read("docs", "motions.md")
        app = os.path.join(ROOT, "app")
        glossary = self.read("docs", "glossary.md")
        errors = code_map.check(glossary, motions.replace("| ani_ジャンプ | `jump` |", "| ani_ジャンプ | `jumpUp` |"), app)
        self.assertTrue(any("jumpUp" in e for e in errors))
        errors = code_map.check(glossary, motions.replace("「動きを見る」→「クリック」", "「動きを見る」→「ポチ（クリック）」"), app)
        self.assertTrue(any("tray.rs" in e for e in errors))
        errors = code_map.check(glossary, motions.replace("「動きを見る」→「クリック」", "「動きを見る」→「歩く」"), app)
        self.assertTrue(any("動きの名前「クリック」が入っていない" in e for e in errors))


class RegistryTest(unittest.TestCase):
    """動きの一覧（app/src/motions.json）と、UI から動かせるか・足もとの札に名前が出るかのチェック。本物のファイルの写しを変えて確かめる。"""

    # 動きの一覧・コード（app/src の .ts を全部）・タスクトレイのメニューを写す。docs/motions.md の「場所」に新しいファイルを書いても、
    # ここを直さなくてよい（ファイルを 1 つずつ並べていたときは、動きを足すたびに、このテストが落ちた）
    COPY = ("src/motions.json", "src-tauri/src/tray.rs")

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.app = Path(self.tmp.name)
        src = Path(ROOT, "app", "src")
        files = list(self.COPY) + [str(Path("src", f.relative_to(src)).as_posix()) for f in src.rglob("*.ts")]
        for f in files:
            (self.app / f).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(Path(ROOT, "app", f), self.app / f)
        self.glossary = Path(ROOT, "docs", "glossary.md").read_text(encoding="utf-8")
        self.motions = Path(ROOT, "docs", "motions.md").read_text(encoding="utf-8")

    def errors(self):
        return code_map.check(self.glossary, self.motions, str(self.app))

    def edit(self, name, change):
        path = self.app / name
        path.write_text(change(path.read_text(encoding="utf-8")), encoding="utf-8")

    def entries(self, change):
        self.edit("src/motions.json", lambda text: json.dumps(change(json.loads(text)), ensure_ascii=False))

    def test_copy_passes(self):
        self.assertEqual(self.errors(), [])

    def test_defined_motion_missing_from_the_list(self):
        self.entries(lambda es: [e for e in es if e.get("ani") != "ani_はねる"])
        self.assertTrue(any("ani_はねる" in e and "動きの一覧" in e and "動かせる" in e for e in self.errors()))

    def test_listed_item_that_does_nothing(self):
        self.entries(lambda es: es + [{"id": "motion-new", "group": "motion", "label": "あたらしい", "symbol": "?"}])
        self.assertTrue(any("motion-new" in e and "play_motion" in e for e in self.errors()))
        self.entries(lambda es: es[:-1] + [{"id": "idle-unknown", "group": "idle", "label": "あたらしい", "symbol": "?"}])
        self.assertTrue(any("idle-unknown" in e and "play_motion" in e for e in self.errors()))

    def test_label_must_hold_the_motion_name(self):
        self.entries(lambda es: [dict(e, label="ぴょん") if e["id"] == "motion-hop" else e for e in es])
        self.assertTrue(any("動きの名前「はねる」が入っていない" in e for e in self.errors()))

    def test_unknown_name_group_and_same_id(self):
        self.entries(lambda es: es + [dict(es[0], ani="ani_でたらめ", group="other")])
        errors = self.errors()
        self.assertTrue(any("ani_でたらめ" in e and "定義済み" in e for e in errors))
        self.assertTrue(any("group「other」" in e for e in errors))
        self.assertTrue(any("同じ id" in e for e in errors))

    def test_motion_without_a_name_on_the_label(self):
        self.edit("src/actor.ts", lambda text: text.replace('"ani_はねる"', '"hop"'))
        self.assertTrue(any("ani_はねる" in e and "足もとの札" in e for e in self.errors()))

    def test_broken_list(self):
        self.edit("src/motions.json", lambda text: text[:-3])
        self.assertTrue(any("読めない" in e for e in self.errors()))


if __name__ == "__main__":
    unittest.main()
