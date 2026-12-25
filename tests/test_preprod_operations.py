from __future__ import annotations

import ipaddress
import json
import os
import stat
import subprocess
from pathlib import Path

import pytest
from long_trip_end import BATCH_COUNT, fixed_trip_end_body
from native_driver_edge import (
    NATIVE_PAIRS,
    SAMPLE_ID,
    SAMPLE_JOIN_CODE,
    SMALL_BODY_LIMIT,
    SPOOFED_HEADERS,
    TRIP_END_BODY_LIMIT,
    TRIP_END_PATH,
    LiveEdge,
    concrete,
    live_edge,
)
from test_w403a_release_preparation import production_model

from app.schemas.trips import TripEndRequest

ROOT = Path(__file__).resolve().parents[1]
DEVELOPMENT_COMPOSE = ROOT / "docker-compose.yml"
PRODUCTION_COMPOSE = ROOT / "docker-compose.production.yml"
STAGING_ENV = ROOT / "production.env.example"


def compose_config(
    *, profiles: tuple[str, ...] = (), environment: dict[str, str] | None = None
) -> dict:
    return production_model(profiles=profiles, overrides=environment)


def test_production_render_has_one_public_edge_and_no_development_mounts() -> None:
    model = compose_config()
    services = model["services"]

    assert set(services) == {"api", "clamav", "db", "edge", "frontend", "redis", "worker"}
    assert [port["published"] for port in services["edge"]["ports"]] == ["80", "443", "443"]
    assert all(not service.get("ports") for name, service in services.items() if name != "edge")
    assert services["api"]["command"] == [
        "uvicorn",
        "app.main:app",
        "--host",
        "0.0.0.0",
        "--port",
        "8000",
        "--no-access-log",
    ]
    assert services["api"]["environment"]["WEB_CONCURRENCY"] == "2"
    assert services["api"]["depends_on"]["clamav"]["condition"] == "service_healthy"
    assert set(services["clamav"]["networks"]) == {"data", "egress"}
    assert services["api"].get("volumes") is None
    assert all(service["restart"] == "unless-stopped" for service in services.values())
    assert all("build" not in service for service in services.values())
    assert all("@sha256:" in service["image"] for service in services.values())
    assert services["api"]["read_only"] is True
    assert services["worker"]["read_only"] is True
    assert services["frontend"]["read_only"] is True
    assert services["frontend"]["tmpfs"] == [
        "/tmp:rw,noexec,nosuid,size=32m",
        "/app/.next/cache:rw,noexec,nosuid,size=64m,mode=1777",
    ]
    assert services["frontend"]["environment"]["LOGIN_RATE_LIMIT_RELAY_CLIENT_IP_HEADER"] == "true"
    assert services["api"]["environment"]["LOGIN_RATE_LIMIT_TRUST_CLIENT_IP_HEADER"] == "true"
    assert (
        services["api"]["environment"]["LOGIN_RATE_LIMIT_TRUSTED_PROXY_CIDRS"]
        == "10.255.254.10/32,10.255.254.20/32"
    )
    assert services["frontend"]["networks"]["app"]["ipv4_address"] == "10.255.254.10"
    assert services["edge"]["networks"]["app"]["ipv4_address"] == "10.255.254.20"
    assert model["networks"]["app"]["ipam"]["config"] == [{"subnet": "10.255.254.0/24"}]
    assert services["api"]["environment"]["ALLOW_DEMO_SEED"] == "false"
    assert services["api"]["environment"]["PRIVACY_LEGAL_APPROVAL_REFERENCE"] == ""
    assert model["networks"]["app"]["internal"] is True
    assert model["networks"]["data"]["internal"] is True
    assert model["networks"]["edge"].get("internal", False) is False
    assert model["networks"]["egress"].get("internal", False) is False
    assert "egress" in services["api"]["networks"]
    assert "egress" in services["frontend"]["networks"]
    assert services["api"]["networks"]["egress"]["gw_priority"] == 1
    assert services["frontend"]["networks"]["egress"]["gw_priority"] == 1
    assert "egress" not in services["db"]["networks"]
    assert "egress" not in services["redis"]["networks"]


def test_trusted_client_ip_uses_the_exact_frontend_and_edge_peers() -> None:
    model = compose_config()
    services = model["services"]

    assert services["frontend"]["networks"]["app"]["ipv4_address"] == "10.255.254.10"
    assert services["edge"]["networks"]["app"]["ipv4_address"] == "10.255.254.20"
    assert (
        services["api"]["environment"]["LOGIN_RATE_LIMIT_TRUSTED_PROXY_CIDRS"]
        == "10.255.254.10/32,10.255.254.20/32"
    )
    # Registration believes the frontend and the edge (D177, D216): each website
    # or app applicant is limited by their own address.
    assert (
        services["api"]["environment"]["DRIVER_REGISTRATION_RATE_LIMIT_TRUST_CLIENT_IP_HEADER"]
        == "true"
    )
    assert (
        services["api"]["environment"]["DRIVER_REGISTRATION_RATE_LIMIT_TRUSTED_PROXY_CIDRS"]
        == "10.255.254.10/32,10.255.254.20/32"
    )
    # Every other service on the private network keeps a dynamic address.
    assert all(
        not (service["networks"].get("app") or {}).get("ipv4_address")
        for name, service in services.items()
        if name not in {"frontend", "edge"}
    )


