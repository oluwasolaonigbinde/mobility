"""R02 / GOV-003, TST-001, DB-005 — CI selection and real-integration authority.

These are static assertions over `.github/workflows/ci.yml`. They exist because the
defect class is *silence*: a restrictive trigger or a removed service disarms every
downstream gate without any check turning red. The workflow cannot police itself, so
the repository suite polices the workflow.

Push selection (master only) and pull-request selection (every pull request) are pinned by
`tests/test_validate_progress.py::test_ci_runs_for_master_pushes_and_every_pull_request`.
"""

from __future__ import annotations

import asyncio
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest
import yaml
from sqlalchemy import text

REPO_ROOT = Path(__file__).resolve().parents[1]
WORKFLOW_PATH = REPO_ROOT / ".github/workflows/ci.yml"
E2E_COMPOSE_OVERRIDE_PATH = REPO_ROOT / "frontend/e2e/support/docker-compose.e2e.yml"
# MinIO's pinned images are no longer publicly pullable; CI loads checksummed
# exports of the same images from the repository's release.
MINIO_LOADER = "./scripts/ci_load_minio_images.sh"

# Authority the backend job must hand pytest so no real integration can opt itself out.
REQUIRED_BACKEND_ENV = {
    "REQUIRE_REAL_INTEGRATIONS": "1",
    "RUN_LOCAL_FILE_INTEGRATION": "1",
    "RUN_REPORT_STORAGE_LOCAL_INTEGRATION": "1",
}

CANDIDATE_SHA_EXPRESSION = "${{ github.event.pull_request.head.sha || github.sha }}"
AUTHORITY_ENV = "REQUIRE_REAL_INTEGRATIONS"
SKIP_PROBE_ENV = "R02_AUTHORITY_SKIP_PROBE"


def _run_probe(
    nodeid: str,
    *,
    authority: bool,
    database_url: str | None,
    force_skip: bool = False,
    app_database_url: str | None = None,
) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    env.pop("DATABASE_URL", None)
    env.pop("TEST_DATABASE_URL", None)
    env.pop(AUTHORITY_ENV, None)
    env.pop(SKIP_PROBE_ENV, None)
    if authority:
        env[AUTHORITY_ENV] = "1"
    if database_url is not None:
        env["TEST_DATABASE_URL"] = database_url
    if app_database_url is not None:
        env["DATABASE_URL"] = app_database_url
    if force_skip:
        env[SKIP_PROBE_ENV] = "1"

    return subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", nodeid],
        cwd=REPO_ROOT,
        env=env,
        text=True,
        capture_output=True,
        check=False,
    )


