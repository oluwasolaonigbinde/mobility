"""The native driver app's edge allowlist (D177) and a real Caddy to probe it.

``NATIVE_PAIRS`` is the cumulative list of exact method + path pairs the edge
passes straight to the API. It must equal the Caddyfile's ``@native_api`` lines
and the table in docs/architecture.md ("Driver PWA and Android app"). REQ-343's
five stages built it; any new native call changes all three together.
"""

from __future__ import annotations

import http.client
import json
import re
import subprocess
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CADDY_IMAGE = "caddy:2.8-alpine"
SAMPLE_ID = "3f2b8c1e-5d47-4a9b-8e21-7c6d5b4a3f10"
SAMPLE_JOIN_CODE = "Zm9v_mFyLWJhei1xdXV4MQ"
SMALL_BODY_LIMIT = 64 * 1024
TRIP_END_BODY_LIMIT = 2 * 1024 * 1024
TRIP_END_PATH = "/api/v1/driver/trips/{id}/end"

NATIVE_PAIRS: tuple[tuple[str, str], ...] = (
    ("GET", "/api/v1/me"),
    ("POST", "/api/v1/auth/login"),
    ("POST", "/api/v1/auth/refresh"),
    ("POST", "/api/v1/auth/logout"),
    ("POST", "/api/v1/auth/change-password"),
    ("POST", "/api/v1/auth/password-reset/request"),
    ("POST", "/api/v1/auth/password-reset/complete"),
    ("GET", "/api/v1/driver/profile"),
    ("GET", "/api/v1/driver/kyc/current"),
    ("GET", "/api/v1/driver/vehicles"),
    ("GET", "/api/v1/driver/vehicles/{id}"),
    ("GET", "/api/v1/driver/vehicles/{id}/evidence-current"),
    ("GET", "/api/v1/driver/current-job"),
    ("GET", "/api/v1/driver/campaign-assignments"),
    ("GET", "/api/v1/driver/campaign-assignments/active"),
    ("GET", "/api/v1/driver/campaign-assignments/{id}"),
    ("POST", "/api/v1/driver/campaign-assignments/{id}/accept"),
    ("POST", "/api/v1/driver/campaign-assignments/{id}/decline"),
    ("POST", "/api/v1/driver/campaign-assignments/{id}/deactivate"),
    ("POST", "/api/v1/driver/campaign-assignments/{id}/artwork/download"),
    ("GET", "/api/v1/driver/campaign-assignments/{id}/installation-evidence"),
    ("POST", "/api/v1/driver/campaign-assignments/{id}/installation-evidence"),
    ("GET", "/api/v1/driver/installation-evidence/policy"),
    ("POST", "/api/v1/driver/files/uploads"),
    ("POST", "/api/v1/driver/files/uploads/{id}/confirm"),
    ("GET", "/api/v1/driver/files/{id}"),
    ("GET", "/api/v1/driver/earnings/days"),
    ("GET", "/api/v1/driver/earnings/summary"),
    ("GET", "/api/v1/driver/earnings/ledger"),
    ("GET", "/api/v1/driver/trips/{id}/earnings-breakdown"),
    ("GET", "/api/v1/driver/fraud-holds"),
    ("POST", "/api/v1/driver/fraud-holds/{id}/disputes"),
    ("GET", "/api/v1/driver/complaints"),
    ("POST", "/api/v1/driver/complaints"),
    ("GET", "/api/v1/driver/complaints/reference-options"),
    ("GET", "/api/v1/driver/complaints/{id}"),
    ("POST", "/api/v1/driver/complaints/{id}/messages"),
    ("GET", "/api/v1/notifications"),
    ("GET", "/api/v1/notifications/unread-count"),
    ("POST", "/api/v1/notifications/{id}/read"),
    ("POST", "/api/v1/notifications/read-all"),
    ("PATCH", "/api/v1/driver/profile"),
    ("GET", "/api/v1/driver/contact"),
    ("PUT", "/api/v1/driver/contact/phone"),
    ("POST", "/api/v1/driver/contact/phone-verification"),
    ("GET", "/api/v1/driver/documents"),
    ("POST", "/api/v1/driver/documents/person-payee"),
    ("POST", "/api/v1/driver/vehicles/{id}/evidence-submissions"),
    ("GET", "/api/v1/auth/driver-onboarding/banks"),
    ("POST", "/api/v1/auth/register-driver"),
    ("GET", "/api/v1/auth/fleets/{join_code}"),
    ("POST", "/api/v1/auth/driver-onboarding-access/request"),
    ("POST", "/api/v1/auth/driver-onboarding/continue"),
    ("POST", "/api/v1/auth/driver-onboarding/leave-fleet"),
    ("POST", "/api/v1/auth/driver-onboarding/vehicles"),
    ("POST", "/api/v1/auth/driver-onboarding/account-name"),
    ("POST", "/api/v1/auth/driver-onboarding/person-payee"),
    ("POST", "/api/v1/auth/driver-onboarding/vehicle"),
    ("POST", "/api/v1/auth/driver-onboarding/files/uploads"),
    ("POST", "/api/v1/auth/driver-onboarding/files/uploads/{id}/confirm"),
    ("POST", "/api/v1/auth/driver-onboarding/files/{id}/status"),
    ("POST", "/api/v1/auth/driver-account-setup/complete"),
    ("GET", "/api/v1/driver/trips/current"),
    ("POST", "/api/v1/driver/trips/start"),
    ("GET", "/api/v1/driver/trips/{id}"),
    ("POST", "/api/v1/driver/trips/{id}/pings"),
    ("GET", "/api/v1/driver/trips/{id}/evidence"),
    ("POST", "/api/v1/driver/trips/{id}/end"),
    ("POST", "/api/v1/driver/trips/{id}/evidence/reconcile"),
)

