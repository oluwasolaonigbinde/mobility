"""Unit tests for the REQ-360 repository checks (items 7a-7d, 7f, 7h, 7i).

Every check is run against a deliberately broken example built in a temporary
directory or git repository; the real repository is never edited.
"""

from __future__ import annotations

import ast
import importlib.util
import json
import subprocess
import sys
from pathlib import Path
from types import ModuleType

import pytest

ROOT = Path(__file__).resolve().parents[1]


def _load(name: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / f"{name}.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


requests_check = _load("validate_requests")
reference_check = _load("check_request_reference")
append_check = _load("check_decisions_append_only")
links_check = _load("check_doc_links")
money_check = _load("check_openapi_money")
budget_check = _load("check_doc_budget")


class Repo:
    """A throwaway git repository."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self.git("init", "-q", "-b", "master")

    def git(self, *args: str) -> str:
        return subprocess.run(
            [
                "git",
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@example.invalid",
                "-c",
                "commit.gpgsign=false",
                *args,
            ],
            cwd=self.path,
            capture_output=True,
            text=True,
            check=True,
        ).stdout.strip()

    def write(self, relative: str, text: str) -> None:
        target = self.path / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")

    def commit(self, message: str = "c") -> str:
        self.git("add", "-A")
        self.git("commit", "-q", "--allow-empty", "-m", message)
        return self.git("rev-parse", "HEAD")


@pytest.fixture
def repo(tmp_path: Path) -> Repo:
    return Repo(tmp_path)


# --- 7a requests register -------------------------------------------------

REGISTER_HEAD = """# Requests

| Status | Meaning |
| --- | --- |
| `TODO` | Agreed work |
| `IN PROGRESS` | Being built; *Notes* names the branch |
| `DONE` | Merged |
| `NEEDS ANSWER` | Waiting |

## Register

| ID | Raised | From | Request | Status | Done in | Topic | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
"""


def _row(rid: str, status: str, done: str = "", notes: str = "n") -> str:
    return f"| {rid} | 2026-12-01 | Owner | Ask | {status} | {done} | Topic | {notes} |\n"


def _register(repo: Repo, rows: str, cites: str = "") -> None:
    repo.write("docs/requests.md", REGISTER_HEAD + rows)
    repo.write("docs/client-decisions.md", f"# Topics\n\n{cites}\n")
    repo.write("docs/decisions-log.md", "# Log\n")


def test_valid_register_passes(repo: Repo) -> None:
    sha = repo.commit("work")
    _register(
        repo,
        "".join(
            [
                _row("REQ-003", "DONE", f"`{sha[:8]}` (2026-12-01)"),
                _row("REQ-002", "DONE", "Answered 2026-12-01"),
                _row("REQ-001", "IN PROGRESS", notes="Branch `req001/thing`."),
                _row("REQ-004", "DONE", "no repo commit (server change)"),
                _row("REQ-005", "IN PROGRESS", notes="Local delivery on `codex/x-y`."),
            ]
        ),
        cites="See REQ-001 and REQ-003.",
    )
    repo.commit("records")
    assert requests_check.validate(repo.path) == []


@pytest.mark.parametrize(
    ("rows", "cites", "expected"),
    [
        (_row("REQ-001", "TODO") + _row("REQ-001", "TODO"), "", "duplicate REQ-001"),
        (_row("REQ-001", "PARKED"), "", "status 'PARKED'"),
        ("| REQ-001 | 2026-12-01 | Owner | Ask | TODO | | Topic |\n", "", "7 columns"),
        (_row("REQ-001", "DONE", "pending"), "", "cites no commit"),
        (_row("REQ-001", "DONE", "`deadbeef1`"), "", "not an ancestor"),
        (_row("REQ-001", "IN PROGRESS", notes="started"), "", "names no branch"),
        (_row("REQ-001", "TODO"), "As REQ-099 said.", "cites REQ-099, which has no row"),
    ],
)
def test_broken_register_fails(repo: Repo, rows: str, cites: str, expected: str) -> None:
    repo.commit("base")
    _register(repo, rows, cites)
    errors = requests_check.validate(repo.path)
    assert any(expected in error for error in errors), errors


def test_done_sha_on_unmerged_branch_fails(repo: Repo) -> None:
    repo.commit("base")
    repo.git("checkout", "-q", "-b", "side")
    side = repo.commit("side work")
    repo.git("checkout", "-q", "master")
    _register(repo, _row("REQ-001", "DONE", f"`{side[:8]}`"))
    assert any("not an ancestor" in e for e in requests_check.validate(repo.path))


def test_requests_main_exit_codes(repo: Repo) -> None:
    repo.commit("base")
    _register(repo, _row("REQ-001", "TODO"))
    assert requests_check.main(["--repo", str(repo.path)]) == 0
    _register(repo, _row("REQ-001", "WAITING"))
    assert requests_check.main(["--repo", str(repo.path)]) == 1


# --- 7b PR request reference ------------------------------------------------


def _pr_repo(repo: Repo) -> str:
    repo.write("docs/requests.md", REGISTER_HEAD + _row("REQ-355", "DONE", "x"))
    repo.write("app/main.py", "x = 1\n")
    base = repo.commit("base")
    repo.git("checkout", "-q", "-b", "feature")
    return base


def test_product_change_without_request_fails(repo: Repo) -> None:
    base = _pr_repo(repo)
    repo.write("app/main.py", "x = 2\n")
    repo.commit("change")
    errors = reference_check.check(repo.path, base, "Tidy things", "feature")
    assert errors and "app/main.py" in errors[0]


@pytest.mark.parametrize(
    ("title", "branch"),
    [("REQ-355: follow-up", "feature"), ("Follow-up", "req355/staff-phone")],
)
def test_existing_request_named_in_title_or_branch_passes(
    repo: Repo, title: str, branch: str
) -> None:
    base = _pr_repo(repo)
    repo.write("frontend/src/page.tsx", "export {};\n")
    repo.commit("change")
    assert reference_check.check(repo.path, base, title, branch) == []


def test_unknown_request_id_fails(repo: Repo) -> None:
    base = _pr_repo(repo)
    repo.write("alembic/versions/0200.py", "x = 1\n")
    repo.commit("change")
    assert reference_check.check(repo.path, base, "REQ-999: new", "req999/new")


def test_moving_a_file_out_of_app_counts_as_a_product_change(repo: Repo) -> None:
    base = _pr_repo(repo)
    (repo.path / "tools").mkdir()
    repo.git("mv", "app/main.py", "tools/main.py")
    repo.commit("move out of app")
    errors = reference_check.check(repo.path, base, "Move", "feature")
    assert errors and "app/main.py" in errors[0], errors


def test_register_change_or_docs_only_passes(repo: Repo) -> None:
    base = _pr_repo(repo)
    repo.write("docs/notes.md", "docs only\n")
    repo.commit("docs")
    assert reference_check.check(repo.path, base, "Docs", "feature") == []
    repo.write("app/main.py", "x = 3\n")
    repo.write("docs/requests.md", REGISTER_HEAD + _row("REQ-356", "TODO"))
    repo.commit("work with a new row")
    assert reference_check.check(repo.path, base, "Work", "feature") == []


def test_advanced_pr_base_uses_merge_base(repo: Repo) -> None:
    """master moves on with its own product change; only the PR's files count."""
    base = _pr_repo(repo)
    repo.write("docs/notes.md", "branch docs\n")
    repo.commit("branch docs only")
    repo.git("checkout", "-q", "master")
    repo.write("app/other.py", "y = 1\n")
    advanced = repo.commit("master product change")
    repo.git("checkout", "-q", "feature")
    assert advanced != base
    assert reference_check.check(repo.path, advanced, "Docs", "feature") == []


def test_title_edit_is_read_from_environment(repo: Repo, monkeypatch: pytest.MonkeyPatch) -> None:
    """A title edit reruns the gate; the new title arrives as PR_TITLE data."""
    base = _pr_repo(repo)
    repo.write("app/main.py", "x = 4\n")
    repo.commit("change")
    monkeypatch.setenv("PR_BASE_SHA", base)
    monkeypatch.setenv("PR_BRANCH", "feature")
    monkeypatch.setenv("PR_TITLE", "Untitled $(echo injected)")
    assert reference_check.main(["--repo", str(repo.path)]) == 1
    monkeypatch.setenv("PR_TITLE", "REQ-355: edited title")
    assert reference_check.main(["--repo", str(repo.path)]) == 0


# --- 7c decisions-log append-only ---------------------------------------------


def _log(rows: list[str]) -> str:
    return (
        "# Decisions\n\n## Part 1 — Decision log (append-only)\n\n"
        "| # | Date | Decision | Source | Build implication |\n|---|---|---|---|---|\n"
        + "".join(rows)
        + "\n## Part 2 — Statuses\n\n| D1 | not part 1 |\n"
    )


D1 = "| D1 | Jul 2026 | **One** | Client | x |\n"
D2 = "| D2 | Jul 2026 | **Two** | Client | y |\n"
D3 = "| D3 | Dec 2026 | **Three** | Owner | z |\n"


def test_appending_rows_passes(repo: Repo) -> None:
    repo.write("docs/decisions-log.md", _log([D1, D2]))
    base = repo.commit()
    repo.write("docs/decisions-log.md", _log([D1, D2, D3]))
    assert append_check.check(repo.path, base) == []


@pytest.mark.parametrize(
    ("rows", "expected"),
    [
        ([D1, D2.replace("**Two**", "**Two, edited**"), D3], "D2 was changed"),
        ([D1, D3], "D2 was changed, moved or removed"),
        ([D2, D1], "D1 was changed"),
        ([D1, D2, D3, D3], "duplicate Part 1 id D3"),
    ],
)
def test_editing_existing_rows_fails(repo: Repo, rows: list[str], expected: str) -> None:
    repo.write("docs/decisions-log.md", _log([D1, D2]))
    base = repo.commit()
    repo.write("docs/decisions-log.md", _log(rows))
    errors = append_check.check(repo.path, base)
    assert any(expected in error for error in errors), errors


def test_part2_edits_are_not_checked(repo: Repo) -> None:
    repo.write("docs/decisions-log.md", _log([D1]))
    base = repo.commit()
    repo.write("docs/decisions-log.md", _log([D1]).replace("not part 1", "edited"))
    assert append_check.check(repo.path, base) == []


def test_pull_request_base_is_the_merge_base_of_an_advanced_base(repo: Repo) -> None:
    repo.write("docs/decisions-log.md", _log([D1]))
    fork = repo.commit()
    repo.git("checkout", "-q", "-b", "feature")
    repo.write("docs/decisions-log.md", _log([D1, D2]))
    repo.commit("branch adds D2")
    repo.git("checkout", "-q", "master")
    repo.write("docs/decisions-log.md", _log([D1, D3]))
    advanced = repo.commit("master adds D3 meanwhile")
    repo.git("checkout", "-q", "feature")
    env = {"GITHUB_EVENT_NAME": "pull_request", "PR_BASE_SHA": advanced}
    base = append_check.base_revision(repo.path, env)
    assert base == fork
    assert append_check.check(repo.path, base) == []


def test_missing_base_fails_but_log_absent_at_valid_base_passes(repo: Repo) -> None:
    repo.write("README.md", "no log yet\n")
    before_log = repo.commit()
    repo.write("docs/decisions-log.md", _log([D1]))
    repo.commit()
    assert append_check.check(repo.path, before_log) == []
    with pytest.raises(append_check.CheckError):
        append_check.check(repo.path, "0123456789abcdef0123456789abcdef01234567")
    with pytest.raises(append_check.CheckError):
        append_check.check(repo.path, "not-a-revision")
    assert append_check.main(["--repo", str(repo.path), "--base", "deadbeef"]) == 1


def test_master_merge_push_compares_with_before(repo: Repo) -> None:
    repo.write("docs/decisions-log.md", _log([D1, D2]))
    before = repo.commit()
    repo.git("checkout", "-q", "-b", "feature")
    repo.write("docs/decisions-log.md", _log([D1.replace("One", "Uno"), D2]))
    repo.commit("rewrites D1")
    repo.git("checkout", "-q", "master")
    repo.git("-c", "core.editor=true", "merge", "-q", "--no-ff", "feature", "-m", "merge")
    env = {"GITHUB_EVENT_NAME": "push", "PUSH_BEFORE": before}
    assert append_check.base_revision(repo.path, env) == before
    assert append_check.check(repo.path, before)
    assert (
        append_check.base_revision(
            repo.path, {"GITHUB_EVENT_NAME": "push", "PUSH_BEFORE": "0" * 40}
        )
        is None
    )


# --- 7d doc links ---------------------------------------------------------------


def _docs(tmp_path: Path, files: dict[str, str]) -> Path:
    base = {
        "AGENTS.md": "# Agents\n",
        "README.md": "# Readme\n",
        "docs/runbook.md": "# Runbook\n\n## Restore a backup\n",
    }
    for relative, text in {**base, **files}.items():
        target = tmp_path / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
    return tmp_path


def test_good_links_pass(tmp_path: Path) -> None:
    root = _docs(
        tmp_path,
        {
            "AGENTS.md": "See [runbook](docs/runbook.md#restore-a-backup), `docs/runbook.md`, "
            "`docs/account-access.md` and [site](https://example.com).\n",
            "docs/guide.md": "# Guide\n\n[up](../README.md) [here](#guide) "
            "[page](../frontend/src/app/%28portal%29/page.tsx)\n",
            "frontend/src/app/(portal)/page.tsx": "export {};\n",
            "docs/archive/old.md": "[gone](missing.md) `docs/missing.md`\n",
        },
    )
    assert links_check.check(root) == []


@pytest.mark.parametrize(
    ("files", "expected"),
    [
        ({"AGENTS.md": "[x](docs/next-steps.md)\n"}, "docs/next-steps.md does not exist"),
        ({"README.md": "Read `docs/staging-options.md`.\n"}, "`docs/staging-options.md`"),
        ({"docs/guide.md": "[x](runbook.md#no-such-heading)\n"}, "no heading #no-such-heading"),
        ({"docs/guide.md": "# Guide\n[x](#other)\n"}, "no heading #other"),
        ({"docs/requests.md": "Rules: see `docs/next-steps.md`.\n"}, "docs/next-steps.md"),
    ],
)
def test_broken_links_fail(tmp_path: Path, files: dict[str, str], expected: str) -> None:
    errors = links_check.check(_docs(tmp_path, files))
    assert any(expected in error for error in errors), errors


def test_record_history_is_exempt(tmp_path: Path) -> None:
    root = _docs(
        tmp_path,
        {
            "docs/requests.md": "# R\n\n| REQ-001 | see `docs/next-steps.md` |\n",
            "docs/decisions-log.md": "# L\n\n| D1 | [old](build-loop/x.md) |\n",
            "docs/client-decisions.md": (
                "# C\n\n### Topic\n\n**Current rule:** see `docs/demo-data.md`.\n\n"
                "**History:**\n- 2026-10-01 — was in `docs/placeholders.md`.\n\n### Next\n"
            ),
        },
    )
    errors = links_check.check(root)
    assert errors == ["docs/client-decisions.md:5: path `docs/demo-data.md` does not exist"]


def test_heading_slugs_follow_github() -> None:
    assert links_check.slug("Money in — `payout_v5` (D230)") == "money-in--payout_v5-d230"
    assert links_check.slug("1. Purpose & scale") == "1-purpose--scale"


# --- 7f OpenAPI money -------------------------------------------------------------


def _spec(response_props: dict, request_props: dict | None = None) -> dict:
    return {
        "paths": {
            "/x": {
                "post": {
                    "requestBody": {
                        "content": {
                            "application/json": {"schema": {"$ref": "#/components/schemas/In"}}
                        }
                    },
                    "responses": {
                        "200": {
                            "content": {
                                "application/json": {
                                    "schema": {"$ref": "#/components/schemas/Page"}
                                }
                            }
                        }
                    },
                }
            }
        },
        "components": {
            "schemas": {
                "Page": {
                    "properties": {
                        "items": {"type": "array", "items": {"$ref": "#/components/schemas/Out"}},
                        "total": {"type": "integer"},
                    }
                },
                "Out": {"properties": response_props},
                "In": {"properties": request_props or {}},
            }
        },
    }


DECIMAL = {"type": "string", "pattern": r"^-?\d+(\.\d+)?$"}


def test_decimal_string_responses_and_number_request_unions_pass() -> None:
    spec = _spec(
        {"amount": DECIMAL, "latitude": {"type": "number"}, "count": {"type": "integer"}},
        {"budget_amount": {"anyOf": [{"type": "number"}, DECIMAL]}},
    )
    assert money_check.check(spec) == []


@pytest.mark.parametrize(
    "schema",
    [
        {"type": "number"},
        {"anyOf": [{"type": "number"}, {"type": "null"}]},
        {"oneOf": [DECIMAL, {"type": "number"}]},
        {"type": ["number", "null"]},
        {"$ref": "#/components/schemas/Naira"},
    ],
)
def test_numeric_response_money_fails(schema: dict) -> None:
    spec = _spec({"weekly_amount_naira": schema})
    spec["components"]["schemas"]["Naira"] = {"type": "number"}
    assert money_check.check(spec) == [
        "Out.weekly_amount_naira: response money field allows a JSON number or integer; "
        "use a decimal string"
    ]


def test_inline_response_number_money_fails() -> None:
    spec = {
        "paths": {
            "/x": {
                "get": {
                    "responses": {
                        "200": {
                            "content": {
                                "application/json": {
                                    "schema": {
                                        "type": "object",
                                        "properties": {
                                            "rows": {
                                                "type": "array",
                                                "items": {
                                                    "type": "object",
                                                    "properties": {"amount": {"type": "number"}},
                                                },
                                            }
                                        },
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    errors = money_check.check(spec)
    assert len(errors) == 1 and ".amount: response money field" in errors[0], errors


def test_referenced_response_integer_money_fails() -> None:
    spec = _spec({"amount": {"type": "integer"}})
    assert money_check.check(spec) == [
        "Out.amount: response money field allows a JSON number or integer; use a decimal string"
    ]


def test_pagination_and_count_integers_pass() -> None:
    spec = _spec(
        {
            "total": {"type": "integer"},
            "limit": {"type": "integer"},
            "offset": {"type": "integer"},
            "payout_count": {"type": "integer"},
            "settlements": {"type": "array", "items": {"type": "string"}},
            "settlements_total": {"type": "integer"},
        }
    )
    assert money_check.check(spec) == []
    spec = _spec({"settlements_total": {"type": "integer"}})  # no settlements list: money
    assert money_check.check(spec)


@pytest.mark.parametrize("kind", ["number", "integer"])
def test_money_total_outside_pagination_fails(kind: str) -> None:
    """DriverEarningsTotalsRead.total is money: no pagination siblings, no exemption."""
    spec = json.loads((ROOT / "openapi.json").read_text())
    totals = spec["components"]["schemas"]["DriverEarningsTotalsRead"]["properties"]
    totals["total"] = {"type": kind}
    assert money_check.check(spec) == [
        "DriverEarningsTotalsRead.total: response money field allows a JSON number or "
        "integer; use a decimal string"
    ]


def test_total_is_a_count_only_in_a_page_or_on_the_allowlist() -> None:
    assert money_check.check(_spec({"total": {"type": "integer"}}))  # bare total: money
    page = {
        "total": {"type": "integer"},
        "limit": {"type": "integer"},
        "offset": {"type": "integer"},
    }
    assert money_check.check(_spec(page)) == []
    spec = _spec({"total": {"type": "integer"}})
    spec["components"]["schemas"]["AdminBadgeSummary"] = spec["components"]["schemas"].pop("Out")
    spec["components"]["schemas"]["Page"]["properties"]["items"]["items"] = {
        "$ref": "#/components/schemas/AdminBadgeSummary"
    }
    assert money_check.check(spec) == []


def test_repository_snapshot_responses_pass() -> None:
    snapshot = ROOT / "docs" / "api" / "openapi.snapshot.json"
    assert money_check.check(json.loads(snapshot.read_text())) == []


def test_repository_openapi_responses_pass() -> None:
    assert money_check.check(json.loads((ROOT / "openapi.json").read_text())) == []


# --- 7h no WebSocket / SSE --------------------------------------------------------


@pytest.mark.parametrize(
    "source",
    [
        "from fastapi import WebSocket\n\n\nasync def f(ws: WebSocket) -> None: ...\n",
        "from starlette.websockets import WebSocketDisconnect\n\nprint(WebSocketDisconnect)\n",
        "import sse_starlette\n\nprint(sse_starlette)\n",
    ],
)
def test_ruff_bans_push_channel_imports(tmp_path: Path, source: str) -> None:
    target = tmp_path / "push.py"
    target.write_text(source, encoding="utf-8")
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "ruff",
            "check",
            "--no-cache",
            "--output-format",
            "concise",
            "--config",
            str(ROOT / "pyproject.toml"),
            str(target),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 1 and "TID251" in result.stdout, result.stdout + result.stderr


PUSH_ROUTE_ATTRS = {"websocket", "websocket_route", "add_websocket_route"}


def push_channel_uses(root: Path) -> list[str]:
    """WebSocket routes and text/event-stream responses that ruff cannot see."""
    found = []
    for path in sorted(root.rglob("*.py")):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            where = f"{path.relative_to(root.parent).as_posix()}:{getattr(node, 'lineno', 0)}"
            if isinstance(node, ast.Attribute) and node.attr in PUSH_ROUTE_ATTRS:
                found.append(f"{where}: .{node.attr}")
            elif isinstance(node, ast.Constant) and node.value == "text/event-stream":
                found.append(f"{where}: text/event-stream")
    return found


def test_app_has_no_websocket_routes_or_event_streams() -> None:
    assert push_channel_uses(ROOT / "app") == []


@pytest.mark.parametrize(
    "source",
    [
        "@router.websocket('/live')\nasync def live(ws): ...\n",
        "r = StreamingResponse(g(), media_type='text/event-stream')\n",
    ],
)
def test_push_channel_routes_are_reported(tmp_path: Path, source: str) -> None:
    (tmp_path / "app").mkdir()
    (tmp_path / "app" / "live.py").write_text(source, encoding="utf-8")
    assert len(push_channel_uses(tmp_path / "app")) == 1


# --- 7i doc size budget -------------------------------------------------------------


def _budget(tmp_path: Path, agents_lines: int, architecture: str) -> Path:
    (tmp_path / "docs").mkdir()
    (tmp_path / "AGENTS.md").write_text("line\n" * agents_lines, encoding="utf-8")
    (tmp_path / "docs" / "architecture.md").write_text(architecture, encoding="utf-8")
    return tmp_path


def test_budget_passes_within_limits(tmp_path: Path) -> None:
    root = _budget(tmp_path, 60, "# Architecture\n\n### Amendment rule\n\nEdit in place.\n")
    assert budget_check.check(root) == []


@pytest.mark.parametrize(
    ("agents_lines", "architecture", "expected"),
    [
        (61, "# A\n", "AGENTS.md has 61 lines"),
        (10, "# A\n" + "x" * (60 * 1024), "bytes; the budget is 61440"),
        (10, "# A\n\n## Amendment / changelog 1.175 - REQ-333\n", "amendment/changelog heading"),
        (10, "# A\n\n## 34. Doc changelog\n", "amendment/changelog heading"),
        (10, "# A\n\n## Client preview process amendments (3 Nov)\n", "amendment/changelog"),
    ],
)
def test_budget_fails_over_limits(
    tmp_path: Path, agents_lines: int, architecture: str, expected: str
) -> None:
    errors = budget_check.check(_budget(tmp_path, agents_lines, architecture))
    assert any(expected in error for error in errors), errors
