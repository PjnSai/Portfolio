"""Redis down: passkey sign-in, elevate and the owner's request count keep
working, everything else that needs Redis still fails closed."""

import importlib
import logging
import time
from types import SimpleNamespace

import pytest
import redis
from django.test import RequestFactory
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url

from config import limits
from core import cache, passkeys, ratelimit
from core.models import AdminCredential
from tests.conftest import COOKIE, PLACEHOLDER_ID

pytestmark = pytest.mark.django_db

DEAD_REDIS = "redis://127.0.0.1:1/0"


@pytest.fixture
def redis_down(settings):
    settings.REDIS_URL = DEAD_REDIS


def signed(options):
    challenge = base64url_to_bytes(options["challenge"])
    assert len(challenge) == passkeys.SIGNED_LENGTH
    return challenge


def with_challenge(options, challenge):
    return {**options, "challenge": bytes_to_base64url(challenge)}


def verify_login(api, credential):
    return api.post("/login/verify", {"credential": credential})


# The acceptance test


def test_with_redis_down_passkey_sign_in_and_desk_still_work(api, passkey, redis_down):
    assert api.login(passkey).status_code == 200
    assert api.cookie

    for path in (
        "/session",
        "/passkeys",
        "/audit",
        "/sections",
        "/settings",
        "/palettes",
        "/trash",
        "/messages",
        "/vital-actions",
    ):
        assert api.get(path).status_code == 200, path

    created = api.post("/sections", {"type": "text", "title": "About"})
    assert created.status_code == 201
    section = created.json()["id"]
    hidden = api.post(f"/sections/{section}/visibility", {"visible": False})
    assert hidden.status_code == 200
    assert api.post(f"/sections/{section}/trash").status_code == 200
    assert api.post(f"/sections/{section}/restore").status_code == 200

    assert api.elevate(passkey).status_code == 200
    assert api.get("/session").json()["elevated"] is True

    assert api.post("/logout").status_code == 200


# Signed challenges


def test_a_signed_challenge_signs_in_once(api, passkey, redis_down):
    options = api.post("/login/options").json()
    signed(options)
    assertion = passkey.get(options)

    first = verify_login(api, assertion)
    assert first.status_code == 200
    api.csrf = first.json()["csrf_token"]

    assert verify_login(api, assertion).status_code == 401


def test_a_replay_is_refused_when_the_counter_is_not_zero(new_api, passkey, redis_down):
    options = new_api().post("/login/options").json()
    assertion = passkey.get(options)

    assert verify_login(new_api(), assertion).status_code == 200
    assert AdminCredential.objects.get().sign_count > 0
    replay = verify_login(new_api(), assertion)

    assert replay.status_code == 401
    assert COOKIE not in replay.cookies


def test_two_workers_cannot_both_take_one_assertion(passkey, redis_down, monkeypatch):
    assertion = passkey.get(passkeys.authentication_options("login"))
    # The second worker read the passkey before the first one saved it.
    read_early = AdminCredential.objects.get()

    assert passkeys.authenticate(assertion, "login") is not None
    monkeypatch.setattr(passkeys, "_stored", lambda credential: read_early)
    assert passkeys.authenticate(assertion, "login") is None


def test_an_expired_signed_challenge_is_refused(api, passkey, redis_down, monkeypatch):
    issued_at = time.time() - limits.PASSKEY_FALLBACK_CHALLENGE_SECONDS - 1
    monkeypatch.setattr(passkeys, "time", SimpleNamespace(time=lambda: issued_at))
    options = api.post("/login/options").json()
    monkeypatch.setattr(passkeys, "time", time)

    assert verify_login(api, passkey.get(options)).status_code == 401


def test_a_signed_challenge_is_good_until_its_expiry(
    api, passkey, redis_down, monkeypatch
):
    issued_at = time.time() - limits.PASSKEY_FALLBACK_CHALLENGE_SECONDS + 5
    monkeypatch.setattr(passkeys, "time", SimpleNamespace(time=lambda: issued_at))
    options = api.post("/login/options").json()
    monkeypatch.setattr(passkeys, "time", time)

    assert verify_login(api, passkey.get(options)).status_code == 200