def test_worker_is_mandatory_and_migration_remains_explicit() -> None:
    model = compose_config(profiles=("worker", "release"))

    assert model["services"]["worker"].get("profiles") is None
    assert model["services"]["worker"]["image"] == model["services"]["api"]["image"]
    assert model["services"]["migrate"]["image"] == model["services"]["api"]["image"]
    assert model["services"]["worker"].get("ports") is None
    assert model["services"]["worker"].get("volumes") is None
    assert model["services"]["migrate"]["profiles"] == ["release"]
    assert model["services"]["migrate"]["command"] == ["alembic", "upgrade", "head"]
    assert model["services"]["migrate"]["restart"] == "no"
    assert "egress" in model["services"]["worker"]["networks"]
    assert "egress" in model["services"]["migrate"]["networks"]


def test_healthchecks_and_dependencies_are_rendered() -> None:
    services = compose_config()["services"]

    assert "sslmode=verify-full" in services["db"]["healthcheck"]["test"][1]
    assert "sslrootcert=/run/secrets/postgres_tls_ca" in services["db"]["healthcheck"]["test"][1]
    assert "redis-cli" in services["redis"]["healthcheck"]["test"][1]
    assert "--tls" in services["redis"]["healthcheck"]["test"][1]
    assert "--cacert /run/secrets/redis_tls_ca" in services["redis"]["healthcheck"]["test"][1]
    assert "/api/v1/health/ready" in services["api"]["healthcheck"]["test"][-1]
    assert "timeout=6" in services["api"]["healthcheck"]["test"][-1]
    assert services["api"]["healthcheck"]["interval"] == "30s"
    assert services["api"]["healthcheck"]["timeout"] == "8s"
    assert "/login" in services["frontend"]["healthcheck"]["test"][-1]
    assert services["frontend"]["depends_on"]["api"]["condition"] == "service_healthy"
    assert services["edge"]["depends_on"]["frontend"]["condition"] == "service_healthy"
    assert "arq" in services["worker"]["healthcheck"]["test"]


