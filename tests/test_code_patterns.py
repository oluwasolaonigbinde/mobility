"""The REQ-430 checks: each rule flags its bug and passes the fix."""

from __future__ import annotations

import textwrap
from pathlib import Path

import pytest

from scripts import check_code_patterns as patterns
from scripts import check_openapi_audience as audience


def rules(path: str, source: str) -> list[str]:
    return [finding.rule for finding in patterns.check_source(path, textwrap.dedent(source))]


CASES = [
    (
        "silent-broad-except",
        "app/jobs/example.py",
        """
        def run():
            try:
                work()
            except Exception:
                failed = True
        """,
        """
        def run():
            try:
                work()
            except Exception as exc:
                report_unexpected(exc)
            try:
                work()
            except Exception:
                logger.exception("event=work_failed")
            try:
                work()
            except Exception:
                raise
            try:
                work()
            except ValueError:
                failed = True
        """,
    ),
    (
        "rollback-on-conflict",
        "app/services/example.py",
        """
        async def save(session):
            try:
                await session.flush()
            except IntegrityError:
                await session.rollback()
                raise
        """,
        """
        async def save(session):
            try:
                async with session.begin_nested():
                    await session.flush()
            except IntegrityError:
                raise AppError("DUPLICATE")

        async def finish(session):
            try:
                await session.flush()
                await session.commit()
            except IntegrityError:
                await session.rollback()
                raise
        """,
    ),
    (
        "redis-without-timeouts",
        "app/core/example.py",
        """
        client = Redis.from_url(url, socket_timeout=2)
        """,
        """
        client = Redis.from_url(url, socket_connect_timeout=2, socket_timeout=2)
        other = Redis.from_url(url, **options)
        """,
    ),
    (
        "redis-without-timeouts",
        "app/core/example.py",
        """
        client = Redis.from_url(url, socket_connect_timeout=None, socket_timeout=2, **options)
        """,
        """
        client = Redis.from_url(url, socket_timeout=2, **options)
        """,
    ),
    (
        "unbounded-request-body",
        "app/api/v1/example.py",
        """
        async def handler(request):
            return await request.json()
        """,
        """
        async def handler(request):
            async for chunk in request.stream():
                keep(chunk)
        """,
    ),
    (
        "file-config-disables-loggers",
        "alembic/env.py",
        """
        fileConfig(config.config_file_name)
        """,
        """
        fileConfig(config.config_file_name, disable_existing_loggers=False)
        """,
    ),
    (
        "second-admin-check",
        "app/services/example.py",
        """
        async def _require_active_admin(session, user_id): ...
        """,
        """
        async def create_active_admin_notices(session): ...
        """,
    ),
    (
        "query-between-row-fields",
        "app/services/example.py",
        """
        async def accept(session, row):
            row.status = "accepted"
            row.accepted_at = None if late else await database_clock(session)

        async def close(session, row):
            row.status = "closed"
            closed_at = await database_clock(session)
            row.closed_at = closed_at
        """,
        """
        async def accept(session, row):
            accepted_at = await database_clock(session)
            row.status = "accepted"
            row.accepted_at = accepted_at
        """,
    ),
    (
        "timing-assertion",
        "tests/test_example.py",
        """
        def test_fast():
            started = time.perf_counter()
            work()
            elapsed = time.perf_counter() - started
            assert elapsed < 1.0
        """,
        """
        def test_counted():
            started = time.perf_counter()
            calls = work()
            assert calls == 3
        """,
    ),
    (
        "hardcoded-inventory",
        "tests/test_example.py",
        """
        EXPECTED_ALEMBIC_HEAD = "0074_trip_evidence_manifest"

        def test_inventory():
            assert scripts.get_heads() == ["0102_driver_agreement_acceptance"]
            assert len(revisions) == 102
            assert len(WorkerSettings.cron_jobs) == 26
        """,
        """
        def test_inventory():
            assert len(scripts.get_heads()) == 1
            assert len(stuck_crons) == 1
            command.upgrade(config, "0102_driver_agreement_acceptance")
        """,
    ),
]