_CADDY_ID = "[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"
_CADDY_JOIN_CODE = "[A-Za-z0-9_-]{22}"
_CADDY_PAIR = re.compile(r'^\t\t\t(?:"\^\(\?:|\+ "\|)([A-Z]+) (/[^"]*)"$', re.MULTILINE)
_DOC_PAIR = re.compile(r"^\| ([A-Z]+) \| `(/api/v1/[^`]+)` \|", re.MULTILINE)


def caddyfile_native_pairs(caddyfile: str) -> list[tuple[str, str]]:
    """Every "METHOD /path" line of the ``@native_api`` matcher, ids as ``{id}``."""
    start = caddyfile.index("@native_api expression <<CEL")
    block = caddyfile[start : caddyfile.index("\n\tCEL\n", start)]
    return [
        (method, path.replace(_CADDY_ID, "{id}").replace(_CADDY_JOIN_CODE, "{join_code}"))
        for method, path in _CADDY_PAIR.findall(block)
    ]


def architecture_native_pairs(architecture: str) -> list[tuple[str, str]]:
    start = architecture.index("<!-- native-allowlist:start -->")
    table = architecture[start : architecture.index("<!-- native-allowlist:end -->", start)]
    return _DOC_PAIR.findall(table)


def concrete(path: str) -> str:
    return path.replace("{id}", SAMPLE_ID).replace("{join_code}", SAMPLE_JOIN_CODE)


# Stand-ins for the API and the website that run inside the same Caddy. Each
# reads the whole request body before answering, as the real API does, then
# reports what it was sent in response headers and echoes the body.
_UPSTREAM = """
:{port} {{
	bind 127.0.0.1
	@read expression {{http.request.body}}.size() >= 0
	header @read {{
		Probe-Upstream {name}
		Probe-Method {{http.request.method}}
		Probe-Uri {{http.request.uri}}
		Probe-Client-IP "{{http.request.header.X-Client-IP}}"
		Probe-Native "{{http.request.header.X-Cardvert-Native-Client}}"
		Probe-Forwarding "{forwarding}"
	}}
	respond @read "{{http.request.body}}" 200
}}
"""
_FORWARDING_HEADERS = (
    "Forwarded",
    "X-Forwarded-For",
    "X-Forwarded-Host",
    "X-Forwarded-Proto",
    "X-Real-IP",
    "CF-Connecting-IP",
    "True-Client-IP",
    "Fly-Client-IP",
    "X-Azure-ClientIP",
    "X-Envoy-External-Address",
)
SPOOFED_HEADERS = {
    **dict.fromkeys(_FORWARDING_HEADERS, "203.0.113.66"),
    "X-Client-IP": "203.0.113.66",
    "X-Cardvert-Native-Client": "spoofed",
}


