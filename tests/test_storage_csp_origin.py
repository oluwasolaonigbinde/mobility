import json
import subprocess
import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

ROOT = Path(__file__).resolve().parents[1]


@contextmanager
def live_caddy(tmp_path, endpoint):
    config = (ROOT / "Caddyfile").read_text().replace("{$EDGE_HOSTNAME}", ":8080", 1)
    config = config.replace(
        "\n\t@public_api",
        '\n\thandle /csp-probe {\n\t\trespond "CSP probe" 200\n\t}\n\n\t@public_api',
        1,
    )
    path = tmp_path / "Caddyfile"
    path.write_text(config)
    map_dir = tmp_path / "map"
    map_dir.mkdir(exist_ok=True)
    container = subprocess.check_output(
        [
            "docker",
            "run",
            "--pull=never",
            "--detach",
            "--rm",
            "--publish",
            "127.0.0.1::8080",
            "--env",
            f"OBJECT_STORAGE_PUBLIC_ENDPOINT_URL={endpoint}",
            "--volume",
            f"{path}:/etc/caddy/Caddyfile:ro",
            "--volume",
            f"{map_dir}:/srv/map:ro",
            "caddy:2.8-alpine",
        ],
        text=True,
    ).strip()
    try:
        details = json.loads(subprocess.check_output(["docker", "inspect", container], text=True))[
            0
        ]
        port = details["NetworkSettings"]["Ports"]["8080/tcp"][0]["HostPort"]
        # Docker publishes the port before Caddy listens on it. Linux's
        # docker-proxy accepts and then resets that early connection, which
        # surfaces as a bare ConnectionResetError rather than a URLError, so the
        # wait must cover every OSError. A crash-looping container must still
        # fail loudly instead of being swallowed by a quiet retry budget.
        deadline = time.monotonic() + 30.0
        while True:
            try:
                with urlopen(f"http://127.0.0.1:{port}/csp-probe", timeout=2) as response:
                    policy = response.headers["Content-Security-Policy"]
                break
            except OSError:
                state = json.loads(
                    subprocess.check_output(["docker", "inspect", container], text=True)
                )[0]["State"]
                if not state.get("Running"):
                    raise AssertionError(
                        f"caddy exited before serving the probe: {state.get('Status')} "
                        f"exit={state.get('ExitCode')}"
                    ) from None
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.1)
        yield f"http://127.0.0.1:{port}/csp-probe", policy
    finally:
        subprocess.run(
            ["docker", "stop", "--time", "1", container], check=True, capture_output=True
        )


@pytest.mark.parametrize(
    ("endpoint", "expected"),
    [
        ("https://objects.example.com", "https://objects.example.com"),
        ("https://objects.example.com:9443/bucket/path", "https://objects.example.com:9443"),
        ("http://[::1]:9000/bucket", "http://[::1]:9000"),
        ("https://*.example.com", ""),
        ("https://objects.example.com; connect-src *", ""),
        ("https://user:password@objects.example.com", ""),
        ("", ""),
    ],
)
def test_live_caddy_csp_uses_only_the_exact_storage_origin(tmp_path, endpoint, expected):
    with live_caddy(tmp_path, endpoint) as (_, policy):
        directives = {parts[0]: parts[1:] for part in policy.split(";") if (parts := part.split())}
        assert directives["connect-src"] == ["'self'", *([expected] if expected else [])]
        assert directives["img-src"] == ["'self'", "data:", "blob:"]
        assert directives["default-src"] == ["'self'"]
        assert directives["frame-ancestors"] == ["'none'"]
        assert "*" not in policy


def test_live_caddy_serves_only_the_mounted_map_files(tmp_path):
    map_dir = tmp_path / "map"
    map_dir.mkdir()
    (map_dir / "style.json").write_text('{"version": 8}')
    (map_dir / "nigeria-1.pmtiles").write_bytes(b"PMTiles\x03" + bytes(1000))

    def fetch(path, headers=None):
        try:
            with urlopen(Request(base + path, headers=headers or {}), timeout=5) as response:
                return response.status, response.headers, response.read()
        except HTTPError as error:
            return error.code, error.headers, error.read()

    with live_caddy(tmp_path, "") as (url, _):
        base = url.removesuffix("/csp-probe")
        status, headers, body = fetch("/map/style.json")
        assert (status, body) == (200, b'{"version": 8}')
        assert headers["Cache-Control"] == "no-cache"
        assert "openfreemap" not in headers["Content-Security-Policy"]
        status, headers, body = fetch("/map/nigeria-1.pmtiles", {"Range": "bytes=0-6"})
        assert (status, body) == (206, b"PMTiles")
        assert headers["Cache-Control"] == "public, max-age=86400"
        assert fetch("/map/missing.pbf")[0] == 404
        # Dot segments are cleaned before routing, so they never reach the map root.
        for path in ("/map/../Caddyfile", "/map/%2e%2e/%2e%2e/etc/caddy/Caddyfile"):
            status, _, body = fetch(path)
            assert status != 200 and b"handle_path" not in body


def test_browser_upload_accepts_configured_origin_and_blocks_another(tmp_path):
    received = []
    app_origin = ""

    class Storage(BaseHTTPRequestHandler):
        def do_POST(self):
            received.append(self.server.server_port)
            self.rfile.read(int(self.headers.get("content-length", "0")))
            self.send_response(200)
            self.send_header("Access-Control-Allow-Origin", app_origin)
            self.end_headers()

        def log_message(self, *_args):
            pass

    allowed = ThreadingHTTPServer(("127.0.0.1", 0), Storage)
    hostile = ThreadingHTTPServer(("127.0.0.1", 0), Storage)
    for server in (allowed, hostile):
        threading.Thread(target=server.serve_forever, daemon=True).start()
    endpoint = f"http://127.0.0.1:{allowed.server_port}"
    try:
        with live_caddy(tmp_path, endpoint) as (url, _):
            app_origin = url.removesuffix("/csp-probe")
            source = """
                import { chromium } from '@playwright/test';
                import assert from 'node:assert/strict';
                let input = ''; for await (const chunk of process.stdin) input += chunk;
                const args = JSON.parse(input);
                const browser = await chromium.launch({headless: true});
                try {
                    const page = await browser.newPage();
                    await page.goto(args.url);
                    const results = await page.evaluate(async ({allowed, hostile}) => {
                        const upload = async (url) => {
                            const form = new FormData();
                            form.append('file', new Blob(['synthetic upload']), 'test.txt');
                            try { return (await fetch(url, {method:'POST', body:form})).ok; }
                            catch { return false; }
                        };
                        return [await upload(allowed), await upload(hostile)];
                    }, args);
                    assert.deepEqual(results, [true, false]);
                } finally { await browser.close(); }
            """
            browser_result = subprocess.run(
                ["node", "--input-type=module", "-e", source],
                cwd=ROOT / "frontend",
                input=json.dumps(
                    {
                        "url": url,
                        "allowed": endpoint,
                        "hostile": f"http://127.0.0.1:{hostile.server_port}",
                    }
                ),
                text=True,
                capture_output=True,
                timeout=30,
            )
            assert browser_result.returncode == 0, browser_result.stderr
            assert received == [allowed.server_port]
    finally:
        for server in (allowed, hostile):
            server.shutdown()
            server.server_close()
