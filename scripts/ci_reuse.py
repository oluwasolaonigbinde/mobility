#!/usr/bin/env python3
"""Decide whether a coverage-list commit may reuse a finished CI run (D232).

Prints ``base_tip`` always, and ``reuse_run`` and ``reuse_sha`` only when every rule
below holds. Any doubt or error leaves them empty, which means the full run:

- the event is a pull request from this repository;
- since the reused commit of the same pull request only ``coverage/baseline.json``
  changed, with or without ``docs/requests.md``;
- a completed ci.yml pull-request run exists for exactly that commit, in which every
  job passed. Only the coverage policy job may have failed, because a stale list fails
  it and the short run repeats that job in full. A short run has skipped jobs, so it
  can never be reused itself;
- its coverage artifacts still exist and were measured on that commit;
- the base branch has not moved since that run started.

The backend and coverage jobs check the reused artifacts and the changed files again.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from collections.abc import Callable
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts.check_changed_coverage import (
    FULL_SHA,
    PolicyError,
    assert_only_coverage_list_changed,
)

COVERAGE_JOB = "changed-code coverage policy"
# Every job that must be seen passing; the matrix jobs are matched by prefix.
REQUIRED_JOBS = frozenset(
    {
        "reuse check",
        "backend static checks",
        "backend lint · tests",
        "lint · types · unit · contract · build",
        "e2e against the real stack",
        "R59 real-stack release journey",
        "driver app · types · lint · jest",
        "driver app · Android test APK",
    }
)
MATRIX_PREFIXES = ("backend tests · ", "e2e · ")
BACKEND_ARTIFACT = "r17-backend-lcov"
ARTIFACTS = frozenset({BACKEND_ARTIFACT, "r17-frontend-lcov"})
RUNNER_ARTIFACT_PREFIX = "r17-backend-runner-"
# A refreshed list may need a second try; older commits are not worth the API calls.
LOOK_BACK = 5


class NoReuse(Exception):
    """The full run is required; the message says why."""


def _command(*args: str) -> str:
    result = subprocess.run(args, capture_output=True, text=True, check=False)
    if result.returncode:
        raise NoReuse(f"{' '.join(args[:3])} failed: {result.stderr.strip()[:300]}")
    return result.stdout


def _api(path: str) -> dict:
    return json.loads(_command("gh", "api", path))


def _provenance(repository: str, run_id: int) -> dict:
    with tempfile.TemporaryDirectory() as directory:
        _command(
            "gh", "run", "download", str(run_id),
            "--repo", repository, "--name", BACKEND_ARTIFACT, "--dir", directory,
        )  # fmt: skip
        return json.loads((Path(directory) / "backend-provenance.json").read_text())


def check_jobs(jobs: list[dict]) -> None:
    names = [job["name"] for job in jobs]
    if len(names) != len(set(names)):
        raise NoReuse("the earlier run has duplicate job names")
    missing = (REQUIRED_JOBS | {COVERAGE_JOB}) - set(names)
    if missing or not all(any(n.startswith(p) for n in names) for p in MATRIX_PREFIXES):
        raise NoReuse(f"the earlier run lacks jobs: {sorted(missing) or MATRIX_PREFIXES}")
    for job in jobs:
        allowed = {"success", "failure"} if job["name"] == COVERAGE_JOB else {"success"}
        if job["conclusion"] not in allowed:
            raise NoReuse(f"in the earlier run, {job['name']} was {job['conclusion']}")


def check_artifacts(artifacts: list[dict], jobs: list[dict]) -> None:
    live = {item["name"] for item in artifacts if item["expired"] is False}
    runners = sum(job["name"].startswith(MATRIX_PREFIXES[0]) for job in jobs)
    if (
        not ARTIFACTS <= live
        or sum(name.startswith(RUNNER_ARTIFACT_PREFIX) for name in live) != runners
    ):
        raise NoReuse("the earlier run's coverage artifacts are missing or expired")


def candidates(repo_root: Path, base_sha: str) -> list[str]:
    """Recent commits of this pull request with only the coverage list changed since."""
    commits = _command(
        "git", "-C", str(repo_root), "rev-list", "--first-parent", f"{base_sha}..HEAD"
    ).split()
    found = []
    for commit in commits[1 : LOOK_BACK + 1]:
        try:
            assert_only_coverage_list_changed(repo_root, commit)
        except PolicyError as reason:
            print(f"{commit[:8]}: {reason}")
        else:
            found.append(commit)
    return found


def decide(
    *,
    repo_root: Path,
    repository: str,
    head_repository: str,
    branch: str,
    base_sha: str,
    base_tip: str,
    api: Callable[[str], dict] = _api,
    provenance: Callable[[str, int], dict] = _provenance,
) -> tuple[int, str]:
    if head_repository != repository:
        raise NoReuse("the pull request comes from a fork")
    if not FULL_SHA.fullmatch(base_sha) or not FULL_SHA.fullmatch(base_tip):
        raise NoReuse("the base commit is unknown")
    found = candidates(repo_root, base_sha)
    for source in found:
        try:
            run_id = _reusable_run(repository, branch, source, base_tip, api, provenance)
        except NoReuse as reason:
            print(f"{source[:8]}: {reason}")
        else:
            return run_id, source
    raise NoReuse("no earlier commit of this pull request qualifies")


def _reusable_run(
    repository: str,
    branch: str,
    source: str,
    base_tip: str,
    api: Callable[[str], dict],
    provenance: Callable[[str, int], dict],
) -> int:
    listed = _all(
        api(
            f"repos/{repository}/actions/workflows/ci.yml/runs"
            f"?head_sha={source}&event=pull_request&per_page=100"
        ),
        "workflow_runs",
    )
    runs = [
        run
        for run in listed
        if run["head_sha"] == source
        and run["event"] == "pull_request"
        and run["path"] == ".github/workflows/ci.yml"
        and run["head_branch"] == branch
        and run["head_repository"]["full_name"] == repository
    ]
    if not runs:
        raise NoReuse("it has no CI run")
    # Newest only: an older pass never outvotes a newer failure or an unfinished run.
    run = max(runs, key=lambda item: item["id"])
    if run["status"] != "completed":
        raise NoReuse("its CI run has not finished")
    prefix = f"repos/{repository}/actions/runs/{run['id']}"
    jobs = _all(api(f"{prefix}/jobs?per_page=100"), "jobs")
    check_jobs(jobs)
    check_artifacts(_all(api(f"{prefix}/artifacts?per_page=100"), "artifacts"), jobs)
    measured = provenance(repository, run["id"])
    if measured.get("candidate_sha") != source:
        raise NoReuse("its coverage belongs to another commit")
    if measured.get("base_tip") != base_tip:
        raise NoReuse("the base branch has moved since its CI run")
    return run["id"]


def _all(page: dict, key: str) -> list[dict]:
    if page["total_count"] != len(page[key]):
        raise NoReuse(f"the list of {key} is incomplete")
    return page[key]


def main() -> int:
    repository = os.environ["GITHUB_REPOSITORY"]
    outputs = {"reuse_run": "", "reuse_sha": "", "base_tip": ""}
    try:
        if os.environ.get("GITHUB_EVENT_NAME") != "pull_request":
            raise NoReuse("only pull requests may reuse a run")
        base_ref = f"refs/heads/{os.environ['BASE_REF']}"
        outputs["base_tip"] = (_command("git", "ls-remote", "origin", base_ref).split() or [""])[0]
        run_id, source = decide(
            repo_root=Path.cwd(),
            repository=repository,
            head_repository=os.environ["HEAD_REPOSITORY"],
            branch=os.environ["HEAD_BRANCH"],
            base_sha=os.environ["BASE_SHA"],
            base_tip=outputs["base_tip"],
        )
        outputs.update(reuse_run=str(run_id), reuse_sha=source)
        print(f"Only the coverage list changed: reusing run {run_id} of {source}.")
    except (NoReuse, PolicyError, KeyError, TypeError, ValueError, OSError) as reason:
        print(f"Full run: {type(reason).__name__}: {reason}")
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        output.writelines(f"{name}={value}\n" for name, value in outputs.items())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
