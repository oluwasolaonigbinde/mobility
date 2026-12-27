"""Code patterns that caused past bugs (REQ-430).

Each rule names the pattern, the bug it caused and the fix that removed it.
Run from the repository root: ``python scripts/check_code_patterns.py``.

A line may opt out with a comment at its end, or alone on the line above::

    # pattern-ok: <rule-id>: <reason of at least ten characters>

The reason is required, and an opt-out that no longer silences anything fails,
so stale ones are removed rather than left to hide a later mistake.
"""

from __future__ import annotations

import ast
import io
import re
import sys
import tokenize
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path

OPT_OUT = re.compile(r"#\s*pattern-ok:\s*(?P<rule>[a-z0-9-]+):\s*(?P<reason>.*\S)?\s*$")
MIN_REASON = 10

# Calls that hand a caught error to people in full: the error tracker, the
# unexpected-error reporter, or a log line with the traceback.
REPORTERS = {"capture_exception", "report_unexpected", "exception"}
# Outside jobs and services a plain log line or a command's printed message is
# enough: adapters and probes fail open on purpose.
LOGGERS = {"critical", "error", "warning", "print"}
STRICT = ("app/jobs/", "app/services/")
CLOCK_FIRST = "read database_clock(...) into a variable before setting the first field of this row"
ADMIN_CHECK = re.compile(r"^_*(?:require_|ensure_|check_|is_)?active_admin$")
BROAD = {"Exception", "BaseException"}
CLOCKS = {"perf_counter", "perf_counter_ns", "monotonic", "monotonic_ns", "process_time"}
REVISION = re.compile(r"^\d{4}_[a-z0-9_]+$")


@dataclass(frozen=True)
class Finding:
    path: str
    line: int
    rule: str
    message: str

    def render(self) -> str:
        return f"{self.path}:{self.line}: {self.rule}: {self.message}"


Rule = Callable[[str, ast.Module], Iterator[tuple[int, str]]]


def _name(node: ast.AST) -> str:
    """Last part of a dotted name or call target, or an empty string."""
    if isinstance(node, ast.Call):
        return _name(node.func)
    if isinstance(node, ast.Attribute):
        return node.attr
    if isinstance(node, ast.Name):
        return node.id
    return ""


def _dotted(node: ast.AST) -> str:
    if isinstance(node, ast.Attribute):
        return f"{_dotted(node.value)}.{node.attr}"
    if isinstance(node, ast.Name):
        return node.id
    return ""


def _caught(handler: ast.ExceptHandler) -> set[str]:
    if handler.type is None:
        return {"BaseException"}
    kinds = handler.type.elts if isinstance(handler.type, ast.Tuple) else [handler.type]
    return {_name(kind) for kind in kinds}


def _walk_same_scope(nodes: list[ast.stmt]) -> Iterator[ast.AST]:
    """Walk statements without entering nested functions or classes."""
    stack: list[ast.AST] = list(nodes)
    while stack:
        node = stack.pop()
        yield node
        for child in ast.iter_child_nodes(node):
            if not isinstance(child, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
                stack.append(child)


def silent_broad_except(path: str, tree: ast.Module) -> Iterator[tuple[int, str]]:
    """REQ-381, REQ-377, f6ff378a: a catch-all that left no trace, or only the
    error's class name, hid crashes in jobs and health checks."""
    accepted = REPORTERS if path.startswith(STRICT) else REPORTERS | LOGGERS
    for node in ast.walk(tree):
        if not isinstance(node, ast.ExceptHandler) or not (_caught(node) & BROAD):
            continue
        body = list(_walk_same_scope(node.body))
        if any(isinstance(item, ast.Raise) for item in body):
            continue
        if any(
            isinstance(item, ast.Call)
            and (_name(item) in accepted or _name(item).startswith(("raise_", "_raise_")))
            and _name(item) != "raise_for_status"
            for item in body
        ):
            continue
        yield (
            node.lineno,
            "a catch-all handler must re-raise or report what it caught "
            "(report_unexpected, capture_exception or logger.exception)"
            if path.startswith(STRICT)
            else "a catch-all handler must re-raise, report or log what it caught",
        )


def _calls(nodes: list[ast.stmt]) -> set[str]:
    return {_name(item) for item in _walk_same_scope(nodes) if isinstance(item, ast.Call)}


def rollback_in_integrity_handler(path: str, tree: ast.Module) -> Iterator[tuple[int, str]]:
    """954d9a41: rolling the whole session back when a flush hit an expected
    conflict threw away the caller's earlier writes. Wrap the flush in
    ``session.begin_nested()``. A failed commit is the owner's to roll back."""
    for node in ast.walk(tree):
        if not isinstance(node, ast.Try):
            continue
        tried = _calls(node.body)
        if "flush" not in tried or "commit" in tried:
            continue
        for handler in node.handlers:
            if "IntegrityError" not in _caught(handler):
                continue
            for item in _walk_same_scope(handler.body):
                if isinstance(item, ast.Call) and _name(item) == "rollback":
                    yield (
                        item.lineno,
                        "do not roll the session back when a flush hits IntegrityError in "
                        "a service; put the flush in session.begin_nested()",
                    )


def redis_without_timeouts(path: str, tree: ast.Module) -> Iterator[tuple[int, str]]:
    """e575fbbc: a Redis client with no timeouts hung sign-in when Redis hung."""
    needed = {"socket_connect_timeout", "socket_timeout"}
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        target = _dotted(node.func)
        if target not in {"Redis", "Redis.from_url", "redis.from_url", "from_url"}:
            continue
        given = {keyword.arg: keyword.value for keyword in node.keywords}
        for name in sorted(needed & given.keys()):
            value = given[name]
            if isinstance(value, ast.Constant) and value.value is None:
                yield node.lineno, f"Redis client needs a real {name}, not None"
        # With **options the missing ones may be inside it; explicit ones are still checked.
        missing = set() if None in given else needed - given.keys()
        if missing:
            yield node.lineno, f"Redis client needs {' and '.join(sorted(missing))}"


def unbounded_request_body(path: str, tree: ast.Module) -> Iterator[tuple[int, str]]:
    """2428011f: reading a whole request body with no size cap."""
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr in {"body", "json", "form"}
            and _name(node.func.value) == "request"
        ):
            yield (
                node.lineno,
                f"request.{node.func.attr}() reads without a size limit; "
                "use app.core.webhook_body or a capped request.stream() loop",
            )