@pytest.fixture(scope="module")
def workflow() -> dict:
    return yaml.safe_load(WORKFLOW_PATH.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def triggers(workflow: dict) -> dict:
    # PyYAML resolves the bare key `on` to the boolean True (YAML 1.1 truthiness).
    return workflow[True] if True in workflow else workflow["on"]


def test_all_changes_select_ci_without_path_filters(triggers: dict) -> None:
    assert triggers["push"] == {"branches": ["master"]}
    assert triggers["pull_request"] is None


@pytest.mark.skipif(
    os.environ.get(SKIP_PROBE_ENV) == "1",
    reason="R02 authority-mode skip accounting probe",
)
def test_authority_skip_probe() -> None:
    pass


def test_authority_mode_rejects_a_skipped_integration() -> None:
    result = _run_probe(
        f"{__file__}::test_authority_skip_probe",
        authority=True,
        database_url="postgresql+asyncpg://unused:unused@localhost/unused",
        force_skip=True,
    )

    assert result.returncode == 1, result.stdout + result.stderr
    assert "1 test(s) skipped while REQUIRE_REAL_INTEGRATIONS=1" in result.stdout


@pytest.mark.parametrize("database_url", (None, "sqlite+aiosqlite:///local.db"))
def test_authority_mode_rejects_missing_or_non_postgresql_database(
    database_url: str | None,
) -> None:
    result = _run_probe(
        f"{__file__}::test_authority_skip_probe",
        authority=True,
        database_url=database_url,
    )

    assert result.returncode == 4, result.stdout + result.stderr
    assert "SQLite create_all evidence is not authoritative" in result.stderr


def test_postgis_fixture_probe(postgis_db_sessionmaker) -> None:
    pass


def test_app_database_url_is_never_used_as_a_test_database() -> None:
    # A developer shell or app container exports the app's own DATABASE_URL.
    app_database_url = "postgresql+asyncpg://app:app@127.0.0.1:9/app"

    authority = _run_probe(
        f"{__file__}::test_authority_skip_probe",
        authority=True,
        database_url=None,
        app_database_url=app_database_url,
    )
    local = _run_probe(
        f"{__file__}::test_postgis_fixture_probe",
        authority=False,
        database_url=None,
        app_database_url=app_database_url,
    )

    assert authority.returncode == 4, authority.stdout + authority.stderr
    assert "requires TEST_DATABASE_URL" in authority.stderr
    assert local.returncode == 1, local.stdout + local.stderr
    assert "TEST_DATABASE_URL must configure" in local.stdout


def test_local_postgres_probe(db_sessionmaker) -> None:
    async def probe() -> str:
        async with db_sessionmaker() as session:
            return str((await session.execute(text("SELECT 1"))).scalar_one())

    assert asyncio.run(probe()) == "1"


def test_local_mode_requires_explicit_postgres() -> None:
    result = _run_probe(
        f"{__file__}::test_local_postgres_probe",
        authority=False,
        database_url=None,
    )

    assert result.returncode == 1, result.stdout + result.stderr
    assert "TEST_DATABASE_URL must configure" in result.stdout


def test_backend_job_declares_real_postgis_and_redis_services(workflow: dict) -> None:
    services = workflow["jobs"]["backend_tests"]["services"]

    assert services["db"]["image"].startswith("postgis/postgis:"), services["db"]["image"]
    assert services["redis"]["image"].startswith("redis:"), services["redis"]["image"]


def test_backend_job_starts_real_minio_and_clamav(workflow: dict) -> None:
    """TST-001: MinIO/ClamAV tests must run, not skip for want of infrastructure."""
    steps = yaml.safe_dump(workflow["jobs"]["backend_tests"]["steps"])

    # Pinned in docker-compose.yml; CI must exercise the same images, not a drifted tag.
    assert "minio/minio:RELEASE.2025-07-23T15-54-02Z" in steps
    assert "clamav/clamav:1.4" in steps
    assert "cardvert-private" in steps


def test_e2e_stack_uses_only_explicit_synthetic_disclosure_authority(workflow: dict) -> None:
    boot_step = next(
        step
        for step in workflow["jobs"]["e2e"]["steps"]
        if step.get("name") == "Boot backend (api + PostGIS + Redis)"
    )

    assert boot_step["env"]["COMPOSE_FILE"] == (
        "docker-compose.yml:frontend/e2e/support/docker-compose.e2e.yml"
    )

    override = yaml.safe_load(E2E_COMPOSE_OVERRIDE_PATH.read_text(encoding="utf-8"))
    environment = override["services"]["api"]["environment"]
    assert environment == {"ENVIRONMENT": "test", "F7_SEED_MAX_TRIPS_PER_DAY": "2"}
    default_compose = yaml.safe_load((REPO_ROOT / "docker-compose.yml").read_text(encoding="utf-8"))
    default_environment = default_compose["services"]["api"]["environment"]
    assert default_environment["ENVIRONMENT"] == "local"


def test_backend_job_requires_real_integration_authority(workflow: dict) -> None:
    env = workflow["jobs"]["backend_tests"]["env"]

    for name, value in REQUIRED_BACKEND_ENV.items():
        assert env.get(name) == value, f"backend job must export {name}={value}"

    assert env["TEST_DATABASE_URL"].startswith("postgresql+asyncpg://"), (
        "DB-005: the authoritative backend job must run against real PostgreSQL, "
        "including local verification."
    )
    assert env["REDIS_URL"] == "redis://localhost:6379/0"
    assert env["RATE_LIMIT_TEST_REDIS_URL"] == "redis://localhost:6379/9"
    assert env["ARQ_TEST_REDIS_URL"] == "redis://localhost:6379/8"


def test_backend_job_limits_browser_dependencies_to_the_owning_shard(workflow: dict) -> None:
    steps = workflow["jobs"]["backend_tests"]["steps"]

    setup_node = next(step for step in steps if step.get("uses") == "actions/setup-node@v4")
    browser_condition = "steps.shard_plan.outputs.browser_stack == 'true'"
    assert setup_node["with"] == {
        "node-version-file": "frontend/.nvmrc",
        "cache": "npm",
        "cache-dependency-path": "frontend/package-lock.json",
    }
    assert setup_node["if"] == browser_condition
    for command in (
        "sudo apt-get update && sudo apt-get install --yes jq",
        "npm ci",
        "npx playwright install --with-deps chromium",
    ):
        matching_steps = [step for step in steps if step.get("run") == command]
        assert matching_steps, f"backend job does not provision {command!r}"
        if command.startswith(("npm", "npx")):
            assert matching_steps[0].get("working-directory") == "frontend"
            assert matching_steps[0].get("if") == browser_condition

    plan = next(step for step in steps if step.get("id") == "shard_plan")
    assert 'grep -Fxq -e "tests/test_storage_csp_origin.py"' in plan["run"]
    assert "tests/test_w403b_synthetic_path.py" in plan["run"]
    assert 'echo "browser_stack=true" >> "$GITHUB_OUTPUT"' in plan["run"]
    assert "tests/test_preprod_operations.py" in plan["run"]
    assert 'echo "caddy=true" >> "$GITHUB_OUTPUT"' in plan["run"]


@pytest.mark.parametrize(
    "job_name",
    (
        "backend_static",
        "backend_tests",
        "backend",
        "quality",
        "coverage",
        "e2e",
        "r59_real_stack",
        "driver_app",
        "android_apk",
    ),
)
def test_every_job_binds_evidence_to_the_candidate_sha(workflow: dict, job_name: str) -> None:
    """Evidence from a synthetic merge commit is evidence for a SHA nobody can re-check."""
    steps = workflow["jobs"][job_name]["steps"]

    checkouts = [step for step in steps if str(step.get("uses", "")).startswith("actions/checkout")]
    assert checkouts, f"{job_name} has no checkout step"

    for checkout in checkouts:
        assert checkout.get("with", {}).get("ref") == CANDIDATE_SHA_EXPRESSION, (
            f"{job_name} checks out the default ref; on pull_request that is a merge "
            f"commit, so the run is not exact-SHA evidence for the candidate."
        )

    guards = [
        step for step in steps if step.get("uses") == "./.github/actions/verify-candidate-sha"
    ]
    assert len(guards) == 1
    assert guards[0]["with"] == {"candidate-sha": CANDIDATE_SHA_EXPRESSION}
    assert steps.index(checkouts[0]) < steps.index(guards[0])


def test_e2e_uploads_diagnostics_after_failure_or_cancellation(workflow: dict) -> None:
    steps = workflow["jobs"]["e2e"]["steps"]
    run = next(step for step in steps if step.get("name", "").startswith("Run e2e"))
    upload = next(
        step for step in steps if step.get("with", {}).get("name") == "playwright-report"
    )
    assert run["id"] == "e2e"
    assert steps.index(run) < steps.index(upload)
    assert upload["if"] == (
        "${{ always() && (steps.e2e.outcome == 'failure' || steps.e2e.outcome == 'cancelled') }}"
    )
    assert upload["with"] == {
        "name": "playwright-report",
        "path": "frontend/test-results",
        "retention-days": 7,
    }


def test_backend_matrix_is_ten_disjoint_fail_complete_shards(workflow: dict) -> None:
    job = workflow["jobs"]["backend_tests"]

    assert job["strategy"]["fail-fast"] is False
    assert job["strategy"]["matrix"]["shard"] == list(range(10))
    run = "\n".join(str(step.get("run", "")) for step in job["steps"])
    assert "scripts/pytest_shard.py plan" in run
    assert "--shard-count 10" in run
    assert (
        'coverage run -m pytest --junitxml="$shard_dir/execution.xml" -- "${shard_files[@]}"' in run
    )
    assert "mapfile -t shard_files" in run
    upload = next(step for step in job["steps"] if step.get("uses") == "actions/upload-artifact@v4")
    assert upload["with"]["include-hidden-files"] is True


def test_named_backend_gate_fails_closed_on_any_prerequisite(workflow: dict) -> None:
    job = workflow["jobs"]["backend"]

    assert job["name"] == "backend lint · tests"
    assert job["if"] == "${{ always() }}"
    assert set(job["needs"]) == {"backend_static", "backend_tests"}
    first_step = job["steps"][0]
    assert first_step["name"] == "Require every backend prerequisite"
    assert first_step["env"] == {
        "STATIC_RESULT": "${{ needs.backend_static.result }}",
        "TESTS_RESULT": "${{ needs.backend_tests.result }}",
    }
    assert '!= "success"' in first_step["run"]


def test_backend_aggregate_verifies_manifests_before_combining_coverage(workflow: dict) -> None:
    steps = workflow["jobs"]["backend"]["steps"]
    download = next(step for step in steps if step.get("uses") == "actions/download-artifact@v4")
    assert download["with"] == {
        "pattern": "r17-backend-shard-*",
        "path": "coverage/artifacts/backend",
    }
    combine = next(
        step for step in steps if step.get("name") == "Verify and combine backend coverage shards"
    )["run"]
    assert combine.index("scripts/pytest_shard.py verify") < combine.index("coverage combine")
    assert "--shard-count 10" in combine
    provenance = next(
        step for step in steps if step.get("name") == "Record backend coverage producer provenance"
    )["run"]
    for field in ("inventory_sha256", "inventory_nodeid_count", "shards"):
        assert field in provenance


def test_preprod_tests_execute_only_inside_authoritative_matrix(workflow: dict) -> None:
    static_steps = yaml.safe_dump(workflow["jobs"]["backend_static"]["steps"])
    aggregate_steps = yaml.safe_dump(workflow["jobs"]["backend"]["steps"])
    matrix_steps = yaml.safe_dump(workflow["jobs"]["backend_tests"]["steps"])

    assert "scripts/verify_preprod.sh --static-only" in static_steps
    assert "coverage run -m pytest" not in static_steps
    assert "pytest -q" not in static_steps
    assert "coverage run -m pytest" not in aggregate_steps
    assert "pytest -q" not in aggregate_steps
    assert matrix_steps.count("coverage run -m pytest") == 1
    verify_preprod = (REPO_ROOT / "scripts/verify_preprod.sh").read_text()
    assert "--static-only" in verify_preprod
    assert (
        "tests/test_preprod_operations.py tests/test_w403a_release_preparation.py" in verify_preprod
    )


@pytest.mark.parametrize(
    "job,step_name,startup",
    [
        ("backend_tests", "Start real MinIO", "docker run"),
        (
            "r59_real_stack",
            "Run the isolated real-stack release journey",
            "./scripts/run_r59_real_stack.sh",
        ),
    ],
)
def test_backend_loads_identical_minio_images_before_startup(
    workflow: dict,
    job: str,
    step_name: str,
    startup: str,
) -> None:
    step = next(s for s in workflow["jobs"][job]["steps"] if s.get("name") == step_name)
    run = step["run"]
    loader_command = re.search(rf"(?m)^[ \t]*{re.escape(MINIO_LOADER)}(?:[ \t]|$)", run)
    startup_command = re.search(rf"(?m)^[ \t]*{re.escape(startup)}(?:[ \t]|$)", run)
    assert loader_command is not None, "pinned image loader must execute"
    assert startup_command is not None, "real backend startup command must execute"
    assert loader_command.start() < startup_command.start()


def test_minio_loader_pins_checksummed_exports_of_the_pinned_images() -> None:
    script = (REPO_ROOT / "scripts/ci_load_minio_images.sh").read_text(encoding="utf-8")
    assert "set -euo pipefail" in script
    for export_sha, tag in (
        (
            "8367872214ecc1ca919b7b7e3a28e4e13cfd9b6ca7609b4028dbfa4be03d7610",
            "minio/minio:RELEASE.2025-07-23T15-54-02Z",
        ),
        (
            "ef6be78bd425b192300ad2acc614a9e3d61f805d3d07b0fddc52a64789ecec1a",
            "minio/mc:RELEASE.2025-07-21T05-28-08Z",
        ),
    ):
        assert export_sha in script
        assert tag in script
    assert script.index("sha256sum -c") < script.index("docker load")


def test_backend_provisions_caddy_before_authoritative_tests(workflow):
    steps = workflow["jobs"]["backend_tests"]["steps"]
    commands = "\n".join(step.get("run", "") for step in steps)
    assert commands.index("docker pull caddy:2.8-alpine") < commands.index("coverage run -m pytest")
    caddy = next(
        step
        for step in steps
        if step.get("name") == "Provision Caddy for real CSP and browser checks"
    )
    assert caddy["if"] == "steps.shard_plan.outputs.caddy == 'true'"


def test_e2e_and_r59_start_independently(workflow):
    assert "needs" not in workflow["jobs"]["e2e"]
    assert "needs" not in workflow["jobs"]["r59_real_stack"]
    assert set(workflow["jobs"]["coverage"]["needs"]) == {"backend", "quality"}


def test_ordinary_e2e_provisions_its_implicit_minio_dependency(workflow):
    steps = workflow["jobs"]["e2e"]["steps"]
    run = next(step["run"] for step in steps if step.get("name", "").startswith("Boot backend"))
    assert run.index(MINIO_LOADER) < run.index("docker compose up")


def test_job_timeouts_and_master_concurrency(workflow):
    assert workflow["concurrency"]["cancel-in-progress"] == (
        "${{ github.ref != 'refs/heads/master' }}"
    )
    assert {name: job["timeout-minutes"] for name, job in workflow["jobs"].items()} == {
        "backend_static": 15,
        "backend_tests": 45,
        "backend": 10,
        "quality": 20,
        "coverage": 10,
        "e2e": 30,
        "r59_real_stack": 30,
        "driver_app": 15,
        "android_apk": 45,
    }


def test_clamav_start_and_readiness_are_selected_by_actual_scanner_consumers(workflow):
    steps = workflow["jobs"]["backend_tests"]["steps"]
    plan = next(step for step in steps if step.get("id") == "shard_plan")
    scanner_env_read = "os.environ[" + '"LOCAL_CLAMAV_HOST"]'
    consumers = {
        path.as_posix().removeprefix(REPO_ROOT.as_posix() + "/")
        for path in (REPO_ROOT / "tests").glob("test_*.py")
        if scanner_env_read in path.read_text(encoding="utf-8")
    }
    assert consumers == {
        "tests/test_kyc_local_integration.py",
        "tests/test_campaign_managed_creatives_local_integration.py",
    }
    for name in consumers:
        assert f'"{name}"' in plan["run"]
    assert 'echo "clamav=true" >> "$GITHUB_OUTPUT"' in plan["run"]
    for step in steps:
        if "--name clamav" in step.get("run", "") or "clamdcheck.sh" in step.get("run", ""):
            assert step["if"] == "steps.shard_plan.outputs.clamav == 'true'"
            assert steps.index(plan) < steps.index(step)
    assert "--timings scripts/pytest_shard_durations.json" in plan["run"]


def test_shared_candidate_action_checks_workspace_and_rejects_invalid_sha():
    action = yaml.safe_load(
        (REPO_ROOT / ".github/actions/verify-candidate-sha/action.yml").read_text()
    )
    step = action["runs"]["steps"][0]
    assert action["runs"]["using"] == "composite"
    assert step["shell"] == "bash"
    assert step["working-directory"] == "${{ github.workspace }}"
    assert step["env"] == {"EXPECTED_SHA": "${{ inputs.candidate-sha }}"}
    assert '"$EXPECTED_SHA" != "$actual"' in step["run"]
    assert "exit 1" in step["run"]


def test_dependabot_opens_security_updates_only():
    config = yaml.safe_load((REPO_ROOT / ".github/dependabot.yml").read_text())
    updates = config["updates"]
    assert {u["package-ecosystem"] for u in updates} == {"pip", "npm", "github-actions"}
    for update in updates:
        # A zero limit disables version updates; security updates keep their own limit.
        assert update["open-pull-requests-limit"] == 0
        # An ignore rule would also suppress a security fix that needs that version.
        assert "ignore" not in update
        for group in update.get("groups", {}).values():
            assert group["applies-to"] == "security-updates"
            assert "update-types" not in group