def edge_test_caddyfile() -> str:
    """The checked-in Caddyfile with only its listener and upstream addresses swapped."""
    config = (ROOT / "Caddyfile").read_text().replace("{$EDGE_HOSTNAME}", ":8080", 1)
    assert config.count("reverse_proxy api:8000 {") == 2
    assert config.count("reverse_proxy frontend:3000 {") == 1
    config = config.replace("reverse_proxy api:8000 {", "reverse_proxy 127.0.0.1:9001 {")
    config = config.replace("reverse_proxy frontend:3000 {", "reverse_proxy 127.0.0.1:9002 {")
    forwarding = "".join(f"{{http.request.header.{name}}}" for name in _FORWARDING_HEADERS)
    return (
        config
        + _UPSTREAM.format(port=9001, name="api", forwarding=forwarding)
        + _UPSTREAM.format(port=9002, name="frontend", forwarding=forwarding)
    )


@dataclass(frozen=True)
class EdgeReply:
    status: int
    upstream: str | None
    method: str | None
    uri: str | None
    client_ip: str | None
    native: str | None
    forwarding: str | None
    body: bytes


@dataclass(frozen=True)
class LiveEdge:
    port: int

    def request(
        self,
        method: str,
        target: str,
        *,
        headers: dict[str, str] | None = None,
        body: bytes | None = None,
        chunked: bool = False,
    ) -> EdgeReply:
        """Send ``target`` exactly as written (no client-side path clean-up)."""
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        try:
            if chunked:
                assert body is not None
                connection.request(
                    method,
                    target,
                    body=iter((body,)),
                    headers={**(headers or {}), "Transfer-Encoding": "chunked"},
                    encode_chunked=True,
                )
            else:
                connection.request(method, target, body=body, headers=headers or {})
            response = connection.getresponse()
            return EdgeReply(
                status=response.status,
                upstream=response.headers.get("Probe-Upstream"),
                method=response.headers.get("Probe-Method"),
                uri=response.headers.get("Probe-Uri"),
                client_ip=response.headers.get("Probe-Client-IP"),
                native=response.headers.get("Probe-Native"),
                forwarding=response.headers.get("Probe-Forwarding"),
                body=response.read(),
            )
        finally:
            connection.close()


@contextmanager
def live_edge(directory: Path) -> Iterator[LiveEdge]:
    path = directory / "Caddyfile"
    path.write_text(edge_test_caddyfile())
    container = subprocess.check_output(
        [
            "docker",
            "run",
            "--pull=never",
            "--detach",
            "--publish",
            "127.0.0.1::8080",
            "--volume",
            f"{path}:/etc/caddy/Caddyfile:ro",
            CADDY_IMAGE,
        ],
        text=True,
    ).strip()
    try:
        details = json.loads(subprocess.check_output(["docker", "inspect", container], text=True))[
            0
        ]
        edge = LiveEdge(int(details["NetworkSettings"]["Ports"]["8080/tcp"][0]["HostPort"]))
        # Docker publishes the port before Caddy listens on it; a container that
        # exits (for example on an invalid Caddyfile) must fail loudly.
        deadline = time.monotonic() + 30.0
        while True:
            try:
                if edge.request("GET", "/api/v1/health").upstream == "api":
                    break
            except (OSError, http.client.HTTPException):
                pass
            state = json.loads(
                subprocess.check_output(["docker", "inspect", container], text=True)
            )[0]["State"]
            if not state.get("Running"):
                logs = subprocess.run(
                    ["docker", "logs", container], capture_output=True, text=True, check=False
                )
                raise AssertionError(f"caddy exited before serving: {logs.stderr[-2000:]}")
            if time.monotonic() >= deadline:
                raise AssertionError("caddy did not start serving within 30 seconds")
            time.sleep(0.1)
        yield edge
    finally:
        subprocess.run(["docker", "rm", "--force", container], check=True, capture_output=True)