def file_config_disables_loggers(path: str, tree: ast.Module) -> Iterator[tuple[int, str]]:
    """f943daf9, f172ab3a, 5cc35cff: logging.config.fileConfig switches off every
    existing logger by default, so job loggers went silent after migrations ran."""
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call) or _name(node) != "fileConfig":
            continue
        keeps = any(
            keyword.arg == "disable_existing_loggers"
            and isinstance(keyword.value, ast.Constant)
            and keyword.value.value is False
            for keyword in node.keywords
        )
        if not keeps:
            yield node.lineno, "fileConfig(...) must pass disable_existing_loggers=False"


def second_admin_check(path: str, tree: ast.Module) -> Iterator[tuple[int, str]]:
    """a3f5b594: a private copy of the active-admin check drifted from
    the real one."""
    for node in ast.walk(tree):
        if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef) and ADMIN_CHECK.fullmatch(
            node.name
        ):
            yield (
                node.lineno,
                f"{node.name}: the active-admin check lives only in "
                "app/services/admin_authorization.py; call it from there",
            )


def _reads_clock(statement: ast.stmt) -> bool:
    return any(
        isinstance(item, ast.Await) and _name(item.value) == "database_clock"
        for item in _walk_same_scope([statement])
    )


def _owners(statement: ast.stmt) -> set[str]:
    if not isinstance(statement, ast.Assign | ast.AnnAssign | ast.AugAssign):
        return set()
    targets = statement.targets if isinstance(statement, ast.Assign) else [statement.target]
    return {_dotted(target.value) for target in targets if isinstance(target, ast.Attribute)}


def _starts_afresh(statement: ast.stmt) -> set[str] | None:
    """Names a statement rebinds, or None when it writes every pending row."""
    for item in _walk_same_scope([statement]):
        if isinstance(item, ast.Call) and _name(item) in {"flush", "commit", "rollback"}:
            return None
    if isinstance(statement, ast.Assign):
        return {target.id for target in statement.targets if isinstance(target, ast.Name)}
    return set()


def query_between_row_fields(path: str, tree: ast.Module) -> Iterator[tuple[int, str]]:
    """cf2dfd27, 4b840a54: reading the database clock after some fields of a new
    row were set made the session write the half-filled row first."""
    for node in ast.walk(tree):
        body = getattr(node, "body", None)
        if not isinstance(body, list):
            continue
        # Rows with a field set since they were last written or rebound.
        touched: set[str] = set()
        pending: list[tuple[int, set[str]]] = []  # clock reads waiting for a later field
        for statement in body:
            owners = _owners(statement) - {""}
            if isinstance(statement, ast.Assign | ast.AnnAssign) and _reads_clock(statement):
                if owners & touched:
                    yield statement.lineno, CLOCK_FIRST
                else:
                    pending.append((statement.lineno, set(touched)))
            for line, rows in list(pending):
                if owners & rows:
                    pending.remove((line, rows))
                    yield line, CLOCK_FIRST
            rebound = _starts_afresh(statement)
            if rebound is None:
                touched.clear()
                pending.clear()
                continue
            touched = {row for row in touched if row.split(".")[0] not in rebound} | owners
            pending = [
                (line, {row for row in rows if row.split(".")[0] not in rebound})
                for line, rows in pending
            ]


