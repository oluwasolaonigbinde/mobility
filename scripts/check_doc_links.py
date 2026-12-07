"""Doc-link lint for the docs agents act on (REQ-360, item 7d).

Checks AGENTS.md, README.md and every docs/**/*.md outside docs/archive/:
- relative Markdown links ``[text](path#anchor)`` point at an existing file,
  and an ``#anchor`` into a Markdown file names one of its headings;
- backticked ``docs/...`` paths exist.

Exempt:
- history in the record files: table rows of requests.md, client-decisions.md
  and decisions-log.md, and the dated lines under a ``**History:**`` label in
  client-decisions.md (those rows keep their original bytes);
- the explicit ALLOWED_MISSING paths below: git-ignored local-only files, and
  retired files that a current preamble names on purpose.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path
from urllib.parse import unquote

# path (repository-relative) -> why a reference to it may not resolve
ALLOWED_MISSING = {
    "docs/account-access.md": "git-ignored, local-only login directory",
    "docs/adopted-decisions.md": "retired file named by the decisions-log preamble",
}
RECORD_FILES = {"docs/requests.md", "docs/client-decisions.md", "docs/decisions-log.md"}
LINK = re.compile(r"(?<!!)\[[^\]\n]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
TICKED_PATH = re.compile(r"`(docs/[^`\s]+)`")
HEADING = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
HTML_ANCHOR = re.compile(r"<a\s+(?:id|name)=\"([^\"]+)\"")


def checked_files(repo: Path) -> list[Path]:
    files = [repo / "AGENTS.md", repo / "README.md"]
    files += sorted(path for path in (repo / "docs").rglob("*.md")
                    if "archive" not in path.relative_to(repo / "docs").parts)
    return [path for path in files if path.exists()]


def slug(heading: str) -> str:
    """GitHub's heading anchor: lower case, punctuation dropped, spaces to hyphens."""
    text = re.sub(r"`|\*\*|__", "", heading)
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"[^\w\- ]", "", text.lower())
    return text.replace(" ", "-")


def anchors(path: Path) -> set[str]:
    found: set[str] = set()
    counts: dict[str, int] = {}
    fenced = False
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.lstrip().startswith("```"):
            fenced = not fenced
            continue
        if fenced:
            continue
        found.update(HTML_ANCHOR.findall(line))
        match = HEADING.match(line)
        if match:
            base = slug(match[2])
            count = counts.get(base, 0)
            counts[base] = count + 1
            found.add(base if count == 0 else f"{base}-{count}")
    return found


def history_lines(relative: str, lines: list[str]) -> set[int]:
    """Line numbers (1-based) that are history in a record file."""
    if relative not in RECORD_FILES:
        return set()
    exempt = {number for number, line in enumerate(lines, 1) if line.startswith("|")}
    if relative == "docs/client-decisions.md":
        inside = False
        for number, line in enumerate(lines, 1):
            if line.startswith("#"):
                inside = False
            elif line.strip() == "**History:**":
                inside = True
            if inside:
                exempt.add(number)
    return exempt


def _repo_relative(repo: Path, target: Path) -> str | None:
    try:
        return target.resolve().relative_to(repo.resolve()).as_posix()
    except ValueError:
        return None


def check(repo: Path) -> list[str]:
    errors: list[str] = []
    anchor_cache: dict[Path, set[str]] = {}
    for path in checked_files(repo):
        relative = path.relative_to(repo).as_posix()
        lines = path.read_text(encoding="utf-8").splitlines()
        exempt = history_lines(relative, lines)
        fenced = False
        for number, line in enumerate(lines, 1):
            if line.lstrip().startswith("```"):
                fenced = not fenced
                continue
            if fenced or number in exempt:
                continue
            where = f"{relative}:{number}"
            for target in LINK.findall(line):
                if re.match(r"[a-zA-Z][\w+.-]*:", target) or target.startswith("/"):
                    continue  # URL, mailto: or site-absolute
                file_part, _, anchor = unquote(target).partition("#")
                resolved = (path.parent / file_part) if file_part else path
                name = _repo_relative(repo, resolved)
                if name in ALLOWED_MISSING:
                    continue
                if not resolved.exists():
                    errors.append(f"{where}: link target {target} does not exist")
                    continue
                if anchor and resolved.suffix == ".md":
                    known = anchor_cache.setdefault(resolved, anchors(resolved))
                    if anchor.lower() not in known:
                        errors.append(f"{where}: no heading #{anchor} in {name or file_part}")
            for mention in TICKED_PATH.findall(line):
                candidate = re.split(r"[#:]", mention)[0].rstrip(".,;)")
                if any(char in candidate for char in "*<>{}$") or candidate in ALLOWED_MISSING:
                    continue
                if not (repo / candidate).exists():
                    errors.append(f"{where}: path `{candidate}` does not exist")
    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path("."))
    args = parser.parse_args(argv)
    errors = check(args.repo)
    for error in errors:
        print(error, file=sys.stderr)
    if errors:
        print(f"doc links: {len(errors)} broken reference(s)", file=sys.stderr)
        return 1
    print("doc links OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
