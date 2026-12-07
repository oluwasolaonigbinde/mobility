"""Size budget for the always-read agent docs (REQ-360, item 7i).

- root AGENTS.md is at most 60 lines;
- docs/architecture.md is at most 60 KB;
- docs/architecture.md has no ``## Amendment ...``, ``... amendments`` or
  changelog heading; ``Amendment rule`` itself is allowed (D186: the
  architecture is edited in place; history is git and the decisions log).
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

AGENTS_MAX_LINES = 60
ARCHITECTURE_MAX_BYTES = 60 * 1024
# "## Amendment / changelog 1.175", "## 34. Doc changelog", "## ... amendments (date)".
# A heading naming the rule itself ("### Amendment rule") is allowed.
FORBIDDEN_HEADING = re.compile(
    r"^#{1,6}\s+(?:[\d.]+\s*)?"
    r"(?:amendment\b(?!\s+rule\b)|.*\bamendments\b|.*\bchange\s*log\b)",
    re.IGNORECASE,
)


def check(repo: Path) -> list[str]:
    errors = []
    agents = (repo / "AGENTS.md").read_text(encoding="utf-8")
    lines = len(agents.splitlines())
    if lines > AGENTS_MAX_LINES:
        errors.append(f"AGENTS.md has {lines} lines; the budget is {AGENTS_MAX_LINES}")
    architecture = repo / "docs/architecture.md"
    size = architecture.stat().st_size
    if size > ARCHITECTURE_MAX_BYTES:
        errors.append(f"docs/architecture.md is {size} bytes; the budget is "
                      f"{ARCHITECTURE_MAX_BYTES}")
    for number, line in enumerate(architecture.read_text(encoding="utf-8").splitlines(), 1):
        if FORBIDDEN_HEADING.match(line):
            errors.append(f"docs/architecture.md:{number}: amendment/changelog heading "
                          f"{line.strip()!r}; edit the rule in place (D186)")
    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path("."))
    args = parser.parse_args(argv)
    errors = check(args.repo)
    for error in errors:
        print(error, file=sys.stderr)
    if errors:
        return 1
    print("doc size budget OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
