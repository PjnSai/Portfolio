"""The Cloudflare Access signing keys, fetched by the real key client from a
local server. PyJWT refuses redirects itself; these tests would catch a version
that stopped doing so, and pin the cache and refresh the check relies on."""

import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from django.conf import settings

from core import access
from tests.conftest import access_token

REAL_FETCH = access.fetch_signing_key
REDIRECTS = [301, 302, 307, 308]
ELSEWHERE = "/elsewhere"


@pytest.fixture(scope="module")
def other_key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def key_set(**keys):
    found = []
    for kid, key in keys.items():
        jwk = jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key(), as_dict=True)
        found.append({**jwk, "kid": kid, "use": "sig", "alg": "RS256"})
    return json.dumps({"keys": found}).encode()


def signed(key, kid):
    token = access_token(key)
    claims = jwt.decode(token, options={"verify_signature": False})
    return jwt.encode(claims, key, algorithm="RS256", headers={"kid": kid})


class Certs(BaseHTTPRequestHandler):
    def do_GET(self):
        server = self.server
        server.seen.append(self.path)
        status, body = (
            server.answers.pop(0) if len(server.answers) > 1 else server.answers[0]
        )
        self.send_response(status)
        if 300 <= status < 400:
            port = server.server_address[1]
            self.send_header("Location", f"http://127.0.0.1:{port}{ELSEWHERE}?k=1")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


@pytest.fixture
def certs(monkeypatch):
    """The real key client, as core.access makes it, pointed at a local server."""
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Certs)
    httpd.seen, httpd.answers, httpd.asked_for = [], [(200, b"{}")], []
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    local = f"http://127.0.0.1:{httpd.server_address[1]}/cdn-cgi/access/certs"
    client = access._jwks.__wrapped__(local)

    def jwks(url):
        httpd.asked_for.append(url)
        return client

    monkeypatch.setattr(access, "fetch_signing_key", REAL_FETCH)
    monkeypatch.setattr(access, "_jwks", jwks)
    yield httpd
    httpd.shutdown()
    httpd.server_close()


@pytest.fixture
def clock(monkeypatch):
    """Moves the key client's clock on without waiting."""
    start, offset = time.monotonic(), [0.0]
    monkeypatch.setattr(time, "monotonic", lambda: start + offset[0])
    return offset


def test_a_good_key_set_verifies_a_valid_token(certs, access_key):
    certs.answers = [(200, key_set(current=access_key))]

    assert access.is_valid(signed(access_key, "current")) is True
    assert access.is_valid(signed(access_key, "current")) is True

    assert certs.seen == ["/cdn-cgi/access/certs"]
    assert certs.asked_for[0] == (
        f"https://{settings.CF_ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs"
    )


@pytest.mark.parametrize("status", REDIRECTS)
def test_a_redirect_on_the_key_fetch_fails_closed(certs, access_key, status):
    certs.answers = [(status, key_set(current=access_key))]

    assert access.is_valid(signed(access_key, "current")) is False

    assert len(certs.seen) == 1
    assert not any(path.startswith(ELSEWHERE) for path in certs.seen)


@pytest.mark.django_db
@pytest.mark.parametrize("status", [302, 500])
def test_an_admin_request_is_refused_when_the_key_fetch_fails(certs, api, status):
    certs.answers = [(status, b"{}")]

    assert api.post("/login/options").status_code == 403
    assert not any(path.startswith(ELSEWHERE) for path in certs.seen)


@pytest.mark.parametrize(
    "body", [b"not json", b"[]", b'{"keys": []}', b'{"keys": [{"kty": "RSA"}]}']
)
def test_a_bad_key_set_fails_closed(certs, access_key, body):
    certs.answers = [(200, body)]

    assert access.is_valid(signed(access_key, "current")) is False


def test_an_unknown_kid_refreshes_once_then_fails(certs, clock, access_key, other_key):
    certs.answers = [(200, key_set(current=access_key))]
    assert access.is_valid(signed(access_key, "current")) is True
    clock[0] = 31

    assert access.is_valid(signed(other_key, "unknown")) is False

    assert len(certs.seen) == 2


def test_an_unknown_kid_soon_after_a_fetch_does_not_fetch_again(
    certs, access_key, other_key
):
    certs.answers = [(200, key_set(current=access_key))]
    assert access.is_valid(signed(access_key, "current")) is True

    assert access.is_valid(signed(other_key, "unknown")) is False

    assert len(certs.seen) == 1


def test_a_rotated_key_is_found_by_the_refresh(certs, clock, access_key, other_key):
    certs.answers = [
        (200, key_set(current=access_key)),
        (200, key_set(current=access_key, rotated=other_key)),
    ]
    assert access.is_valid(signed(access_key, "current")) is True
    clock[0] = 31

    assert access.is_valid(signed(other_key, "rotated")) is True

    assert len(certs.seen) == 2
