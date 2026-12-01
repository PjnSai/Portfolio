"""Outbound calls never follow a redirect. A local server stands in for every
service and answers with a redirect to another path on itself; the call must
fail and the server must never see a request for that path."""

import json
import logging
import threading
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError
from urllib.request import HTTPHandler, HTTPSHandler

import pytest

from core import deploy, outbound, purge, storage, turnstile
from core.models import AuditLog

LEAK = "redirect-token-" + "z" * 24
ELSEWHERE = "/elsewhere"
REDIRECTS = [301, 302, 307, 308]
KEY = "0123456789abcdef0123456789abcdef-480.webp"
ZONE = "0" * 32
PURGE_TOKEN = "purge-token-" + "p" * 24
HOOK = "https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/abc-123"


class Service(BaseHTTPRequestHandler):
    def _answer(self):
        server = self.server
        length = int(self.headers.get("Content-Length") or 0)
        self.rfile.read(length)
        server.seen.append((self.command, self.path, dict(self.headers)))
        if server.token_ok and self.path.startswith("/computeMetadata/"):
            body = json.dumps({"access_token": "gcs-token"}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_response(server.status)
        port = server.server_address[1]
        self.send_header("Location", f"http://127.0.0.1:{port}{ELSEWHERE}?t={LEAK}")
        self.send_header("Content-Length", "0")
        self.end_headers()

    do_GET = do_POST = do_DELETE = _answer

    def log_message(self, *args):
        pass


def _local(port):
    def connect(host, timeout=None, **kwargs):
        return HTTPConnection("127.0.0.1", port, timeout=timeout)

    return connect


class HttpToLocal(HTTPHandler):
    def __init__(self, port):
        super().__init__()
        self.port = port

    def http_open(self, req):
        return self.do_open(_local(self.port), req)


class HttpsToLocal(HTTPSHandler):
    def __init__(self, port):
        super().__init__()
        self.port = port

    def https_open(self, req):
        return self.do_open(_local(self.port), req)


@pytest.fixture
def server(monkeypatch):
    """Every outbound address, http or https, reaches this one server through
    the real no-redirect opener."""
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Service)
    httpd.seen, httpd.status, httpd.token_ok = [], 302, True
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    port = httpd.server_address[1]
    monkeypatch.setattr(
        outbound, "_opener", outbound.opener(HttpToLocal(port), HttpsToLocal(port))
    )
    yield httpd
    httpd.shutdown()
    httpd.server_close()


def never_followed(server, calls=1):
    assert len(server.seen) == calls
    assert not any(path.startswith(ELSEWHERE) for _, path, _ in server.seen)


def nothing_logged(caplog):
    assert LEAK not in caplog.text
    assert ELSEWHERE not in caplog.text


def test_the_opener_refuses_redirects_itself():
    assert outbound.NoRedirect().redirect_request() is None
    assert any(isinstance(h, outbound.NoRedirect) for h in outbound._opener.handlers)


@pytest.mark.parametrize("status", REDIRECTS)
def test_turnstile_fails_on_a_redirect(server, settings, caplog, status):
    server.status = status
    settings.TURNSTILE_SECRET_KEY = "secret-" + "s" * 24

    with caplog.at_level(logging.DEBUG), pytest.raises(turnstile.Unavailable):
        turnstile.CloudflareVerifier().verify("visitor-token")

    never_followed(server)
    nothing_logged(caplog)


@pytest.mark.django_db
@pytest.mark.parametrize("status", REDIRECTS)
def test_cache_purge_fails_on_a_redirect(server, settings, caplog, status):
    server.status = status
    settings.CACHE_PURGER = "core.purge.CloudflarePurger"
    settings.CLOUDFLARE_ZONE_ID, settings.CLOUDFLARE_PURGE_TOKEN = ZONE, PURGE_TOKEN

    with caplog.at_level(logging.DEBUG):
        assert purge.run("test") is False

    never_followed(server)
    assert purge.failed_at() is not None
    nothing_logged(caplog)
    assert PURGE_TOKEN not in caplog.text


@pytest.mark.django_db
@pytest.mark.parametrize("status", REDIRECTS)
def test_deploy_hook_fails_on_a_redirect(server, settings, caplog, status):
    server.status = status
    settings.SITE_DEPLOYER = "core.deploy.PagesDeployer"
    settings.PAGES_DEPLOY_HOOK_URL = HOOK

    with caplog.at_level(logging.DEBUG):
        result = deploy.request("test")

    never_followed(server)
    assert result["result"] == "failed"
    entry = AuditLog.objects.get(event="site_deploy_requested")
    assert entry.detail == {
        "reason": "test",
        "result": "failed",
        "error": "DeployFailed",
    }
    nothing_logged(caplog)
    assert "abc-123" not in caplog.text


@pytest.mark.parametrize("status", REDIRECTS)
@pytest.mark.parametrize(
    "call",
    [
        lambda gcs: gcs.save(KEY, b"image-bytes", "image/webp"),
        lambda gcs: gcs.read(KEY),
        lambda gcs: gcs.delete(KEY),
    ],
    ids=["save", "read", "delete"],
)
def test_storage_fails_on_a_redirect(server, call, status):
    server.status = status

    with pytest.raises(HTTPError) as raised:
        call(storage.GcsStorage("media-bucket"))

    assert raised.value.code == status
    # The token request, then the storage call that was refused.
    never_followed(server, calls=2)
    assert server.seen[1][2]["Authorization"] == "Bearer gcs-token"


@pytest.mark.parametrize("status", REDIRECTS)
def test_storage_token_request_fails_on_a_redirect(server, status):
    server.status, server.token_ok = status, False

    with pytest.raises(HTTPError):
        storage.GcsStorage("media-bucket").read(KEY)

    never_followed(server)
