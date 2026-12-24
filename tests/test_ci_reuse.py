"""D232 / REQ-426: a run is reused only for a commit that just refreshes the coverage list."""

from __future__ import annotations

import copy
import subprocess
from pathlib import Path

import pytest
import yaml

from scripts import ci_reuse
from scripts.check_changed_coverage import REUSE_PATHS

ROOT = Path(__file__).resolve().parents[1]
REPOSITORY = "owner/repo"
BRANCH = "req1/work"
TIP = "b" * 40
RUN = 77


def _git(repo: Path, *args: str) -> str:
    return subprocess.run(
        ["git", "-C", str(repo), *args], check=True, capture_output=True, text=True
    ).stdout.strip()


def _commit(repo: Path, message: str, **files: str) -> str:
    for name, content in files.items():
        path = repo / name.replace("__", "/").replace("_dot_", ".")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
    _git(repo, "add", "-A")
    _git(repo, "commit", "--quiet", "--allow-empty", "-m", message)
    return _git(repo, "rev-parse", "HEAD")


LIST = "coverage__baseline_dot_json"
REGISTER = "docs__requests_dot_md"
CODE = "app__code_dot_py"


def _history(repo: Path) -> tuple[Path, str, str]:
    _git(repo, "init", "--quiet")
    _git(repo, "config", "user.email", "test@example.com")
    _git(repo, "config", "user.name", "Reuse Test")
    base = _commit(repo, "base", **{LIST: "1", REGISTER: "1", CODE: "1"})
    return repo, base, _commit(repo, "measured", **{CODE: "2"})


@pytest.fixture
def history(tmp_path: Path) -> tuple[Path, str, str]:
    """A base, then one pull-request commit that was measured in full."""
    return _history(tmp_path)


@pytest.fixture(scope="module")
def refreshed(tmp_path_factory) -> tuple[Path, str, str]:
    """The same, then a commit that qualifies; for tests that only read the repository."""
    repo, base, source = _history(tmp_path_factory.mktemp("refreshed"))
    _commit(repo, "refresh", **{LIST: "2"})
    return repo, base, source


class GitHub:
    """The API answers for one finished run in which only the coverage check failed."""

    def __init__(self, source: str) -> None:
        names = [*sorted(ci_reuse.REQUIRED_JOBS), "backend tests · runner 0", "e2e · chromium"]
        self.runs = {
            source: [
                {
                    "id": RUN,
                    "head_sha": source,
                    "event": "pull_request",
                    "path": ".github/workflows/ci.yml",
                    "head_branch": BRANCH,
                    "head_repository": {"full_name": REPOSITORY},
                    "status": "completed",
                }
            ]
        }
        self.jobs = [{"name": name, "conclusion": "success"} for name in names]
        self.jobs.append({"name": ci_reuse.COVERAGE_JOB, "conclusion": "failure"})
        self.artifacts = [
            {"name": name, "expired": False}
            for name in (*sorted(ci_reuse.ARTIFACTS), "r17-backend-runner-0")
        ]
        self.provenance = {"candidate_sha": source, "base_tip": TIP}

    def api(self, path: str) -> dict:
        if "/jobs" in path:
            key, rows = "jobs", self.jobs
        elif "/artifacts" in path:
            key, rows = "artifacts", self.artifacts
        else:
            source = path.split("head_sha=")[1].split("&")[0]
            key, rows = "workflow_runs", self.runs.get(source, [])
        return {"total_count": len(rows), key: copy.deepcopy(rows)}

    def job(self, name: str) -> dict:
        return next(job for job in self.jobs if job["name"] == name)


def _decide(repo: Path, base: str, github: GitHub, **overrides) -> tuple[int, str]:
    arguments = {
        "repo_root": repo,
        "repository": REPOSITORY,
        "head_repository": REPOSITORY,
        "branch": BRANCH,
        "base_sha": base,
        "base_tip": TIP,
        "api": github.api,
        "provenance": lambda repository, run_id: github.provenance,
    }
    return ci_reuse.decide(**{**arguments, **overrides})


@pytest.mark.parametrize("coverage_result", ["failure", "success"])
@pytest.mark.parametrize("files", [{LIST: "2"}, {LIST: "2", REGISTER: "2"}])
def test_a_refreshed_list_reuses_the_measured_run(history, files, coverage_result) -> None:
    repo, base, source = history
    _commit(repo, "refresh", **files)
    github = GitHub(source)
    github.job(ci_reuse.COVERAGE_JOB)["conclusion"] = coverage_result
    assert _decide(repo, base, github) == (RUN, source)


def test_a_second_refresh_reaches_back_to_the_full_run(history) -> None:
    repo, base, source = history
    _commit(repo, "wrong list", **{LIST: "2"})
    _commit(repo, "right list", **{LIST: "3"})
    assert _decide(repo, base, GitHub(source)) == (RUN, source)


@pytest.mark.parametrize(
    "files",
    [
        {},
        {REGISTER: "2"},
        {CODE: "3"},
        {LIST: "2", CODE: "3"},
        {LIST: "2", "docs__decisions-log_dot_md": "new"},
        {LIST: "2", "tests__test_new_dot_py": "new"},
        {LIST: "2", "_dot_github__workflows__ci_dot_yml": "new"},
    ],
)
def test_any_other_change_needs_the_full_run(history, files) -> None:
    repo, base, source = history
    _commit(repo, "change", **files)
    with pytest.raises(ci_reuse.NoReuse, match="no earlier commit"):
        _decide(repo, base, GitHub(source))