def test_development_compose_preserves_reload_mounts_profiles_and_ports() -> None:
    result = subprocess.run(
        [
            "docker",
            "compose",
            "-f",
            "docker-compose.yml",
            "--profile",
            "full",
            "config",
            "--format",
            "json",
        ],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    services = json.loads(result.stdout)["services"]

    assert "--reload" in services["api"]["command"]
    assert any(volume["target"] == "/app" for volume in services["api"]["volumes"])
    assert services["api"]["ports"][0]["published"] == "8000"
    assert services["frontend"]["ports"][0]["published"] == "3100"
    assert services["db"]["ports"][0]["published"] == "5433"
    assert services["redis"]["ports"][0]["published"] == "6379"


@pytest.mark.parametrize(
    "missing",
    [
        "EDGE_HOSTNAME",
        "POSTGRES_PASSWORD",
        "POSTGRES_TLS_CA_FILE",
        "POSTGRES_TLS_CERT_FILE",
        "POSTGRES_TLS_KEY_FILE",
        "DATABASE_URL",
        "REDIS_PASSWORD",
        "REDIS_TLS_CA_FILE",
        "REDIS_TLS_CERT_FILE",
        "REDIS_TLS_KEY_FILE",
        "REDIS_URL",
        "JWT_SECRET_KEY",
        "PAYOUT_CRYPTO_KEYRING_B64",
    ],
)
def test_production_render_fails_clearly_when_required_value_is_missing(
    tmp_path: Path, missing: str
) -> None:
    with pytest.raises(subprocess.CalledProcessError) as failure:
        production_model(overrides={missing: ""})
    assert f"{missing} is required" in failure.value.stderr


def _write_executable(path: Path, contents: str) -> None:
    path.write_text(contents)
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


def _smoke_environment(tmp_path: Path, *, failure: str = "") -> tuple[dict[str, str], Path]:
    binaries = tmp_path / "bin"
    binaries.mkdir()
    _write_executable(
        binaries / "curl",
        """#!/usr/bin/env bash
[[ "${SMOKE_FAILURE:-}" != frontend ]] || exit 22
[[ "$*" != *"--head"* ]] || {
  printf 'HTTP/2 200\r\n'
  printf 'strict-transport-security: max-age=31536000; includeSubDomains\r\n\r\n'
}
exit 0
""",
    )
    _write_executable(
        binaries / "docker",
        """#!/usr/bin/env bash
case "$*" in
  *"alembic heads"*)
    echo "synthetic_head (head)"
    [[ "${SMOKE_FAILURE:-}" != multihead ]] || echo "other_head (head)"
    ;;
  *"alembic current"*)
    [[ "${SMOKE_FAILURE:-}" != revision ]] && echo "synthetic_head (head)" || echo "synthetic_old"
    ;;
  *"redis-cli"*)
    [[ "${SMOKE_FAILURE:-}" != redis ]] && echo "PONG" || exit 1
    ;;
  *"/api/v1/health/ready"*)
    [[ "${SMOKE_FAILURE:-}" != api ]] || exit 1
    ;;
  *"/api/v1/auth/login"*)
    request="$(cat)"
    [[ "${SMOKE_FAILURE:-}" != login ]] || {
      echo "ERROR: login failed with HTTP 401" >&2
      exit 1
    }
    ;;
esac
""",
    )
    environment = os.environ.copy()
    environment.update(
        {
            "PATH": f"{binaries}:{environment['PATH']}",
            "COMPOSE_ENV_FILE": str(STAGING_ENV),
            "SMOKE_BASE_URL": "https://staging.invalid",
            "SMOKE_FAILURE": failure,
            "TMPDIR": str(tmp_path / "tmp"),
        }
    )
    Path(environment["TMPDIR"]).mkdir()
    return environment, Path(environment["TMPDIR"])


def _run_smoke(
    tmp_path: Path, *, failure: str = "", password: str = "NeverPrintThis123!"
) -> subprocess.CompletedProcess:
    environment, _ = _smoke_environment(tmp_path, failure=failure)
    return subprocess.run(
        [
            str(ROOT / "scripts/release_smoke.sh"),
            "--email",
            "smoke@example.invalid",
            "--password-stdin",
        ],
        cwd=ROOT,
        env=environment,
        input=f"{password}\n",
        capture_output=True,
        text=True,
    )


def test_smoke_success_redacts_secrets_and_cleans_temporary_files(tmp_path: Path) -> None:
    password = "NeverPrintThis123!"
    result = _run_smoke(tmp_path, password=password)

    assert result.returncode == 0, result.stderr
    assert "Release smoke passed." in result.stdout
    assert password not in result.stdout + result.stderr
    assert not any((tmp_path / "tmp").iterdir())


def test_smoke_uses_the_base_and_production_compose_files() -> None:
    smoke = (ROOT / "scripts/release_smoke.sh").read_text()

    assert 'compose=(docker compose -f "${COMPOSE_PRODUCTION_FILE}"' in smoke
    assert 'if [[ -n "${COMPOSE_BASE_FILE}" ]]' in smoke
    assert "redis-cli --no-auth-warning --tls" in smoke
    assert "--cacert /run/secrets/redis_tls_ca -h redis -p 6379 ping" in smoke


def test_backup_directory_can_be_isolated_for_restore_rehearsals() -> None:
    backup = (ROOT / "scripts/db_backup.sh").read_text()
    runbook = (ROOT / "docs/runbook.md").read_text()

    assert 'BACKUP_DIR="${BACKUP_DIR:-${REPO_ROOT}/backups}"' in backup
    assert 'BACKUP_DIR="$(mktemp -d /tmp/mobility-restore-drill-backups.' in runbook
    assert "export BACKUP_DIR" in runbook
    assert "down -v --remove-orphans" in runbook
    assert "awk 'NF {count++} END {print count+0}'" in runbook
    assert '"$CODE_HEADS"' in runbook
    assert '"$DB_CURRENTS"' in runbook


@pytest.mark.parametrize("failure", ["frontend", "api", "revision", "redis", "login", "multihead"])
def test_smoke_failure_is_clear_redacted_and_cleans_up(tmp_path: Path, failure: str) -> None:
    password = "FailureSecret456!"
    result = _run_smoke(tmp_path, failure=failure, password=password)

    assert result.returncode != 0
    assert password not in result.stdout + result.stderr
    assert not any((tmp_path / "tmp").iterdir())


def test_smoke_copies_password_file_and_leaves_the_source_untouched(tmp_path: Path) -> None:
    environment, temp_directory = _smoke_environment(tmp_path)
    password_file = tmp_path / "operator-password"
    password_file.write_text("ProtectedSource789!")
    password_file.chmod(0o400)

    result = subprocess.run(
        [
            str(ROOT / "scripts/release_smoke.sh"),
            "--email",
            "smoke@example.invalid",
            "--password-file",
            str(password_file),
        ],
        cwd=ROOT,
        env=environment,
        capture_output=True,
        text=True,
    )

    assert result.returncode == 0, result.stderr
    assert stat.S_IMODE(password_file.stat().st_mode) == 0o400
    assert "ProtectedSource789!" not in result.stdout + result.stderr
    assert not any(temp_directory.iterdir())


def test_smoke_rejects_missing_credentials_without_starting_checks(tmp_path: Path) -> None:
    environment, temp_directory = _smoke_environment(tmp_path)
    result = subprocess.run(
        [str(ROOT / "scripts/release_smoke.sh"), "--email", "smoke@example.invalid"],
        cwd=ROOT,
        env=environment,
        capture_output=True,
        text=True,
    )

    assert result.returncode == 2
    assert "password input method is required" in result.stderr
    assert not any(temp_directory.iterdir())


def test_caddy_replaces_forwarding_headers_from_the_socket_peer() -> None:
    caddyfile = (ROOT / "Caddyfile").read_text()

    assert "header_up -X-Forwarded-For" in caddyfile
    assert "header_up X-Client-IP {http.request.remote.host}" in caddyfile
    assert "reverse_proxy frontend:3000" in caddyfile


def test_caddy_adapt_does_not_generate_literal_off_issuer_email() -> None:
    result = subprocess.run(
        [
            "docker",
            "run",
            "--rm",
            "-e",
            "EDGE_HOSTNAME=staging.example.invalid",
            "-v",
            f"{ROOT / 'Caddyfile'}:/etc/caddy/Caddyfile:ro",
            "caddy:2.8-alpine",
            "caddy",
            "adapt",
            "--config",
            "/etc/caddy/Caddyfile",
        ],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    adapted = json.loads(result.stdout)
    server = adapted["apps"]["http"]["servers"]["srv0"]
    assert server["listen"] == [":443"]
    assert server["routes"][0]["match"][0]["host"] == ["staging.example.invalid"]

    def email_values(value: object) -> list[object]:
        if isinstance(value, dict):
            return [
                *([value["email"]] if "email" in value else []),
                *(email for nested in value.values() for email in email_values(nested)),
            ]
        if isinstance(value, list):
            return [email for nested in value for email in email_values(nested)]
        return []

    assert "off" not in email_values(adapted)


def test_restore_quiesces_and_conditionally_restarts_worker() -> None:
    restore = (ROOT / "scripts/db_restore.sh").read_text()

    assert 'readonly WORKER_SERVICE="worker"' in restore
    assert 'if compose_ps_running "${WORKER_SERVICE}"' in restore
    assert "if (( WORKER_WAS_RUNNING == 1 ))" in restore
    assert '--profile worker up -d "${WORKER_SERVICE}"' in restore
    assert 'up -d "${WORKER_SERVICE}" >/dev/null || return' in restore
    assert '"${API_SERVICE}" "${FRONTEND_SERVICE}" "${WORKER_SERVICE}"' in restore


def test_static_preprod_verification_renders_blank_secret_templates() -> None:
    result = subprocess.run(
        ["bash", "scripts/verify_preprod.sh", "--static-only"],
        cwd=ROOT,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr


# --- Native driver route through a real Caddy (D177 / REQ-343) ----------------

ALL_METHODS = ("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS")

# Calls that are never exposed to the app, malformed ids and path tricks.
# None of them may reach the API from the edge.
NOT_NATIVE: tuple[tuple[str, str], ...] = (
    # Never exposed to the app.
    ("GET", "/api/v1/admin/users"),
    ("GET", "/api/v1/admin/campaign-assignments"),
    ("GET", f"/api/v1/admin/campaign-assignments/{SAMPLE_ID}"),
    ("POST", f"/api/v1/admin/campaign-assignments/{SAMPLE_ID}/activate"),
    ("GET", f"/api/v1/admin/campaign-assignments/{SAMPLE_ID}/installation-evidence"),
    ("POST", f"/api/v1/admin/campaign-assignments/{SAMPLE_ID}/files/uploads"),
    ("POST", f"/api/v1/admin/files/{SAMPLE_ID}/download"),
    ("GET", f"/api/v1/advertiser/files/{SAMPLE_ID}"),
    ("GET", "/api/v1/admin/installation-evidence/policy"),
    ("GET", "/api/v1/admin/badge-summary"),
    ("POST", "/api/v1/admin/drivers"),
    ("POST", "/api/v1/feedback"),
    ("GET", "/feedback"),
    ("GET", f"/api/v1/driver/trips/{SAMPLE_ID}/analytics-summary"),
    ("GET", "/api/v1/admin/fraud-disputes"),
    ("GET", f"/api/v1/admin/earnings-ledger/{SAMPLE_ID}/negative-adjustments"),
    ("POST", f"/api/v1/admin/earnings-ledger/{SAMPLE_ID}/negative-adjustments"),
    ("POST", "/api/v1/driver/kyc/submissions"),
    ("POST", "/api/v1/driver/contact/whatsapp-consent"),
    ("GET", "/api/v1/advertiser/complaints"),
    ("POST", "/api/v1/advertiser/complaints"),
    ("GET", "/api/v1/advertiser/complaints/reference-options"),
    ("GET", f"/api/v1/advertiser/complaints/{SAMPLE_ID}"),
    ("GET", "/api/v1/admin/complaints"),
    ("POST", f"/api/v1/admin/complaints/{SAMPLE_ID}/messages"),
    ("PATCH", f"/api/v1/admin/complaints/{SAMPLE_ID}"),
    ("GET", "/api/v1/advertiser/notification-preferences"),
    ("PATCH", "/api/v1/advertiser/notification-preferences"),
    ("POST", f"/api/v1/admin/drivers/{SAMPLE_ID}/phone-verification"),
    ("GET", "/api/v1/admin/phone-verification-challenges"),
    ("GET", f"/api/v1/admin/drivers/{SAMPLE_ID}/documents"),
    ("GET", "/api/v1/admin/manual-driver-contact-tasks"),
    ("POST", "/api/v1/auth/advertiser-invite/complete"),
    ("POST", "/api/v1/auth/register-advertiser"),
    ("POST", "/api/v1/auth/register-fleet"),
    ("GET", "/api/v1/fleet"),
    ("GET", "/api/v1/fleet/pay"),
    ("POST", "/api/v1/fleet/join-code"),
    ("POST", "/api/v1/fleet/bank-account"),
    ("GET", "/api/v1/admin/fleets"),
    ("POST", "/api/v1/auth/company-registration/complete"),
    ("GET", "/api/v1/auth/login"),
    ("GET", "/api/v1/advertiser/campaigns"),
    ("GET", "/api/v1"),
    ("GET", "/api/v1/"),
    ("GET", "/api/v1/driver"),
    ("GET", "/api/v1/driver/trips"),
    ("GET", "/api/v1/docs"),
    ("GET", "/api/v1/openapi.json"),
    # Malformed ids.
    ("GET", "/api/v1/driver/vehicles/not-a-uuid"),
    ("GET", f"/api/v1/driver/vehicles/{SAMPLE_ID.replace('-', '')}"),
    ("GET", f"/api/v1/driver/vehicles/{SAMPLE_ID}0"),
    ("GET", f"/api/v1/driver/vehicles/{SAMPLE_ID[:-1]}"),
    ("GET", f"/api/v1/driver/vehicles/{SAMPLE_ID[:-1]}g"),
    ("GET", f"/api/v1/driver/vehicles/%7B{SAMPLE_ID}%7D"),
    ("GET", f"/api/v1/driver/trips/{SAMPLE_ID}/"),
    ("POST", "/api/v1/driver/trips/current/end"),
    ("POST", "/api/v1/driver/trips/start/pings"),
    ("POST", f"/api/v1/driver/trips/{SAMPLE_ID}/{SAMPLE_ID}/end"),
    ("GET", "/api/v1/driver/campaign-assignments/not-a-uuid"),
    ("GET", f"/api/v1/driver/campaign-assignments/{SAMPLE_ID}/"),
    ("GET", "/api/v1/driver/campaign-assignments/"),
    ("GET", "/api/v1/driver/campaign-assignments/active/"),
    ("POST", "/api/v1/driver/campaign-assignments/active/accept"),
    ("POST", f"/api/v1/driver/campaign-assignments/{SAMPLE_ID[:-1]}/accept"),
    ("POST", f"/api/v1/driver/campaign-assignments/{SAMPLE_ID}/accept/"),
    ("POST", f"/api/v1/driver/campaign-assignments/{SAMPLE_ID}/{SAMPLE_ID}/decline"),
    ("POST", f"/api/v1/driver/campaign-assignments/{SAMPLE_ID}/artwork"),
    ("GET", f"/api/v1/driver/campaign-assignments/{SAMPLE_ID}/artwork/download"),
    ("POST", f"/api/v1/driver/campaign-assignments/{SAMPLE_ID}/installation-evidence/{SAMPLE_ID}"),
    ("GET", "/api/v1/driver/installation-evidence"),
    ("GET", "/api/v1/driver/files"),
    ("GET", "/api/v1/driver/files/uploads"),
    ("POST", "/api/v1/driver/files/uploads/"),
    ("POST", "/api/v1/driver/files/uploads/not-a-uuid/confirm"),
    ("POST", f"/api/v1/driver/files/uploads/{SAMPLE_ID}0/confirm"),
    ("GET", f"/api/v1/driver/files/{SAMPLE_ID}/download"),
    ("GET", f"/api/v1/driver/files/%7B{SAMPLE_ID}%7D"),
    ("POST", f"/api/v1/driver/files/uploads/{SAMPLE_ID}/confirm/../../../../admin/users"),
    ("GET", "/api/v1/driver/earnings"),
    ("GET", "/api/v1/driver/earnings/"),
    ("GET", "/api/v1/driver/earnings/ledger/"),
    ("GET", f"/api/v1/driver/earnings/ledger/{SAMPLE_ID}"),
    ("GET", "/api/v1/driver/earnings/summary/"),
    ("GET", f"/api/v1/driver/trips/{SAMPLE_ID}/earnings-breakdown/"),
    ("GET", "/api/v1/driver/trips/current/earnings-breakdown"),
    ("GET", f"/api/v1/driver/trips/{SAMPLE_ID[:-1]}/earnings-breakdown"),
    ("GET", f"/api/v1/driver/trips/{SAMPLE_ID}/{SAMPLE_ID}/earnings-breakdown"),
    ("GET", "/api/v1/driver/fraud-holds/"),
    ("GET", f"/api/v1/driver/fraud-holds/{SAMPLE_ID}"),
    ("GET", f"/api/v1/driver/fraud-holds/{SAMPLE_ID}/disputes"),
    ("POST", "/api/v1/driver/fraud-holds/not-a-uuid/disputes"),
    ("POST", f"/api/v1/driver/fraud-holds/{SAMPLE_ID}0/disputes"),
    ("POST", f"/api/v1/driver/fraud-holds/{SAMPLE_ID}/disputes/"),
    ("POST", f"/api/v1/driver/fraud-holds/%7B{SAMPLE_ID}%7D/disputes"),
    ("POST", f"/api/v1/driver/fraud-holds/{SAMPLE_ID}/disputes/../../../../admin/users"),
    ("GET", "/api/v1/driver/complaints/"),
    ("GET", "/api/v1/driver/complaints/not-a-uuid"),
    ("GET", f"/api/v1/driver/complaints/{SAMPLE_ID}0"),
    ("GET", f"/api/v1/driver/complaints/{SAMPLE_ID}/"),
    ("GET", "/api/v1/driver/complaints/reference-options/"),
    ("POST", "/api/v1/driver/complaints/reference-options/messages"),
    ("POST", f"/api/v1/driver/complaints/{SAMPLE_ID[:-1]}/messages"),
    ("POST", f"/api/v1/driver/complaints/{SAMPLE_ID}/messages/"),
    ("GET", f"/api/v1/driver/complaints/{SAMPLE_ID}/messages"),
    ("POST", f"/api/v1/driver/complaints/%7B{SAMPLE_ID}%7D/messages"),
    ("POST", f"/api/v1/driver/complaints/{SAMPLE_ID}/messages/../../../../admin/users"),
    ("GET", "/api/v1/notifications/"),
    ("GET", f"/api/v1/notifications/{SAMPLE_ID}"),
    ("POST", "/api/v1/notifications/not-a-uuid/read"),
    ("POST", "/api/v1/notifications/read-all/read"),
    ("POST", f"/api/v1/notifications/{SAMPLE_ID}0/read"),
    ("POST", f"/api/v1/notifications/{SAMPLE_ID}/read/"),
    ("POST", "/api/v1/notifications/read-all/"),
    ("GET", "/api/v1/notifications/unread-count/"),
    ("PATCH", "/api/v1/driver/profile/"),
    ("GET", "/api/v1/driver/contact/"),
    ("GET", "/api/v1/driver/contact/phone"),
    ("PUT", "/api/v1/driver/contact/phone/"),
    ("POST", "/api/v1/driver/contact/phone-verification/"),
    ("GET", "/api/v1/driver/documents/"),
    ("GET", "/api/v1/driver/documents/person-payee"),
    ("POST", "/api/v1/driver/documents/person-payee/"),
    ("POST", "/api/v1/driver/vehicles/not-a-uuid/evidence-submissions"),
    ("POST", f"/api/v1/driver/vehicles/{SAMPLE_ID}0/evidence-submissions"),
    ("POST", f"/api/v1/driver/vehicles/{SAMPLE_ID}/evidence-submissions/"),
    ("GET", f"/api/v1/driver/vehicles/{SAMPLE_ID}/evidence-submissions"),
    ("GET", "/api/v1/auth/driver-onboarding/banks/"),
    ("GET", "/api/v1/auth/driver-onboarding"),
    # Stage 5's pre-account calls: near misses and malformed ids.
    ("POST", "/api/v1/auth/register-driver/"),
    ("POST", "/api/v1/auth/register"),
    ("POST", "/api/v1/auth/driver-onboarding-access"),
    ("POST", "/api/v1/auth/driver-onboarding-access/request/"),
    ("POST", "/api/v1/auth/driver-onboarding/continue/"),
    ("POST", "/api/v1/auth/driver-onboarding/vehicles/"),
    ("POST", "/api/v1/auth/driver-onboarding/leave-fleet/"),
    ("GET", "/api/v1/auth/fleets"),
    ("GET", "/api/v1/auth/fleets/short-code"),
    ("GET", f"/api/v1/auth/fleets/{SAMPLE_JOIN_CODE}x"),
    ("GET", f"/api/v1/auth/fleets/{SAMPLE_JOIN_CODE}/"),
    ("POST", f"/api/v1/auth/driver-onboarding/vehicles/{SAMPLE_ID}"),
    ("POST", "/api/v1/auth/driver-onboarding/account-name/"),
    ("POST", "/api/v1/auth/driver-onboarding/person-payee/"),
    ("POST", "/api/v1/auth/driver-onboarding/vehicle/"),
    ("POST", "/api/v1/auth/driver-onboarding/files"),
    ("POST", "/api/v1/auth/driver-onboarding/files/uploads/"),
    ("POST", "/api/v1/auth/driver-onboarding/files/uploads/not-a-uuid/confirm"),
    ("POST", f"/api/v1/auth/driver-onboarding/files/uploads/{SAMPLE_ID}0/confirm"),
    ("POST", f"/api/v1/auth/driver-onboarding/files/uploads/{SAMPLE_ID[:-1]}/confirm"),
    ("POST", f"/api/v1/auth/driver-onboarding/files/uploads/{SAMPLE_ID}/confirm/"),
    ("POST", f"/api/v1/auth/driver-onboarding/files/uploads/%7B{SAMPLE_ID}%7D/confirm"),
    ("POST", "/api/v1/auth/driver-onboarding/files/not-a-uuid/status"),
    ("POST", f"/api/v1/auth/driver-onboarding/files/{SAMPLE_ID}0/status"),
    ("POST", f"/api/v1/auth/driver-onboarding/files/{SAMPLE_ID}/status/"),
    ("POST", f"/api/v1/auth/driver-onboarding/files/{SAMPLE_ID}"),
    ("POST", "/api/v1/auth/driver-onboarding/files/uploads/status"),
    ("POST", f"/api/v1/auth/driver-onboarding/files/{SAMPLE_ID}/status/../../../../../admin/users"),
    ("POST", "/api/v1/auth/driver-account-setup"),
    ("POST", "/api/v1/auth/driver-account-setup/complete/"),
    ("POST", "/api/v1/auth/driver-account-setup/request"),
    # Other auth routes the app never calls.
    ("POST", "/api/v1/auth/advertiser-invite/complete/"),
    ("POST", "/api/v1/auth/password-reset"),
    ("GET", "/api/v1/auth/register-driver"),
    # The website's own app-link file is a website page, never the API.
    ("GET", "/.well-known/assetlinks.json"),
    ("GET", "/api/v1/.well-known/assetlinks.json"),
    # Path tricks: the edge matches the path as received, with no clean-up.
    ("GET", "/api/v1/admin/../me"),
    ("GET", "/api/v1/admin/%2e%2e/me"),
    ("GET", "/api/v1//me"),
    ("GET", "//api/v1/me"),
    ("GET", "/api/v1/./me"),
    ("GET", "/api/v1/me/"),
    ("GET", "/api/v1/me/../admin/users"),
    ("GET", "/api/v1/me%2F..%2Fadmin%2Fusers"),
    ("GET", "/api/v1/me%0a"),
    ("GET", "/api/v1/me%00"),
    ("GET", "/api/v1/me;admin"),
    ("GET", "/api/v1/me%3Fadmin"),
    ("GET", "/API/V1/ME"),
    ("GET", "/api/v1/Me"),
    ("GET", "/x/api/v1/me"),
    ("POST", f"/api/v1/driver/trips/{SAMPLE_ID}/end/../../../../admin/users"),
    ("POST", "/api/v1/auth/login/../../admin/users"),
)


@pytest.fixture(scope="module")
def edge(tmp_path_factory: pytest.TempPathFactory):
    with live_edge(tmp_path_factory.mktemp("native-edge")) as running:
        yield running


def assert_reaches_api_as_native(reply, method: str, target: str) -> None:
    assert reply.status == 200
    assert reply.upstream == "api"
    assert (reply.method, reply.uri) == (method, target)
    assert reply.native == "1"
    # The peer address, never the caller's own claim about itself.
    assert ipaddress.ip_address(reply.client_ip) != ipaddress.ip_address("203.0.113.66")
    assert reply.forwarding == ""


def assert_goes_to_the_website(reply, method: str, target: str) -> None:
    assert reply.status == 200
    assert reply.upstream == "frontend"
    assert (reply.method, reply.uri) == (method, target)
    assert reply.native == ""
    assert ipaddress.ip_address(reply.client_ip) != ipaddress.ip_address("203.0.113.66")
    assert reply.forwarding == ""


def test_native_allowlist_has_no_duplicate_or_shadowed_pairs() -> None:
    assert len(set(NATIVE_PAIRS)) == len(NATIVE_PAIRS) == 69
    assert {method for method, _ in NATIVE_PAIRS} == {"GET", "POST", "PUT", "PATCH"}
    assert not set(NATIVE_PAIRS) & {(method, path) for method, path in NOT_NATIVE}


@pytest.mark.parametrize(("method", "path"), NATIVE_PAIRS)
def test_edge_passes_each_native_pair_straight_to_the_api(
    edge: LiveEdge, method: str, path: str
) -> None:
    target = concrete(path)
    reply = edge.request(method, target, headers=SPOOFED_HEADERS)
    assert_reaches_api_as_native(reply, method, target)

    if "{id}" in path:
        upper = path.replace("{id}", SAMPLE_ID.upper())
        assert_reaches_api_as_native(edge.request(method, upper), method, upper)
    if method == "GET":
        # Lists page with query parameters; the matcher looks at the path only.
        with_query = f"{target}?limit=50&offset=0"
        assert_reaches_api_as_native(edge.request(method, with_query), method, with_query)


@pytest.mark.parametrize("path", sorted({path for _, path in NATIVE_PAIRS}))
def test_edge_sends_every_other_method_on_a_native_path_to_the_website(
    edge: LiveEdge, path: str
) -> None:
    allowed = {method for method, listed in NATIVE_PAIRS if listed == path}
    target = concrete(path)
    for method in ALL_METHODS:
        if method in allowed:
            continue
        reply = edge.request(method, target, headers=SPOOFED_HEADERS)
        assert_goes_to_the_website(reply, method, target)


@pytest.mark.parametrize(("method", "target"), NOT_NATIVE)
def test_edge_sends_unlisted_calls_to_the_website(edge: LiveEdge, method: str, target: str) -> None:
    reply = edge.request(method, target, headers=SPOOFED_HEADERS)

    assert_goes_to_the_website(reply, method, target)


def test_edge_keeps_health_and_webhooks_public_without_the_native_marker(edge: LiveEdge) -> None:
    for method, target in (
        ("GET", "/health"),
        ("GET", "/api/v1/health/ready"),
        ("POST", "/api/v1/webhooks/paystack"),
    ):
        reply = edge.request(method, target, headers=SPOOFED_HEADERS)

        assert (reply.status, reply.upstream, reply.native) == (200, "api", "")
        assert ipaddress.ip_address(reply.client_ip) != ipaddress.ip_address("203.0.113.66")
        assert reply.forwarding == ""


@pytest.mark.parametrize("chunked", [False, True])
@pytest.mark.parametrize(
    ("method", "path"), [pair for pair in NATIVE_PAIRS if pair[0] in {"POST", "PUT", "PATCH"}]
)
def test_edge_refuses_oversize_native_bodies(
    edge: LiveEdge, method: str, path: str, chunked: bool
) -> None:
    limit = TRIP_END_BODY_LIMIT if path == TRIP_END_PATH else SMALL_BODY_LIMIT
    target = concrete(path)
    exact = b"a" * limit

    accepted = edge.request(method, target, body=exact, chunked=chunked)
    refused = edge.request(method, target, body=exact + b"a", chunked=chunked)

    assert accepted.status == 200
    assert accepted.upstream == "api"
    assert accepted.body == exact
    assert refused.status == 413
    assert refused.upstream is None


def test_edge_keeps_the_webhook_body_limit(edge: LiveEdge) -> None:
    exact = b"a" * 1048576

    assert edge.request("POST", "/api/v1/webhooks/paystack", body=exact).status == 200
    assert edge.request("POST", "/api/v1/webhooks/paystack", body=exact + b"a").status == 413


def test_twelve_hour_trip_end_manifest_fits_the_edge_limit(edge: LiveEdge) -> None:
    """A 12-hour trip at one batch every 15 seconds ends with about 2,880 entries.

    The body is the shared generator's End for a fixed stand-in trip: the same
    function, and so the same bytes apart from the trip-bound SHA-256 digests,
    that ``tests/test_trip_end_long_manifest.py`` seals against the real API.
    """
    body = fixed_trip_end_body()
    # Deterministic, and a valid End: it parses with 3,000 entries.
    assert body == fixed_trip_end_body()
    end = TripEndRequest.model_validate_json(body)
    assert len(end.evidence_manifest.entries) == BATCH_COUNT
    assert SMALL_BODY_LIMIT < len(body) <= TRIP_END_BODY_LIMIT

    target = concrete(TRIP_END_PATH)
    reply = edge.request("POST", target, body=body, headers={"Content-Type": "application/json"})

    assert reply.status != 413
    assert_reaches_api_as_native(reply, "POST", target)
    # The upstream read the whole body and echoed it back byte for byte.
    assert reply.body == body
    # The same body is far too large for any other native call.
    pings = concrete("/api/v1/driver/trips/{id}/pings")
    assert edge.request("POST", pings, body=body).status == 413
