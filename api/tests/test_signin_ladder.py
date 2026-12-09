"""The sign-in ladder: wrong recovery keys and bootstrap tokens per address.

Cool-down ends are stored values, so they are checked by moving the ladder's
own clock; key expiries are Redis TTLs and are checked as TTLs.
"""

import logging
import re
import threading
import time
from datetime import timedelta

import pytest
import redis
from django.test import RequestFactory

from core import abuse, admin_views, alerts, cache, limits, ratelimit
from core.models import AdminCredential, Alert, AuditLog
from tests.authenticator import SoftAuthenticator
from tests.conftest import abuse_count
from tests.notifiers import Recorder
from tests.test_login import bootstrap
from tests.test_owner import recover

pytestmark = pytest.mark.django_db

LADDER = [(5, 15 * 60), (3, 60 * 60), (1, 6 * 60 * 60), (1, 24 * 60 * 60)]
WEEK = 7 * 24 * 60 * 60
LIMITED = {"detail": "Too many requests.", "code": "rate_limited"}
HOME = "127.0.0.1"


class Clock:
    def __init__(self):
        self.now = float(int(time.time()))

    def __call__(self):
        return self.now

    def advance(self, seconds):
        self.now += seconds


@pytest.fixture
def clock(monkeypatch):
    moved = Clock()
    monkeypatch.setattr(ratelimit, "_clock", moved)
    return moved


def key(address=HOME):
    return f"signin:{ratelimit.keyed(f'ip:{address}')}"


def held(address=HOME):
    return {
        name.decode(): int(value)
        for name, value in cache.client().hgetall(key(address)).items()
    }


def at(address):
    return {"Cf-Connecting-Ip": address} if address != HOME else None


def guess_key(api, address=HOME, value="wrong-recovery-key"):
    return api.post("/recovery/options", {"key": value}, headers=at(address))


def guess_token(api, address=HOME, value="wrong-token"):
    return api.post("/bootstrap/options", {"token": value}, headers=at(address))


def guesses(new_api, times, address=HOME):
    return [guess_key(new_api(), address).status_code for _ in range(times)]


def lockouts():
    return [context for event, context in Recorder.sent if event == "lockout"]


def test_the_ladder_is_one_fixed_table():
    assert [tuple(step) for step in limits.SIGN_IN_LADDER] == LADDER
    assert limits.SIGN_IN_KEEP == timedelta(days=7)
    assert limits.SIGN_IN_ALERT_STEPS == (3, 4)