def _clock_names(function: ast.AST) -> set[str]:
    names: set[str] = set()
    changed = True
    while changed:
        changed = False
        for node in ast.walk(function):
            if not isinstance(node, ast.Assign) or len(node.targets) != 1:
                continue
            target = node.targets[0]
            if not isinstance(target, ast.Name) or target.id in names:
                continue
            uses_clock = any(
                (isinstance(item, ast.Call) and _name(item) in CLOCKS)
                or (isinstance(item, ast.Name) and item.id in names)
                for item in ast.walk(node.value)
            )
            # Only a difference is an elapsed time; a bare reading is a start mark.
            is_elapsed = any(isinstance(item, ast.BinOp) for item in ast.walk(node.value))
            if uses_clock and (is_elapsed or target.id in names):
                names.add(target.id)
                changed = True
            elif uses_clock and not is_elapsed:
                # A start mark: remember it so "now - started" below is recognised.
                names.add(target.id)
                changed = True
    return names


def timing_assertion(path: str, tree: ast.Module) -> Iterator[tuple[int, str]]:
    """e408448c, 6f5d1857: a test that compared elapsed wall time with a limit
    failed on a slow runner. Count operations instead."""
    for function in ast.walk(tree):
        if not isinstance(function, ast.FunctionDef | ast.AsyncFunctionDef):
            continue
        names = _clock_names(function)
        for node in ast.walk(function):
            if not isinstance(node, ast.Assert):
                continue
            for compare in ast.walk(node.test):
                if not isinstance(compare, ast.Compare):
                    continue
                parts = [compare.left, *compare.comparators]
                ordered = any(
                    isinstance(op, ast.Lt | ast.LtE | ast.Gt | ast.GtE) for op in compare.ops
                )
                timed = any(
                    (isinstance(item, ast.Name) and item.id in names)
                    or (isinstance(item, ast.Call) and _name(item) in CLOCKS)
                    for part in parts
                    for item in ast.walk(part)
                )
                if ordered and timed:
                    yield (
                        node.lineno,
                        "do not assert on elapsed time; assert on a count of operations",
                    )
                    break


def _revision_literal(node: ast.AST) -> bool:
    return any(
        isinstance(item, ast.Constant)
        and isinstance(item.value, str)
        and REVISION.fullmatch(item.value)
        for item in ast.walk(node)
    )


def hardcoded_inventory(path: str, tree: ast.Module) -> Iterator[tuple[int, str]]:
    """41439890, aa7ff023, b9c67463: a test that pinned the number of scheduled
    jobs, the number of migrations or the newest migration id broke on every
    unrelated addition."""
    newest = "do not pin a migration id; read it from alembic's ScriptDirectory"
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign):
            names = " ".join(_name(target) for target in node.targets).lower()
            if "head" in names and _revision_literal(node.value):
                yield node.lineno, newest
        if not isinstance(node, ast.Compare) or len(node.comparators) != 1:
            continue
        left, right = node.left, node.comparators[0]
        if any(_revision_literal(side) for side in (left, right)) and any(
            "head" in ast.unparse(side).lower() for side in (left, right)
        ):
            yield node.lineno, newest
        for counted, literal in ((left, right), (right, left)):
            if (
                isinstance(literal, ast.Constant)
                and type(literal.value) is int
                and isinstance(counted, ast.Call)
                and _name(counted) == "len"
                and counted.args
                and _name(counted.args[0]) in {"cron_jobs", "revisions"}
            ):
                yield (
                    node.lineno,
                    f"do not pin the number of {_name(counted.args[0])}; assert on the "
                    "named ones the test is about",
                )


@dataclass(frozen=True)
class Scope:
    rule: str
    check: Rule
    include: tuple[str, ...]
    exclude: tuple[str, ...] = ()

    def covers(self, path: str) -> bool:
        return path.startswith(self.include) and not path.startswith(self.exclude)


