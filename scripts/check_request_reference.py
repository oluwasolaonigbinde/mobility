"""PR gate: product changes must be tied to a request (REQ-360, item 7b).

A pull request that changes app/, frontend/src/, driver-app/src/ or alembic/
must either change docs/requests.md or name an existing REQ id (one with a row
in docs/requests.md at HEAD) in its title or branch name, e.g. ``REQ-355: ...``
or ``req355/staff-phone``.

Inputs are environment data, never shell-interpolated: PR_BASE_SHA, PR_TITLE,
PR_BRANCH. The changed files are ``git diff --name-only $(merge-base) HEAD``.
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

PRODUCT_PREFIXES = ("app/", "frontend/src/", "driver-app/src/", "alembic/")
REGISTER = "docs/requests.md"
NAMED_REQ = re.compile(r"\breq[-_ ]?(\d{1,4})(?!\d)", re.IGNORECASE)
ROW = re.compile(r"^\|\s*REQ-(\d+)\s*\|", re.MULTILINE)


class CheckError(Exception):
    pass


def _git(repo: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(repo), *args], capture_output=True, text=True, check=False
    )
    if result.returncode:
        raise CheckError(f"git {' '.join(args)} failed: {result.stderr.strip()}")
    return result.stdout


def changed_files(repo: Path, base_sha: str) -> list[str]:
    merge_base = _git(repo, "merge-base", base_sha, "HEAD").strip()
    # --no-renames: a file moved out of app/ shows as a deletion under app/.
    diff = _git(repo, "diff", "--no-renames", "--name-only", merge_base, "HEAD")
    return [line for line in diff.splitlines() if line]


def named_requests(*texts: str) -> set[int]:
    return {int(number) for text in texts for number in NAMED_REQ.findall(text)}


def check(repo: Path, base_sha: str, title: str, branch: str) -> list[str]:
    files = changed_files(repo, base_sha)
    product = [path for path in files if path.startswith(PRODUCT_PREFIXES)]
    if not product or REGISTER in files:
        return []
    existing = {int(number) for number in
                ROW.findall((repo / REGISTER).read_text(encoding="utf-8"))}
    if named_requests(title, branch) & existing:
        return []
    return [
        f"this PR changes {len(product)} product file(s) (e.g. {product[0]}) but neither "
        f"changes {REGISTER} nor names an existing REQ id in its title or branch"
    ]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path("."))
    args = parser.parse_args(argv)
    base = os.environ.get("PR_BASE_SHA", "")
    if not base:
        print("request reference: PR_BASE_SHA is required", file=sys.stderr)
        return 1
    try:
        errors = check(args.repo, base, os.environ.get("PR_TITLE", ""),
                       os.environ.get("PR_BRANCH", ""))
    except CheckError as error:
        print(f"request reference: {error}", file=sys.stderr)
        return 1
    for error in errors:
        print(f"request reference: {error}", file=sys.stderr)
    if errors:
        return 1
    print("request reference OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
