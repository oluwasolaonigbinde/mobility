"""W1B replacement templates are private, secret-free and inert (REQ-049/108)."""

import json
from pathlib import Path

import pytest
from test_w403a_release_preparation import production_model

from scripts.release_contract import ContractError, read_env_file, validate_compose_model

ROOT = Path(__file__).resolve().parents[1]
SECRET_NAMES = {
    "DATABASE_URL",
    "REDIS_URL",
    "POSTGRES_PASSWORD",
    "REDIS_PASSWORD",
    "JWT_SECRET_KEY",
    "PAYOUT_CRYPTO_KEYRING_B64",
    "TRIP_EVIDENCE_SIGNING_KEYRING_B64",
    "OBJECT_STORAGE_ACCESS_KEY_ID",
    "OBJECT_STORAGE_SECRET_ACCESS_KEY",
    "EMAIL_SMTP_USERNAME",
    "EMAIL_SMTP_PASSWORD",
    "PAYSTACK_SECRET_KEY",
    "SENTRY_DSN",
    "NEXT_PUBLIC_SENTRY_DSN",
    "RELEASE_EVIDENCE_SIGNING_SECRET",
    "NEXT_PUBLIC_MAP_STYLE_URL",
}


@pytest.mark.parametrize("name", ["production.env.example", "staging.env.example"])
def test_secrets_are_blank_and_unapproved_policies_stay_unset(name: str) -> None:
    environment = read_env_file(ROOT / name)
    assert {key: environment[key] for key in SECRET_NAMES} == dict.fromkeys(SECRET_NAMES, "")
    # Production stays fail-closed; staging names its synthetic issuer profile.
    assert environment["INVOICE_ISSUER_EXTERNAL_INPUT_REFERENCE"] == (
        "" if name == "production.env.example" else "cardvert-synthetic-issuer"
    )
    assert "FILE_KYC_RETENTION_DAYS" not in environment
    assert "FEEDBACK_REVIEW_PASSWORD" not in environment  # D173: the review page is open
    for key in (
        "ALLOW_DEMO_SEED",
        "DEMO_LIVE_CAR_REFRESH",
        "DEMO_LOGIN_ENABLED",
        "FEEDBACK_ENABLED",
    ):
        assert environment[key] == "false"
    assert environment["MALWARE_SCANNER_HOST"] == "clamav"
    assert environment["WEB_CONCURRENCY"] == "2"
    assert "DRIVER_ONBOARDING_ACCESS_TTL_SECONDS" not in environment
    assert not any(
        key.startswith("BUDGET_POLICY_") or (key.startswith("BUDGET_") and key.endswith("_RATIO"))
        for key in environment
    )
    model = production_model(env_file=ROOT / name, profiles=("release",))
    validate_compose_model(model)


def test_hetzner_cors_replaces_obsolete_provider_artifacts() -> None:
    assert not list((ROOT / "deploy/render").glob("*"))
    assert not list((ROOT / "deploy/aws").glob("*"))
    cors = json.loads((ROOT / "deploy/hetzner/s3-cors.json").read_text())
    (rule,) = cors["CORSRules"]
    assert rule["AllowedMethods"] == ["GET", "POST"]
    assert rule["AllowedOrigins"] == ["https://REPLACE-WITH-APPROVED-APP-ORIGIN.invalid"]
    assert rule["ExposeHeaders"] == ["ETag"]
    assert "*" not in rule["AllowedOrigins"]


def test_map_csp_is_limited_to_openfreemap_fetches_and_images() -> None:
    policy = (ROOT / "Caddyfile").read_text().split('Content-Security-Policy "')[1].split('"')[0]
    directives = dict(
        item.strip().split(" ", 1) for item in policy.split(";") if " " in item.strip()
    )
    assert "https://tiles.openfreemap.org" in directives["connect-src"].split()
    assert "https://tiles.openfreemap.org" in directives["img-src"].split()
    assert [s for s in directives["connect-src"].split() if s.startswith("https://")] == [
        "https://tiles.openfreemap.org"
    ]
    assert [s for s in directives["img-src"].split() if s.startswith("https://")] == [
        "https://tiles.openfreemap.org"
    ]
    for key in ("script-src", "style-src", "font-src", "frame-src"):
        assert "openfreemap" not in directives[key]
    assert "https:" not in directives["connect-src"].split()
    assert "*" not in policy


def test_scanner_topology_and_configurable_workers() -> None:
    model = production_model(profiles=("release",))
    validate_compose_model(model)
    scanner = model["services"]["clamav"]
    assert set(scanner["networks"]) == {"data", "egress"}
    assert not scanner.get("ports")
    assert scanner["healthcheck"]["start_period"] == "6m0s"
    assert scanner["restart"] == "unless-stopped"
    assert int(scanner["mem_limit"]) == 4 * 1024**3
    assert model["services"]["api"]["environment"]["WEB_CONCURRENCY"] == "2"
    assert "--workers" not in model["services"]["api"]["command"]
    assert "ENV WEB_CONCURRENCY=2" in (ROOT / "Dockerfile").read_text()
    changed = production_model(overrides={"WEB_CONCURRENCY": "3"})
    assert changed["services"]["api"]["environment"]["WEB_CONCURRENCY"] == "3"


@pytest.mark.parametrize(
    "fault",
    [
        "missing",
        "public",
        "network",
        "image",
        "health",
        "disabled",
        "memory",
        "confinement",
        "volume_missing",
        "volume_type",
        "volume_source",
        "volume_target",
        "volume_readonly",
        "api_host",
        "worker_host",
        "api_dependency",
        "worker_dependency",
    ],
)
def test_release_rejects_unsafe_scanner(fault: str) -> None:
    model = production_model(profiles=("release",))
    scanner = model["services"]["clamav"]
    if fault == "missing":
        del model["services"]["clamav"]
    elif fault == "public":
        scanner["ports"] = [{"published": "3310", "target": 3310}]
    elif fault == "network":
        scanner["networks"] = {"edge": {}}
    elif fault == "image":
        scanner["image"] = "clamav/clamav:latest"
    elif fault == "health":
        scanner["healthcheck"]["test"] = ["CMD", "true"]
    elif fault == "disabled":
        scanner["healthcheck"]["disable"] = True
    elif fault == "memory":
        scanner["mem_limit"] = 1024**3
    elif fault == "confinement":
        scanner["security_opt"] = []
    elif fault == "volume_missing":
        scanner["volumes"] = []
    elif fault.startswith("volume_"):
        key = fault.removeprefix("volume_").replace("readonly", "read_only")
        scanner["volumes"][0][key] = True if key == "read_only" else "incorrect"
    else:
        name, field = fault.split("_")
        service = model["services"][name]
        if field == "host":
            service["environment"]["MALWARE_SCANNER_HOST"] = "external.invalid"
        else:
            service["depends_on"]["clamav"]["condition"] = "service_started"
    with pytest.raises(ContractError):
        validate_compose_model(model)