@pytest.mark.parametrize(
    ("rule", "path", "bad", "good"),
    CASES,
    ids=[f"{index}-{case[0]}" for index, case in enumerate(CASES)],
)
def test_rule_flags_the_bug_and_passes_the_fix(rule: str, path: str, bad: str, good: str) -> None:
    assert rule in rules(path, bad)
    assert rules(path, good) == []


def test_every_rule_has_a_case() -> None:
    assert {case[0] for case in CASES} == patterns.RULE_IDS


def test_jobs_and_services_must_report_in_full() -> None:
    logged = """
    def run():
        try:
            work()
        except Exception as exc:
            logger.warning("event=work_failed error_class=%s", type(exc).__name__)
    """
    assert rules("app/jobs/example.py", logged) == ["silent-broad-except"]
    assert rules("app/services/example.py", logged) == ["silent-broad-except"]
    assert rules("app/core/example.py", logged) == []
    status = logged.replace("logger.warning(", "response.raise_for_status(")
    assert rules("app/core/example.py", status) == ["silent-broad-except"]


def test_rules_apply_only_inside_their_folders() -> None:
    bad = "client = Redis.from_url(url)\n"
    assert rules("app/core/example.py", bad) == ["redis-without-timeouts"]
    assert rules("tests/test_example.py", bad) == []
    body = "async def read(request):\n    return await request.body()\n"
    assert rules("app/core/webhook_body.py", body) == []


def test_opt_out_needs_a_known_rule_and_a_reason() -> None:
    flagged = "client = Redis.from_url(url)"
    reason = "a one-off command"
    assert rules("app/x.py", f"{flagged}  # pattern-ok: redis-without-timeouts: {reason}\n") == []
    above = f"# pattern-ok: redis-without-timeouts: {reason}\n{flagged}\n"
    assert rules("app/x.py", above) == []
    assert rules("app/x.py", f"{flagged}  # pattern-ok: redis-without-timeouts: short\n") == [
        "pattern-ok",
        "redis-without-timeouts",
    ]
    assert rules("app/x.py", f"{flagged}  # pattern-ok: no-such-rule: {reason}\n") == [
        "pattern-ok",
        "redis-without-timeouts",
    ]


def test_opt_out_that_silences_nothing_fails() -> None:
    source = "value = 1  # pattern-ok: redis-without-timeouts: a one-off command\n"
    assert rules("app/x.py", source) == ["pattern-ok"]


def test_public_env_must_be_set_in_the_website_image(tmp_path: Path) -> None:
    (tmp_path / "frontend/src").mkdir(parents=True)
    (tmp_path / "frontend/Dockerfile").write_text("ARG NEXT_PUBLIC_API_URL\n")
    page = tmp_path / "frontend/src/page.tsx"
    page.write_text("const a = process.env.NEXT_PUBLIC_API_URL;\n")
    assert patterns.public_env_not_in_image(tmp_path) == []
    page.write_text("const a = process.env.NEXT_PUBLIC_MAP_KEY;\n")
    assert [finding.rule for finding in patterns.public_env_not_in_image(tmp_path)] == [
        "public-env-not-in-image"
    ]


def _spec(path: str, properties: dict) -> dict:
    content = {"application/json": {"schema": {"$ref": "#/components/schemas/Row"}}}
    return {
        "paths": {path: {"get": {"responses": {"200": {"content": content}}}}},
        "components": {"schemas": {"Row": {"properties": properties}}},
    }


def test_non_staff_responses_carry_no_staff_only_fields() -> None:
    leak = {"items": {"type": "array", "items": {"properties": {"reviewed_by_user_id": {}}}}}
    assert audience.check(_spec("/api/v1/driver/jobs", leak)) == [
        "GET /api/v1/driver/jobs > Row.items.reviewed_by_user_id: "
        "staff-only field in a non-staff response"
    ]
    assert audience.check(_spec("/api/v1/advertiser/x", {"cardvert_liability": {}}))
    assert audience.check(_spec("/api/v1/admin/x", leak)) == []
    assert audience.check(_spec("/api/v1/driver/jobs", {"reviewed_at": {}})) == []