def test_the_ladder_is_listed_in_the_fixed_limits():
    rows = {row["name"]: (row["value"], row["unit"]) for row in limits.fixed()}

    assert rows["sign_in_step_1_failures"] == (5, "count")
    assert rows["sign_in_step_1_cool_down"] == (15, "minutes")
    assert rows["sign_in_step_2_failures"] == (3, "count")
    assert rows["sign_in_step_2_cool_down"] == (60, "minutes")
    assert rows["sign_in_step_3_failures"] == (1, "count")
    assert rows["sign_in_step_3_cool_down"] == (360, "minutes")
    assert rows["sign_in_step_4_failures"] == (1, "count")
    assert rows["sign_in_step_4_cool_down"] == (1440, "minutes")
    assert rows["sign_in_ladder_kept"] == (WEEK // 60, "minutes")


def test_each_step_waits_its_length_and_24_hours_repeats(new_api, clock):
    climb = [*LADDER, LADDER[-1], LADDER[-1]]
    for number, (failures, seconds) in enumerate(climb, start=1):
        assert guesses(new_api, failures) == [401] * failures, number
        state = held()
        assert state["until"] == clock.now + seconds
        assert state["step"] == min(number + 1, 4)
        assert state["failures"] == 0

        refused = guess_key(new_api())
        assert refused.status_code == 429
        assert int(refused["Retry-After"]) == seconds

        clock.advance(seconds - 1)
        assert int(guess_key(new_api())["Retry-After"]) == 1
        clock.advance(1)

    # Never a permanent block: after the last wait the key is looked at again.
    assert guess_key(new_api()).status_code == 401


def test_failures_below_a_step_do_not_start_a_cool_down(new_api, clock):
    assert guesses(new_api, 4) == [401] * 4
    assert held() == {"step": 1, "failures": 4, "until": 0}


def test_a_refused_attempt_does_not_extend_the_cool_down(new_api, clock):
    guesses(new_api, 5)
    before = held()
    ttl = cache.client().ttl(key())

    clock.advance(60)
    refused = [guess_key(new_api()) for _ in range(3)]

    for response in refused:
        assert response.status_code == 429
        assert response.json() == LIMITED
        assert response["Retry-After"] == str(15 * 60 - 60)
    assert held() == before
    assert cache.client().ttl(key()) <= ttl


def test_a_failure_racing_into_a_cool_down_does_not_extend_it(new_api, clock):
    guesses(new_api, 5)
    before = held()
    cache.client().expire(key(), 100)

    clock.advance(60)
    ratelimit.sign_in_failed(RequestFactory().post("/"))

    assert held() == before
    assert cache.client().ttl(key()) > WEEK - 10


def test_a_cool_down_is_checked_before_the_key_or_token(new_api, monkeypatch):
    authenticator = SoftAuthenticator()
    response = bootstrap(new_api(), authenticator)
    recovery_key = response.json()["recovery_key"]
    guesses(new_api, 5)

    def never(*args):
        raise AssertionError("checked during a cool-down")

    monkeypatch.setattr(admin_views, "_recovery_key_matches", never)
    monkeypatch.setattr(admin_views, "_bootstrap_open", never)
    for path, body in [
        ("/recovery/options", {"key": recovery_key}),
        ("/recovery/verify", {"key": recovery_key}),
        ("/bootstrap/options", {"token": "bootstrap-token"}),
        ("/bootstrap/verify", {"token": "bootstrap-token"}),
    ]:
        refused = new_api().post(path, body)
        assert refused.status_code == 429, path
        assert refused.json() == LIMITED
        assert 0 < int(refused["Retry-After"]) <= 15 * 60
    assert AdminCredential.objects.count() == 1


def test_bootstrap_and_recovery_guesses_climb_the_same_ladder(new_api, db):
    statuses = [guess_token(new_api()).status_code for _ in range(3)]
    statuses += [guess_key(new_api()).status_code for _ in range(2)]

    assert statuses == [401] * 5
    assert guess_token(new_api()).status_code == 429
    assert guess_key(new_api()).status_code == 429
    assert AuditLog.objects.filter(event="bootstrap_failed").count() == 3
    assert AuditLog.objects.filter(event="recovery_failed").count() == 2


def test_the_key_goes_7_days_after_the_last_failure(new_api, clock):
    guess_key(new_api())
    assert WEEK - 10 < cache.client().ttl(key()) <= WEEK

    cache.client().expire(key(), 100)
    guess_key(new_api())

    assert WEEK - 10 < cache.client().ttl(key()) <= WEEK


def test_the_key_outlives_the_longest_cool_down():
    longest = max(seconds for _, seconds in LADDER)

    assert limits.SIGN_IN_KEEP.total_seconds() > longest


def test_a_passkey_sign_in_resets_the_ladder(new_api, passkey, clock):
    guesses(new_api, 5)
    clock.advance(15 * 60)
    guesses(new_api, 2)
    assert held()["step"] == 2

    assert new_api().login(passkey).status_code == 200

    assert not cache.client().exists(key())
    assert guesses(new_api, 4) == [401] * 4
    assert held() == {"step": 1, "failures": 4, "until": 0}


def test_a_recovery_resets_the_ladder(new_api, db):
    response = bootstrap(new_api(), SoftAuthenticator())
    recovery_key = response.json()["recovery_key"]
    guesses(new_api, 4)

    assert recover(new_api(), recovery_key, SoftAuthenticator()).status_code == 201

    assert not cache.client().exists(key())


def test_passkey_sign_in_is_never_blocked_by_the_ladder(new_api, passkey, clock):
    guesses(new_api, 5)
    assert guess_key(new_api()).status_code == 429

    api = new_api()
    assert api.post("/login/options").status_code == 200
    assert new_api().login(passkey).status_code == 200


def test_failed_passkey_sign_ins_are_not_counted_by_the_ladder(new_api, passkey):
    statuses = [new_api().login(SoftAuthenticator()).status_code for _ in range(12)]

    assert statuses == [401] * 12
    assert not cache.client().exists(key())
    assert guess_key(new_api()).status_code == 401
    assert held() == {"step": 1, "failures": 1, "until": 0}


def test_failed_passkey_sign_ins_still_raise_the_failed_sign_ins_alert(
    new_api, passkey, settings
):
    settings.ALERT_SIGN_IN_FAILURES = 5

    for _ in range(5):
        new_api().login(SoftAuthenticator())

    assert abuse_count(abuse.LOGIN_FAILED) == 5
    assert list(Alert.objects.values_list("kind", flat=True)) == [
        alerts.FAILED_SIGN_INS
    ]
    assert lockouts() == []


def test_two_parallel_failures_are_both_counted(db):
    run_together(2)

    assert held() == {"step": 1, "failures": 2, "until": 0}


def test_parallel_failures_start_one_cool_down(clock, monkeypatch):
    started = []
    monkeypatch.setattr(ratelimit, "_cool_down_started", started.append)

    run_together(20)

    assert started == [1]
    assert held() == {"step": 2, "failures": 0, "until": clock.now + 15 * 60}


def run_together(count):
    request = RequestFactory().post("/")
    gate = threading.Barrier(count)
    errors = []

    def fail():
        try:
            gate.wait()
            ratelimit.sign_in_failed(request)
        except Exception as error:  # pragma: no cover - reported below
            errors.append(error)

    threads = [threading.Thread(target=fail) for _ in range(count)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert errors == []


def test_ipv6_addresses_in_one_64_share_a_ladder(new_api, db):
    same = [f"2001:db8:1:2::{n}" for n in range(1, 5)] + ["2001:db8:1:2:ffff::9"]
    for address in same:
        assert guess_key(new_api(), address).status_code == 401

    assert guess_key(new_api(), "2001:db8:1:2:abcd::1").status_code == 429
    assert guess_key(new_api(), "2001:db8:1:3::1").status_code == 401
    assert held("2001:db8:1:2::/64")["step"] == 2
    assert cache.client().exists(key("2001:db8:1:3::/64"))


def climb_to(new_api, clock, steps, address=HOME):
    for failures, seconds in LADDER[:steps]:
        guesses(new_api, failures, address)
        clock.advance(seconds)


def test_lockout_alerts_come_at_steps_3_and_4_only(new_api, clock):
    climb_to(new_api, clock, 2)
    assert lockouts() == []
    assert list(
        AuditLog.objects.filter(event="lockout").values_list("detail", flat=True)
    ) == [{"scope": "sign-in-step-1"}, {"scope": "sign-in-step-2"}]

    guesses(new_api, 1)
    assert lockouts() == [{"scope": "sign-in-step-3"}]
    clock.advance(6 * 60 * 60)

    guesses(new_api, 1)
    assert lockouts() == [{"scope": "sign-in-step-3"}, {"scope": "sign-in-step-4"}]
    assert AuditLog.objects.filter(event="lockout").count() == 4


def test_lockout_alert_text_says_how_long_and_names_no_address():
    six = alerts.summary("lockout", {"scope": "sign-in-step-3"})
    day = alerts.summary("lockout", {"scope": "sign-in-step-4"})

    assert six == (
        "Recovery and first sign-in were paused for 6 hours for one client "
        "after repeated wrong keys or tokens."
    )
    assert day == (
        "Recovery and first sign-in were paused for 24 hours for one client "
        "after repeated wrong keys or tokens."
    )


@pytest.mark.parametrize(
    "path,body",
    [
        ("/recovery/options", {"key": "x"}),
        ("/recovery/verify", {"key": "x"}),
        ("/bootstrap/options", {"token": "x"}),
        ("/bootstrap/verify", {"token": "x"}),
    ],
)
def test_redis_down_fails_closed(new_api, monkeypatch, path, body):
    api = new_api()
    api.fetch_csrf()

    def down():
        raise redis.ConnectionError("down")

    def never(*args):
        raise AssertionError("checked with Redis down")

    # Past the guard's own Redis check, so the ladder's read is what fails.
    monkeypatch.setattr(ratelimit, "request_cap", lambda request: None)
    monkeypatch.setattr(cache, "client", down)
    monkeypatch.setattr(admin_views, "_recovery_key_matches", never)
    monkeypatch.setattr(admin_views, "_bootstrap_open", never)

    response = api.post(path, body)

    assert response.status_code == 503
    assert not AuditLog.objects.filter(event__endswith="_failed").exists()


def test_redis_down_fails_closed_at_the_guard_too(new_api, settings, db):
    api = new_api()
    api.fetch_csrf()
    settings.REDIS_URL = ""

    assert guess_key(api).status_code == 503
    assert guess_token(api).status_code == 503


def test_no_address_or_guess_is_stored_logged_or_alerted(new_api, clock, caplog):
    address = "198.51.100.77"
    recovery_guess = "recovery-guess-5678"
    bootstrap_guess = "bootstrap-guess-1234"
    secrets = [address, recovery_guess, bootstrap_guess, "198.51.100"]
    caplog.set_level(logging.DEBUG)

    for failures, seconds in LADDER:
        for n in range(failures):
            if n % 2:
                guess_token(new_api(), address, bootstrap_guess)
            else:
                guess_key(new_api(), address, recovery_guess)
        guess_key(new_api(), address, recovery_guess)
        clock.advance(seconds)

    client = cache.client()
    ladder_keys = [name.decode() for name in client.scan_iter("signin:*")]
    assert ladder_keys == [key(address)]
    assert re.fullmatch(r"signin:[0-9a-f]{64}", ladder_keys[0])
    assert set(held(address)) == {"step", "failures", "until"}

    stored = []
    for name in client.scan_iter():
        stored.append(name.decode())
        kind = client.type(name).decode()
        if kind == "string":
            stored.append(client.get(name).decode())
        elif kind == "hash":
            stored.extend(
                f"{k.decode()}={v.decode()}" for k, v in client.hgetall(name).items()
            )
    details = AuditLog.objects.values_list("detail", flat=True)
    stored += [str(detail) for detail in details]
    stored += list(Alert.objects.values_list("summary", flat=True))
    stored += [str(sent) for sent in Recorder.sent]
    stored.append(caplog.text)
    text = "\n".join(stored)
    for secret in secrets:
        assert secret not in text
    assert len(lockouts()) == 2