@pytest.mark.parametrize("change", ["delete", "mode", "symlink"])
def test_the_list_must_be_an_ordinary_edit(history, change) -> None:
    repo, base, source = history
    path = repo / "coverage/baseline.json"
    if change == "mode":
        path.chmod(0o755)
    else:
        path.unlink()
        if change == "symlink":
            path.symlink_to("../app/code.py")
    _commit(repo, change)
    with pytest.raises(ci_reuse.NoReuse, match="no earlier commit"):
        _decide(repo, base, GitHub(source))


def test_a_commit_from_the_base_branch_is_never_the_source(history) -> None:
    repo, _, source = history
    _commit(repo, "refresh", **{LIST: "2"})
    with pytest.raises(ci_reuse.NoReuse, match="no earlier commit"):
        _decide(repo, source, GitHub(source))


def _no_run(github: GitHub) -> None:
    github.runs = {}


def _newer_unfinished_run(github: GitHub) -> None:
    (rows,) = github.runs.values()
    rows.append({**rows[0], "id": RUN + 1, "status": "in_progress"})


def _run_field(field: str, value: object):
    def change(github: GitHub) -> None:
        (rows,) = github.runs.values()
        rows[0][field] = value

    return change


def _job_result(name: str, conclusion: str | None):
    return lambda github: github.job(name).update(conclusion=conclusion)


def _without_job(name: str):
    return lambda github: github.jobs.remove(github.job(name))


def _without_artifact(name: str):
    def change(github: GitHub) -> None:
        github.artifacts = [item for item in github.artifacts if item["name"] != name]

    return change


@pytest.mark.parametrize(
    "break_it",
    [
        _no_run,
        _newer_unfinished_run,
        _run_field("status", "in_progress"),
        _run_field("event", "push"),
        _run_field("path", ".github/workflows/other.yml"),
        _run_field("head_branch", "someone/else"),
        _run_field("head_repository", {"full_name": "fork/repo"}),
        *(_job_result(name, "failure") for name in sorted(ci_reuse.REQUIRED_JOBS)),
        _job_result("backend tests · runner 0", "failure"),
        _job_result("backend tests · runner 0", "skipped"),
        _job_result("e2e · chromium", "cancelled"),
        _job_result("R59 real-stack release journey", None),
        _job_result(ci_reuse.COVERAGE_JOB, "skipped"),
        _without_job("backend tests · runner 0"),
        _without_job("e2e · chromium"),
        _without_job("driver app · Android test APK"),
        _without_job(ci_reuse.COVERAGE_JOB),
        lambda github: github.jobs.append(github.jobs[0]),
        *(_without_artifact(n) for n in (*sorted(ci_reuse.ARTIFACTS), "r17-backend-runner-0")),
        lambda github: github.artifacts[0].update(expired=True),
        lambda github: github.provenance.update(candidate_sha="c" * 40),
        lambda github: github.provenance.update(base_tip="c" * 40),
        lambda github: github.provenance.pop("base_tip"),
    ],
)
def test_any_doubt_about_the_earlier_run_needs_the_full_run(refreshed, break_it) -> None:
    repo, base, source = refreshed
    github = GitHub(source)
    assert _decide(repo, base, github) == (RUN, source)
    break_it(github)
    with pytest.raises(ci_reuse.NoReuse):
        _decide(repo, base, github)


@pytest.mark.parametrize(
    "override", [{"head_repository": "fork/repo"}, {"base_tip": ""}, {"base_sha": "master"}]
)
def test_forks_and_an_unknown_base_need_the_full_run(refreshed, override) -> None:
    repo, base, source = refreshed
    with pytest.raises(ci_reuse.NoReuse):
        _decide(repo, base, GitHub(source), **override)


def test_a_truncated_job_list_needs_the_full_run(refreshed) -> None:
    repo, base, source = refreshed
    github = GitHub(source)

    def truncated(path: str) -> dict:
        page = github.api(path)
        return {**page, "total_count": page["total_count"] + 1}

    with pytest.raises(ci_reuse.NoReuse):
        _decide(repo, base, github, api=truncated)


@pytest.mark.parametrize("event", ["push", "pull_request"])
def test_errors_and_pushes_answer_with_an_empty_run(tmp_path, monkeypatch, event) -> None:
    output = tmp_path / "output"
    monkeypatch.setenv("GITHUB_REPOSITORY", REPOSITORY)
    monkeypatch.setenv("GITHUB_EVENT_NAME", event)
    monkeypatch.setenv("GITHUB_OUTPUT", str(output))
    monkeypatch.delenv("BASE_REF", raising=False)
    assert ci_reuse.main() == 0
    assert output.read_text() == "reuse_run=\nreuse_sha=\nbase_tip=\n"


def test_the_job_names_it_requires_are_the_workflow_job_names() -> None:
    jobs = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())["jobs"]
    names = {job["name"] for job in jobs.values()}
    matrix = {name for name in names if "${{" in name}
    assert names - matrix == ci_reuse.REQUIRED_JOBS | {ci_reuse.COVERAGE_JOB}
    assert all(name.startswith(ci_reuse.MATRIX_PREFIXES) for name in matrix)
    assert len(matrix) == len(ci_reuse.MATRIX_PREFIXES)


def test_no_test_reads_a_file_that_a_reused_run_may_change() -> None:
    """If a test read one of these, its result could change without the test running."""
    for path in (ROOT / "tests").rglob("*.py"):
        source = path.read_text(encoding="utf-8")
        for name in REUSE_PATHS:
            for written in (name, '" / "'.join(name.split("/"))):
                for root in ("ROOT", "REPO_ROOT", "REPOSITORY"):
                    assert f'{root} / "{written}"' not in source, f"{path.name} reads {name}"