@pytest.mark.parametrize("part", ["random", "expiry", "mac"])
def test_a_tampered_signed_challenge_is_refused(api, passkey, redis_down, part):
    options = api.post("/login/options").json()
    challenge = bytearray(signed(options))
    at = {
        "random": 0,
        "expiry": passkeys.SIGNED_RANDOM_BYTES + passkeys.SIGNED_EXPIRY_BYTES - 1,
        "mac": passkeys.SIGNED_LENGTH - 1,
    }[part]
    challenge[at] ^= 1

    tampered = with_challenge(options, bytes(challenge))
    assert verify_login(api, passkey.get(tampered)).status_code == 401


def test_a_signed_challenge_for_elevate_does_not_sign_in(api, passkey, redis_down):
    options = passkeys.authentication_options("elevate", PLACEHOLDER_ID)
    signed(options)

    assert verify_login(api, passkey.get(options)).status_code == 401


def test_a_signed_login_challenge_does_not_elevate(signed_in, passkey, settings):
    settings.REDIS_URL = DEAD_REDIS
    options = passkeys.authentication_options("login")

    response = signed_in.post("/elevate/verify", {"credential": passkey.get(options)})
    assert response.status_code == 403


def test_a_signed_challenge_for_another_session_does_not_elevate(
    signed_in, passkey, settings
):
    settings.REDIS_URL = DEAD_REDIS
    options = passkeys.authentication_options("elevate", PLACEHOLDER_ID)

    response = signed_in.post("/elevate/verify", {"credential": passkey.get(options)})
    assert response.status_code == 403
    assert signed_in.get("/session").json()["elevated"] is False


def test_a_signed_challenge_is_refused_once_redis_is_back(api, passkey, settings):
    working = settings.REDIS_URL
    settings.REDIS_URL = DEAD_REDIS
    options = api.post("/login/options").json()
    signed(options)
    settings.REDIS_URL = working

    response = verify_login(api, passkey.get(options))
    assert response.status_code == 401
    assert COOKIE not in response.cookies


def test_a_stored_challenge_fails_if_redis_goes_down_before_verify(
    api, passkey, settings
):
    options = api.post("/login/options").json()
    assert len(base64url_to_bytes(options["challenge"])) != passkeys.SIGNED_LENGTH
    settings.REDIS_URL = DEAD_REDIS

    assert verify_login(api, passkey.get(options)).status_code == 503


def test_with_redis_up_sign_in_still_stores_its_challenge(api, passkey):
    options = api.post("/login/options").json()
    challenge = base64url_to_bytes(options["challenge"])

    assert len(challenge) != passkeys.SIGNED_LENGTH
    assert cache.client().exists(passkeys._challenge_name("login", "", challenge))


def test_a_challenge_from_one_worker_verifies_in_another(api, passkey, redis_down):
    options = api.post("/login/options").json()
    assertion = passkey.get(options)

    importlib.reload(passkeys)
    cache._connect.cache_clear()
    with ratelimit._lock:
        ratelimit._local_counts.clear()
        ratelimit._skip_redis_until = 0.0

    assert verify_login(api, assertion).status_code == 200


def test_an_empty_redis_url_gives_no_signed_challenge(api, passkey, settings):
    settings.REDIS_URL = ""

    assert api.post("/login/options").status_code == 503


# Recovery and first passkey stay closed


def test_recovery_and_bootstrap_still_fail_closed_with_redis_down(api, redis_down):
    for path in ("/recovery/options", "/recovery/verify"):
        assert api.post(path, {"key": "x"}).status_code == 503, path
    for path in ("/bootstrap/options", "/bootstrap/verify"):
        assert api.post(path, {"token": "x"}).status_code == 503, path


# The owner's request count in memory


class Clock:
    def __init__(self, wall, mono=1000.0):
        self.wall = wall
        self.mono = mono

    def time(self):
        return self.wall

    def monotonic(self):
        return self.mono


