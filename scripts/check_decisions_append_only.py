"""Check that decisions-log Part 1 is append-only (REQ-360, item 7c).

Every Part 1 row present at the base revision must still be present, byte for
byte and in the same order, at the start of HEAD's Part 1 rows; new D ids must
be unique.

The base revision comes from the CI event (passed as environment data):
- pull_request: ``git merge-base $PR_BASE_SHA HEAD``;
- push: ``$PUSH_BEFORE`` (an all-zero SHA, a new branch, skips the check).
``--base <rev>`` overrides both.
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

LOG = "docs/decisions-log.md"
ROW_ID = re.compile(r"\|\s*(D\d+[a-z]?)\s*\|")


class CheckError(Exception):
    pass


def part1_rows(text: str) -> list[str]:
    """The D rows between the Part 1 heading and the next level-2 heading."""
    rows: list[str] = []
    inside = False
    for line in text.splitlines():
        if line.startswith("## "):
            if inside:
                break
            inside = line.startswith("## Part 1")
        elif inside and ROW_ID.match(line):
            rows.append(line)
    return rows


def _git(repo: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(repo), *args], capture_output=True, text=True, check=False
    )
    if result.returncode:
        raise CheckError(f"git {' '.join(args)} failed: {result.stderr.strip()}")
    return result.stdout


def base_revision(repo: Path, env: dict[str, str]) -> str | None:
    event = env.get("GITHUB_EVENT_NAME", "")
    if event == "pull_request":
        base = env.get("PR_BASE_SHA", "")
        if not base:
            raise CheckError("pull_request event without PR_BASE_SHA")
        return _git(repo, "merge-base", base, "HEAD").strip()
    if event == "push":
        before = env.get("PUSH_BEFORE", "")
        if not before or set(before) == {"0"}:
            return None
        return before
    raise CheckError(f"unsupported event {event!r}; pass --base")


def check(repo: Path, base: str) -> list[str]:
    # An unknown or invalid base fails with git's error; a valid base without
    # the log (it did not exist yet) passes.
    commit = _git(repo, "rev-parse", "--verify", "--end-of-options", f"{base}^{{commit}}").strip()
    if _git(repo, "ls-tree", "--name-only", commit, "--", LOG).strip() != LOG:
        return []
    old_text = _git(repo, "show", f"{commit}:{LOG}")
    old = part1_rows(old_text)
    new = part1_rows((repo / LOG).read_text(encoding="utf-8"))
    errors = []
    for index, row in enumerate(old):
        row_id = ROW_ID.match(row)[1]  # type: ignore[index]
        if index >= len(new) or new[index] != row:
            errors.append(f"{LOG}: Part 1 row {row_id} was changed, moved or removed")
    seen: set[str] = set()
    for row in new:
        row_id = ROW_ID.match(row)[1]  # type: ignore[index]
        if row_id in seen:
            errors.append(f"{LOG}: duplicate Part 1 id {row_id}")
        seen.add(row_id)
    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path("."))
    parser.add_argument("--base")
    args = parser.parse_args(argv)
    try:
        base = args.base or base_revision(args.repo, dict(os.environ))
        if base is None:
            print("decisions-log append-only: no base (new branch push), skipped")
            return 0
        errors = check(args.repo, base)
    except CheckError as error:
        print(f"decisions-log append-only: {error}", file=sys.stderr)
        return 1
    for error in errors:
        print(error, file=sys.stderr)
    if errors:
        return 1
    print(f"decisions-log Part 1 append-only against {base} OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
