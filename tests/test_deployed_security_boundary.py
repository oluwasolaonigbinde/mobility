from pathlib import Path

from fastapi import Request
from native_driver_edge import (
    NATIVE_PAIRS,
    architecture_native_pairs,
    caddyfile_native_pairs,
)

from app.core.config import Settings
from app.core.rate_limit import login_client_ip, registration_client_ip
from scripts.release_contract import (
    LOGIN_TRUSTED_PROXY_CIDRS,
    REGISTRATION_TRUSTED_PROXY_CIDRS,
    read_env_file,
)

ROOT = Path(__file__).resolve().parents[1]


def test_edge_policy_preserves_required_capabilities_and_denies_framing() -> None:
    caddyfile = (ROOT / "Caddyfile").read_text()

    assert 'Content-Security-Policy "' in caddyfile
    for directive in (
        "default-src 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "worker-src 'self' blob:",
        "manifest-src 'self'",
    ):
        assert directive in caddyfile
    assert 'X-Frame-Options "DENY"' in caddyfile
    assert "geolocation=(self)" in caddyfile
    assert "screen-wake-lock=(self)" in caddyfile
    assert "clipboard-write=(self)" in caddyfile
    for denied in (
        "accelerometer=()",
        "autoplay=()",
        "display-capture=()",
        "encrypted-media=()",
        "gyroscope=()",
        "magnetometer=()",
        "xr-spatial-tracking=()",
    ):
        assert denied in caddyfile


def test_edge_replaces_every_supported_forwarding_identity() -> None:
    caddyfile = (ROOT / "Caddyfile").read_text()

    for header in (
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
    ):
        assert caddyfile.count(f"header_up -{header}") == 3
    assert "header_up -X-Client-IP" not in caddyfile
    assert "header_up -X-Request-ID" not in caddyfile
    assert caddyfile.count("header_up X-Client-IP {http.request.remote.host}") == 3
    assert caddyfile.count("header_up X-Request-ID {http.request.uuid}") == 3
    # Health/webhooks, the native driver route and the website: nothing else.
    assert caddyfile.count("reverse_proxy ") == 3


def test_only_the_native_route_marks_a_request_as_the_driver_app() -> None:
    caddyfile = (ROOT / "Caddyfile").read_text()
    site, native_route = caddyfile.split("\thandle @native_api {\n", 1)
    native_route, website = native_route.split("\n\thandle {\n", 1)

    # Stripped for every request before any route runs, then set on one route.
    assert site.count("\n\trequest_header -X-Cardvert-Native-Client\n") == 1
    assert caddyfile.count("X-Cardvert-Native-Client") == 2
    assert "\t\t\theader_up X-Cardvert-Native-Client 1\n" in native_route
    assert "reverse_proxy api:8000 {" in native_route
    assert "reverse_proxy frontend:3000 {" in website


def test_native_route_lists_exactly_the_reviewed_method_and_path_pairs() -> None:
    caddyfile = (ROOT / "Caddyfile").read_text()
    architecture = (ROOT / "docs/architecture.md").read_text()

    assert caddyfile_native_pairs(caddyfile) == list(NATIVE_PAIRS)
    assert architecture_native_pairs(architecture) == list(NATIVE_PAIRS)
    # One matcher holds the whole list, anchored at both ends.
    matcher = caddyfile.split("@native_api expression <<CEL\n", 1)[1].split("\n\tCEL\n", 1)[0]
    assert matcher.startswith(
        '\t\t({http.request.method} + " " + {http.request.uri.path}).matches(\n'
        '\t\t\t"^(?:GET /api/v1/me"\n'
    )
    assert matcher.endswith('\n\t\t\t+ ")$")')
    assert matcher.count("\n") == len(NATIVE_PAIRS) + 1


def test_native_route_caps_every_body_and_only_trip_end_gets_the_larger_cap() -> None:
    caddyfile = (ROOT / "Caddyfile").read_text()
    native_route = caddyfile.split("\thandle @native_api {\n", 1)[1].split("\n\thandle {\n", 1)[0]

    assert (
        "\t\t@native_trip_end path_regexp ^/api/v1/driver/trips/[^/]+/end$\n"
        "\t\trequest_body @native_trip_end {\n\t\t\tmax_size 2097152\n\t\t}\n"
        "\t\t@native_small_body not path_regexp ^/api/v1/driver/trips/[^/]+/end$\n"
        "\t\trequest_body @native_small_body {\n\t\t\tmax_size 65536\n\t\t}\n"
    ) in native_route


def test_bundled_data_services_are_tls_only_and_materialize_private_keys() -> None:
    compose = (ROOT / "docker-compose.production.yml").read_text()

    assert "hostnossl all all 0.0.0.0/0 reject" in compose
    assert "hostssl all all 0.0.0.0/0 scram-sha-256" in compose
    assert "sslmode=verify-full" in compose
    assert "sslrootcert=/run/secrets/postgres_tls_ca" in compose
    assert "--port 0" in compose
    assert "--tls-port 6379" in compose
    assert "redis-cli --no-auth-warning --tls" in compose
    assert "chmod 0600" in compose
    assert "postgres_tls_key" in compose
    assert "redis_tls_key" in compose