@pytest.fixture
def clock(monkeypatch):
    # Start of a UTC minute, so a test has the whole minute.
    now = Clock(wall=float(int(time.time() // 60) * 60))
    monkeypatch.setattr(ratelimit, "time", now)
    monkeypatch.setattr(ratelimit, "_monotonic", now.monotonic)
    return now


def owner_request(address="203.0.113.7"):
    return RequestFactory().get("/", REMOTE_ADDR=address)


def test_the_cap_counts_in_memory_and_resets_next_minute(clock, redis_down):
    request = owner_request()
    limit = limits.ADMIN_REQUESTS_PER_MINUTE

    assert all(ratelimit.request_cap(request) is None for _ in range(limit))
    assert ratelimit.request_cap(request) == 60

    clock.wall += 60
    assert ratelimit.request_cap(request) is None


def test_the_cap_tells_how_long_to_wait(clock, redis_down):
    request = owner_request()
    for _ in range(limits.ADMIN_REQUESTS_PER_MINUTE):
        ratelimit.request_cap(request)

    clock.wall += 45
    assert ratelimit.request_cap(request) == 15


def test_each_client_has_its_own_count_in_memory(clock, redis_down):
    for _ in range(limits.ADMIN_REQUESTS_PER_MINUTE + 1):
        ratelimit.request_cap(owner_request("203.0.113.7"))

    assert ratelimit.request_cap(owner_request("203.0.113.8")) is None


def test_the_memory_keeps_only_the_current_minute(clock, redis_down):
    ratelimit.request_cap(owner_request("203.0.113.7"))
    ratelimit.request_cap(owner_request("203.0.113.8"))
    assert len(ratelimit._local_counts) == 2

    clock.wall += 60
    ratelimit.request_cap(owner_request("203.0.113.9"))

    minute = int(clock.wall // 60)
    assert [held[1] for held in ratelimit._local_counts] == [minute]


@pytest.fixture
def failing_redis(monkeypatch):
    calls = []

    def down():
        calls.append(1)
        raise redis.ConnectionError("down")

    monkeypatch.setattr(cache, "client", down)
    return calls


def test_the_breaker_skips_redis_then_tries_again(clock, failing_redis, caplog):
    request = owner_request()
    caplog.set_level(logging.WARNING, logger="core.ratelimit")

    ratelimit.request_cap(request)
    assert len(failing_redis) == 1

    clock.mono += limits.REDIS_BREAKER_SECONDS - 0.1
    ratelimit.request_cap(request)
    ratelimit.request_cap(request)
    assert len(failing_redis) == 1
    assert len(caplog.records) == 1

    clock.mono += 0.1
    ratelimit.request_cap(request)
    assert len(failing_redis) == 2
    assert len(caplog.records) == 2


def test_once_redis_is_back_it_counts_again(clock, failing_redis, monkeypatch):
    request = owner_request()
    ratelimit.request_cap(request)
    monkeypatch.undo()
    monkeypatch.setattr(ratelimit, "time", clock)
    monkeypatch.setattr(ratelimit, "_monotonic", clock.monotonic)

    clock.mono += limits.REDIS_BREAKER_SECONDS
    ratelimit.request_cap(request)

    minute = int(clock.wall // 60)
    key = f"requests:{ratelimit.client_key(request)}:{minute}"
    assert cache.client().get(key) == b"1"


def test_an_empty_redis_url_is_refused_even_with_the_breaker_open(clock, settings):
    ratelimit._skip_redis_until = clock.mono + 1000
    settings.REDIS_URL = ""

    with pytest.raises(cache.NotConfigured):
        ratelimit.request_cap(owner_request())


def test_the_public_caps_still_need_redis(redis_down):
    with pytest.raises(redis.RedisError):
        ratelimit.public_post_cap(owner_request())


# Redis out of requests: Upstash past its plan answers every command with an
# error instead of dropping the connection.

QUOTA = "ERR max requests limit exceeded"


class OutOfRequests:
    def __getattr__(self, name):
        def refuse(*args, **kwargs):
            raise redis.ResponseError(QUOTA)

        return refuse


@pytest.fixture
def out_of_requests(monkeypatch):
    monkeypatch.setattr(cache, "client", lambda: OutOfRequests())


def test_redis_out_of_requests_is_an_outage_not_a_misconfiguration():
    assert cache.outage(redis.ResponseError(QUOTA)) is True
    assert cache.outage(cache.NotConfigured("REDIS_URL is not set")) is False


def test_with_redis_out_of_requests_passkey_sign_in_and_desk_still_work(
    api, passkey, out_of_requests
):
    assert api.login(passkey).status_code == 200
    for path in ("/session", "/sections", "/settings", "/messages"):
        assert api.get(path).status_code == 200, path
    assert api.elevate(passkey).status_code == 200


def test_with_redis_out_of_requests_public_reads_answer(client, out_of_requests):
    assert client.get("/api/v1/site").status_code == 200
    assert client.get("/api/v1/status").status_code == 200


def test_with_redis_out_of_requests_the_contact_form_fails_closed(out_of_requests):
    from tests.test_contact import stored, submit

    response = submit()

    assert response.status_code == 503
    assert stored() == []
