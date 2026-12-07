"""Validate docs/requests.md against the register's own rules.

Checks (REQ-360, item 7a):
- the register table has the 8 columns of its header row;
- REQ ids are unique and well formed;
- every status is one of the backticked values in the file's status table;
- a DONE row's *Done in* cell cites a commit that is an ancestor of HEAD, or
  says ``Answered <date>`` (a question with nothing to build, rule 5) or
  ``no repo commit`` (work done outside the repository);
- an IN PROGRESS row names its branch in *Notes* (rule 3);
- every ``REQ-NNN`` cited in requests.md, client-decisions.md and
  decisions-log.md has a row.

Run from the repository root: ``python scripts/validate_requests.py``.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

HEADER = ("ID", "Raised", "From", "Request", "Status", "Done in", "Topic", "Notes")
REQ_ID = re.compile(r"REQ-\d{3,}")
CELL_SPLIT = re.compile(r"(?<!\\)\|")
# Short SHAs inside backticks, or bare hex words of 7+ characters with a letter.
TICKED = re.compile(r"`([^`]*)`")
SHA = re.compile(r"\b[0-9a-f]{7,40}\b")
ANSWERED = re.compile(r"^Answered \d{4}-\d{2}-\d{2}\b")
NO_REPO_COMMIT = re.compile(r"\bno repo commit\b", re.IGNORECASE)
BRANCH = re.compile(r"\bbranch(?:es)?\b[^|`]{0,40}`[^`\s]+`", re.IGNORECASE)
# A backticked ref such as `req355/staff-phone` (a slash, and no file extension).
BRANCH_REF = re.compile(r"`[\w.-]+(?:/[\w-]+)+`")
CITING_FILES = ("docs/requests.md", "docs/client-decisions.md", "docs/decisions-log.md")


def split_row(line: str) -> list[str]:
    return [cell.strip() for cell in CELL_SPLIT.split(line.strip())[1:-1]]


def allowed_statuses(text: str) -> set[str]:
    """Read the backticked statuses from the file's own `| Status | Meaning |` table."""
    lines = text.splitlines()
    try:
        start = next(i for i, line in enumerate(lines) if split_row(line)[:1] == ["Status"])
    except StopIteration:
        return set()
    statuses = set()
    for line in lines[start + 2:]:
        if not line.startswith("|"):
            break
        match = re.fullmatch(r"`([^`]+)`", split_row(line)[0])
        if match:
            statuses.add(match[1])
    return statuses


def cited_shas(done_in: str) -> list[str]:
    shas = []
    for ticked in TICKED.findall(done_in):
        shas.extend(SHA.findall(ticked))
    bare = TICKED.sub(" ", done_in)
    shas.extend(sha for sha in SHA.findall(bare) if not sha.isdigit())
    return shas


def is_ancestor(repo: Path, sha: str) -> bool:
    resolved = subprocess.run(
        ["git", "-C", str(repo), "rev-parse", "--verify", "--quiet", f"{sha}^{{commit}}"],
        capture_output=True, text=True, check=False,
    )
    if resolved.returncode:
        return False
    result = subprocess.run(
        ["git", "-C", str(repo), "merge-base", "--is-ancestor", resolved.stdout.strip(), "HEAD"],
        capture_output=True, check=False,
    )
    return result.returncode == 0


def validate(repo: Path) -> list[str]:
    text = (repo / "docs/requests.md").read_text(encoding="utf-8")
    errors: list[str] = []
    statuses = allowed_statuses(text)
    if not statuses:
        errors.append("requests.md: status table (| Status | Meaning |) not found")
    if not any(tuple(split_row(line)) == HEADER for line in text.splitlines()):
        errors.append(f"requests.md: register header {' | '.join(HEADER)} not found")
    rows: dict[str, list[str]] = {}
    for number, line in enumerate(text.splitlines(), 1):
        if not re.match(r"\|\s*REQ-", line):
            continue
        where = f"requests.md:{number}"
        cells = split_row(line)
        if len(cells) != len(HEADER):
            errors.append(f"{where}: {len(cells)} columns, expected {len(HEADER)}")
            continue
        request_id, status, done_in, notes = cells[0], cells[4], cells[5], cells[7]
        if not REQ_ID.fullmatch(request_id):
            errors.append(f"{where}: malformed id {request_id!r}")
            continue
        if request_id in rows:
            errors.append(f"{where}: duplicate {request_id}")
        rows[request_id] = cells
        if status not in statuses:
            errors.append(f"{where}: {request_id} status {status!r} not in {sorted(statuses)}")
        elif status == "DONE":
            shas = cited_shas(done_in)
            if shas:
                errors.extend(
                    f"{where}: {request_id} cites {sha}, which is not an ancestor of HEAD"
                    for sha in shas if not is_ancestor(repo, sha)
                )
            elif not (ANSWERED.match(done_in) or NO_REPO_COMMIT.search(done_in)):
                errors.append(
                    f"{where}: {request_id} is DONE but Done in cites no commit, "
                    "'Answered <date>' or 'no repo commit'"
                )
        elif status == "IN PROGRESS" and not (BRANCH.search(notes) or BRANCH_REF.search(notes)):
            errors.append(f"{where}: {request_id} is IN PROGRESS but Notes names no branch")
    for relative in CITING_FILES:
        path = repo / relative
        if not path.exists():
            continue
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            for cited in sorted(set(REQ_ID.findall(line)) - rows.keys()):
                errors.append(f"{relative}:{number}: cites {cited}, which has no row")
    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path("."))
    args = parser.parse_args(argv)
    errors = validate(args.repo)
    for error in errors:
        print(error, file=sys.stderr)
    if errors:
        print(f"requests register: {len(errors)} problem(s)", file=sys.stderr)
        return 1
    print("requests register OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