def test_example_environment_requires_external_tls_material_and_no_global_registration_limit(
) -> None:
    example = (ROOT / "production.env.example").read_text()

    for name in (
        "POSTGRES_TLS_CA_FILE",
        "POSTGRES_TLS_CERT_FILE",
        "POSTGRES_TLS_KEY_FILE",
        "REDIS_TLS_CA_FILE",
        "REDIS_TLS_CERT_FILE",
        "REDIS_TLS_KEY_FILE",
    ):
        assert f"{name}=" in example
    assert "ssl=verify-full" in example
    assert "ssl_cert_reqs=required" in example
    assert "DRIVER_REGISTRATION_RATE_LIMIT_GLOBAL" not in example


def test_exact_frontend_and_edge_peers_relay_distinct_client_ips_and_reject_forgery() -> None:
    example = read_env_file(ROOT / "production.env.example")
    assert example["LOGIN_RATE_LIMIT_TRUSTED_PROXY_CIDRS"] == LOGIN_TRUSTED_PROXY_CIDRS
    settings = Settings(
        login_rate_limit_trust_client_ip_header=True,
        login_rate_limit_trusted_proxy_cidrs=LOGIN_TRUSTED_PROXY_CIDRS,
    )

    def request(peer: str, client_ip: str) -> Request:
        return Request(
            {
                "type": "http",
                "method": "POST",
                "path": "/api/v1/auth/login",
                "headers": [(b"x-client-ip", client_ip.encode())],
                "client": (peer, 1234),
                "server": ("api", 8000),
                "scheme": "http",
                "query_string": b"",
            }
        )

    assert login_client_ip(request("10.255.254.10", "198.51.100.8"), settings) == "198.51.100.8"
    assert login_client_ip(request("10.255.254.10", "203.0.113.9"), settings) == "203.0.113.9"
    # The edge's fixed address: the native driver route's real client address.
    assert login_client_ip(request("10.255.254.20", "198.51.100.8"), settings) == "198.51.100.8"
    assert login_client_ip(request("10.255.254.20", "203.0.113.9"), settings) == "203.0.113.9"
    # Any other peer on the private network is not believed.
    for peer in ("10.255.254.11", "10.255.254.19", "10.255.254.21", "10.255.254.2"):
        assert login_client_ip(request(peer, "198.51.100.8"), settings) == peer
    # Registration limits believe nobody unless switched on (the settings' default).
    assert registration_client_ip(request("10.255.254.20", "198.51.100.8"), Settings()) == (
        "10.255.254.20"
    )


def test_registration_limits_believe_the_website_and_the_edge_only() -> None:
    """D177, D216: website applicants (relayed by the frontend) and native-route
    applicants (through the edge) are each limited by their own address; no other
    peer's X-Client-IP is believed."""
    for name in ("production.env.example", "staging.env.example"):
        example = read_env_file(ROOT / name)
        assert example["DRIVER_REGISTRATION_RATE_LIMIT_TRUST_CLIENT_IP_HEADER"] == "true"
        assert (
            example["DRIVER_REGISTRATION_RATE_LIMIT_TRUSTED_PROXY_CIDRS"]
            == "10.255.254.10/32,10.255.254.20/32"
        )
    assert REGISTRATION_TRUSTED_PROXY_CIDRS == "10.255.254.10/32,10.255.254.20/32"
    settings = Settings(
        driver_registration_rate_limit_trust_client_ip_header=True,
        driver_registration_rate_limit_trusted_proxy_cidrs=REGISTRATION_TRUSTED_PROXY_CIDRS,
    )

    def request(peer: str, client_ip: str) -> Request:
        return Request(
            {
                "type": "http",
                "method": "POST",
                "path": "/api/v1/auth/register-driver",
                "headers": [(b"x-client-ip", client_ip.encode())],
                "client": (peer, 1234),
                "server": ("api", 8000),
                "scheme": "http",
                "query_string": b"",
            }
        )

    # The edge's fixed address: Caddy sets X-Client-IP from the socket peer.
    assert registration_client_ip(request("10.255.254.20", "198.51.100.8"), settings) == (
        "198.51.100.8"
    )
    # The website relays that same edge-made value: two visitors, two buckets.
    assert registration_client_ip(request("10.255.254.10", "198.51.100.8"), settings) == (
        "198.51.100.8"
    )
    assert registration_client_ip(request("10.255.254.10", "203.0.113.7"), settings) == (
        "203.0.113.7"
    )
    assert registration_client_ip(request("10.255.254.20", "203.0.113.9"), settings) == (
        "203.0.113.9"
    )
    # A malformed header from the edge falls back to the edge itself.
    assert registration_client_ip(request("10.255.254.20", "not-an-ip"), settings) == (
        "10.255.254.20"
    )
    # Every other peer is untrusted: its header is ignored.
    for peer in ("10.255.254.11", "10.255.254.19", "10.255.254.21", "10.255.254.2", "203.0.113.5"):
        assert registration_client_ip(request(peer, "198.51.100.8"), settings) == peer
