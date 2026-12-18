"""Issue のタイトルと本文が用語辞書に従っているかを見て、ずれがあれば Issue にコメントする。見ることは terms.py と同じ。

- Issue は PR のように落とせないので、コメントで知らせる。コメントは Issue ごとに1件だけにする。
  直ったら同じコメントを「直りました」に書きかえる。直ったあとでまたずれたら、古いコメントを消して新しく書く（気づけるように）。
- 「用語」ラベルの Issue（言葉の意味を決めるための Issue）と、PR は見ない。
- --all は、開いている Issue を全部見る。用語辞書が main で変わったとき（名前を変えた、「使わない」に足した）に使う。
- --dry-run を付けると、GitHub には書かずに、することだけを出す。

使い方: python3 issues.py <docs/glossary.md> --repo <owner/name> (--number <番号> | --all) [--dry-run]
GitHub には gh コマンドでつなぐ（GH_TOKEN が要る）。
"""
import json
import subprocess
import sys
from pathlib import Path

from terms import problems

MARK = "<!-- glossary-check -->"
BOT = "github-actions[bot]"
SKIP_LABEL = "用語"
FIXED = f"{MARK}\n用語辞書のチェック：直りました。"
EXEMPT = f"{MARK}\n用語辞書のチェック：「{SKIP_LABEL}」ラベルの Issue なので、見ません。"


class Api:
    """GitHub の REST API（gh コマンド）。"""

    def __init__(self, repo):
        self.repo = repo

    def call(self, method, path, body=None):
        args = ["gh", "api", "-X", method, f"repos/{self.repo}/{path}"]
        data = None
        if body is not None:
            args += ["--input", "-"]
            data = json.dumps({"body": body}).encode("utf-8")
        out = subprocess.run(args, input=data, check=True, capture_output=True).stdout
        return json.loads(out) if out.strip() else None

    def pages(self, path):
        items, page = [], 1
        while True:
            got = self.call("GET", f"{path}{'&' if '?' in path else '?'}per_page=100&page={page}")
            items += got
            if len(got) < 100:
                return items
            page += 1


def render(found, repo):
    lines = [
        MARK,
        f"用語辞書（[`docs/glossary.md`](https://github.com/{repo}/blob/main/docs/glossary.md)）とずれているところがあります。"
        "タイトルか本文を直してください。直すと、このコメントが「直りました」に変わります。",
        "",
    ]
    return "\n".join(lines + [f"- {p}" for p in found])


def decide(issue, comments, glossary_text, repo):
    """することを (何をするか, 書く文, 今あるコメントの id) で返す。何をするか：none・post・update・repost。"""
    if "pull_request" in issue:
        return "none", None, None
    mine = next(
        (c for c in comments if c.get("user", {}).get("login") == BOT and (c.get("body") or "").startswith(MARK)), None
    )
    current = mine["body"].strip() if mine else None
    comment_id = mine["id"] if mine else None
    if SKIP_LABEL in [label["name"] for label in issue.get("labels", [])]:
        if mine and current not in (FIXED, EXEMPT):
            return "update", EXEMPT, comment_id
        return "none", None, comment_id
    found = problems(f"{issue.get('title') or ''}\n\n{issue.get('body') or ''}", glossary_text)
    if not found:
        if mine and current not in (FIXED, EXEMPT):
            return "update", FIXED, comment_id
        return "none", None, comment_id
    body = render(found, repo)
    if not mine:
        return "post", body, None
    if current == body.strip():
        return "none", None, comment_id
    if current in (FIXED, EXEMPT):
        return "repost", body, comment_id
    return "update", body, comment_id


def handle(api, issue, glossary_text, dry_run, log=print):
    number = issue["number"]
    if "pull_request" in issue:
        return "none"
    action, body, comment_id = decide(issue, api.pages(f"issues/{number}/comments"), glossary_text, api.repo)
    if action == "none":
        return action
    log(f"#{number} {issue.get('title')}: {action}")
    if dry_run:
        log("    " + (body or "").replace("\n", "\n    "))
        return action
    if action == "repost":
        api.call("DELETE", f"issues/comments/{comment_id}")
    if action in ("post", "repost"):
        api.call("POST", f"issues/{number}/comments", body)
    else:
        api.call("PATCH", f"issues/comments/{comment_id}", body)
    return action


def main():
    args = sys.argv[1:]
    glossary_text = Path(args[0]).read_text(encoding="utf-8")
    api = Api(args[args.index("--repo") + 1])
    dry_run = "--dry-run" in args
    if "--all" in args:
        # 一覧の API は PR も返すので、Issue だけにする
        issues = [i for i in api.pages("issues?state=open") if "pull_request" not in i]
    else:
        issues = [api.call("GET", f"issues/{args[args.index('--number') + 1]}")]
    done = [handle(api, issue, glossary_text, dry_run) for issue in issues]
    changed = len([a for a in done if a != "none"])
    print(f"Issue の用語辞書チェック：{len(issues)} 件を見て、{changed} 件にコメント{'する（dry-run）' if dry_run else 'した・書きかえた'}")


if __name__ == "__main__":
    main()