SCOPES = (
    Scope("silent-broad-except", silent_broad_except, ("app/",)),
    Scope("rollback-on-conflict", rollback_in_integrity_handler, ("app/services/",)),
    Scope("redis-without-timeouts", redis_without_timeouts, ("app/",)),
    Scope(
        "unbounded-request-body", unbounded_request_body, ("app/",), ("app/core/webhook_body.py",)
    ),
    Scope("file-config-disables-loggers", file_config_disables_loggers, ("app/", "alembic/")),
    Scope(
        "second-admin-check",
        second_admin_check,
        ("app/",),
        ("app/services/admin_authorization.py",),
    ),
    Scope("query-between-row-fields", query_between_row_fields, ("app/",)),
    Scope("timing-assertion", timing_assertion, ("tests/",)),
    Scope("hardcoded-inventory", hardcoded_inventory, ("tests/",)),
)
RULE_IDS = {scope.rule for scope in SCOPES}


def check_source(path: str, source: str) -> list[Finding]:
    """Findings for one file, after applying and validating its opt-outs."""
    scopes = [scope for scope in SCOPES if scope.covers(path)]
    opt_outs: dict[tuple[int, str], bool] = {}
    findings: list[Finding] = []
    lines = source.splitlines()
    # Real comments only: the same text inside a string is not an opt-out.
    comments = (
        [
            token
            for token in tokenize.generate_tokens(io.StringIO(source).readline)
            if token.type == tokenize.COMMENT
        ]
        if "pattern-ok" in source
        else []
    )
    for token in comments:
        number, line = token.start[0], lines[token.start[0] - 1]
        match = OPT_OUT.search(token.string)
        if match is None:
            continue
        rule, reason = match["rule"], match["reason"] or ""
        if rule not in RULE_IDS:
            findings.append(Finding(path, number, "pattern-ok", f"unknown rule {rule}"))
        elif len(reason) < MIN_REASON:
            findings.append(Finding(path, number, "pattern-ok", f"{rule} needs a reason"))
        else:
            # A comment alone on its line covers the next line.
            alone = line.lstrip().startswith("#")
            opt_outs[(number + 1 if alone else number, rule)] = False
    if not scopes:
        return findings + [
            Finding(path, number, "pattern-ok", f"{rule} does not apply to this file")
            for number, rule in opt_outs
        ]
    tree = ast.parse(source, filename=path)
    for scope in scopes:
        for line, message in scope.check(path, tree):
            if (line, scope.rule) in opt_outs:
                opt_outs[(line, scope.rule)] = True
            else:
                findings.append(Finding(path, line, scope.rule, message))
    findings.extend(
        Finding(path, number, "pattern-ok", f"{rule} opt-out silences nothing; remove it")
        for (number, rule), used in opt_outs.items()
        if not used
    )
    return sorted(findings, key=lambda finding: (finding.line, finding.rule))


def public_env_not_in_image(repo: Path) -> list[Finding]:
    """44e28c36: a NEXT_PUBLIC_ value read by the website but not set in its
    Dockerfile is empty in the built image, because Next.js inlines it at build."""
    dockerfile = repo / "frontend/Dockerfile"
    source_root = repo / "frontend/src"
    if not dockerfile.is_file() or not source_root.is_dir():
        return []
    declared = set(
        re.findall(r"^\s*(?:ARG|ENV)\s+(NEXT_PUBLIC_[A-Z0-9_]+)", dockerfile.read_text(), re.M)
    )
    findings = []
    seen: set[str] = set()
    for file in sorted(source_root.rglob("*.ts*")):
        for number, line in enumerate(file.read_text(encoding="utf-8").splitlines(), 1):
            for name in re.findall(r"process\.env\.(NEXT_PUBLIC_[A-Z0-9_]+)", line):
                if name not in declared and name not in seen:
                    seen.add(name)
                    findings.append(
                        Finding(
                            file.relative_to(repo).as_posix(),
                            number,
                            "public-env-not-in-image",
                            f"{name} is not an ARG or ENV in frontend/Dockerfile",
                        )
                    )
    return findings


def check_repo(repo: Path) -> list[Finding]:
    findings: list[Finding] = []
    roots = sorted({prefix.split("/")[0] for scope in SCOPES for prefix in scope.include})
    for root in roots:
        for file in sorted((repo / root).rglob("*.py")):
            path = file.relative_to(repo).as_posix()
            findings.extend(check_source(path, file.read_text(encoding="utf-8")))
    findings.extend(public_env_not_in_image(repo))
    return findings


def main() -> int:
    findings = check_repo(Path(__file__).resolve().parents[1])
    for finding in findings:
        print(finding.render())
    if findings:
        print(f"{len(findings)} code pattern finding(s)", file=sys.stderr)
        return 1
    print("code patterns OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
