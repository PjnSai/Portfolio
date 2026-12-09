"""Two strikes for spam: a sender whose message fails the spam checks twice
within a week is held for two weeks, and their messages are answered as if
stored and dropped. A repeated body counts against its own sender only.
Everything lives in Redis under keyed hashes."""

import json
import logging
import re

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from core import audit, cache, contact, erase
from core.models import AuditLog, ContactMessage
from tests import turnstile as fake
from tests.conftest import new_message
from tests.test_contact import ADDRESS, BODY, SENT, stored, submit
from tests.test_contact_migrations import at_latest  # noqa: F401
from tests.test_cv_request import good as cv_request
from tests.test_cv_request import send as send_cv_request

pytestmark = pytest.mark.django_db

SENDER = "repeat.offender@strike-example.org"
OTHER = "someone.else@strike-example.org"
TRAP = {"website": "filled by a bot"}
DAY = contact.DAY
_ips = iter(range(1, 10**6))


@pytest.fixture(autouse=True)
def fresh_stand_in():
    fake.spent.clear()
    fake.asked.clear()


def ip():
    """A new address for each send, so the per-address limits stay out of the
    way unless a test means to reach them."""
    n = next(_ips)
    return f"198.51.{100 + n // 250}.{n % 250 + 1}"


def text(n=None):
    return f"{BODY} Strike reference {next(_ips) if n is None else n}."


def send(email=SENDER, **overrides):
    overrides.setdefault("body", text())
    return submit(ip=overrides.pop("ip", None) or ip(), email=email, **overrides)


def spam(email=SENDER, **overrides):
    return send(email, **{**TRAP, **overrides})


def sender(email=SENDER):
    return contact.email_hash(email)


def strikes(email=SENDER):
    value = cache.client().get(f"contact:strike:{sender(email)}")
    return int(value or 0)


def held(email=SENDER):
    return bool(cache.client().exists(f"contact:hold:{sender(email)}"))


def dropped(email=SENDER):
    return int(cache.client().get(f"contact:dropped:{sender(email)}") or 0)


def ttl(kind, email=SENDER):
    return cache.client().ttl(f"contact:{kind}:{sender(email)}")


def next_day(monkeypatch, days=1):
    """Move the form's clock on, so the day's per-email and per-address
    counters start again."""
    later = contact.now() + days * DAY
    monkeypatch.setattr(contact, "now", lambda: later)


def hold(email=SENDER):
    """Hold a sender the way the form does: two strikes."""
    assert spam(email).status_code == 201
    assert spam(email).status_code == 201
    assert held(email)


def redis_contents():
    client = cache.client()
    found = {}
    for key in client.keys("*"):
        kind = client.type(key).decode()
        found[key.decode()] = client.get(key) if kind == "string" else kind
    return found


# A held sender's answer


def test_a_dropped_follow_up_gets_byte_for_byte_a_stored_answer(monkeypatch):
    hold()
    next_day(monkeypatch)
    before = len(stored())
    fake.asked.clear()

    with CaptureQueriesContext(connection) as dropped_queries:
        dropped_answer = send()
    asked_dropped = list(fake.asked)
    fake.asked.clear()
    with CaptureQueriesContext(connection) as stored_queries:
        stored_answer = send(OTHER)

    assert len(asked_dropped) == 1 and len(fake.asked) == 1
    assert dropped_answer.status_code == stored_answer.status_code == 201
    assert dropped_answer.content == stored_answer.content
    assert dropped_answer.json() == SENT
    assert sorted(dropped_answer.items()) == sorted(stored_answer.items())
    assert len(stored()) == before + 1
    assert stored()[-1].email == OTHER
    # The same statements up to the store step, which reads the retention
    # periods and writes the row; a dropped message stops before it.
    dropped_sql, stored_sql = shapes(dropped_queries), shapes(stored_queries)
    assert dropped_sql == stored_sql[:-2]
    assert "retention_spam_days" in stored_sql[-2]
    assert stored_sql[-1].startswith('INSERT INTO "contact_messages"')
    assert not any(sql.startswith("INSERT") for sql in dropped_sql)


def shapes(queries):
    """Each statement with its literal values and savepoint names blanked, so
    two runs of the same code compare equal."""
    return [
        re.sub(r'"s\d+_x\d+"', '"savepoint"', re.sub(r"'[^']*'", "?", q["sql"]))
        for q in queries.captured_queries
    ]


def test_a_held_sender_is_counted_and_nothing_is_stored(monkeypatch, caplog):
    caplog.set_level(logging.INFO)
    hold()
    next_day(monkeypatch)
    caplog.clear()
    before = len(stored())

    assert send().status_code == 201
    assert send(body=text()).status_code == 201

    assert len(stored()) == before
    assert dropped() == 2
    lines = [r.getMessage() for r in caplog.records if r.name.startswith("core")]
    assert lines == ["contact outcome=held_dropped"] * 2


def test_a_held_sender_still_meets_the_per_email_limit(monkeypatch):
    hold()
    next_day(monkeypatch)

    assert send().status_code == 201
    assert send().status_code == 201
    assert send().status_code == 429
    assert dropped() == 2


def test_a_dropped_message_is_not_a_strike_and_uses_no_daily_cap(monkeypatch):
    hold()
    next_day(monkeypatch)
    window = int(contact.now() // DAY)
    before = strikes()
    client = cache.client()
    markers = sorted(client.keys("contact:body:*"))

    assert spam().status_code == 201

    assert strikes() == before
    assert client.get(f"contact:spam:{window}") is None
    assert client.get(f"contact:human:{window}") is None
    assert sorted(client.keys("contact:body:*")) == markers


def test_the_hold_is_checked_after_turnstile_and_the_per_email_limit(monkeypatch):
    hold()
    next_day(monkeypatch)

    assert send(turnstile="wrong").json()["code"] == "challenge"
    assert dropped() == 0
    send()
    send()
    assert send().status_code == 429
    assert dropped() == 2


# Strikes


def test_the_first_strike_quarantines_and_does_not_hold():
    response = spam()

    assert response.status_code == 201
    assert response.json() == SENT
    assert [m.status for m in stored()] == ["spam"]
    assert strikes() == 1
    assert not held()


def test_the_second_strike_quarantines_and_holds():
    spam()
    response = spam(age=0, website="")

    assert response.json() == SENT
    assert [m.status for m in stored()] == ["spam", "spam"]
    assert strikes() == 2
    assert held()


@pytest.mark.parametrize(
    "fault",
    [
        {"website": "x"},
        {"age": 0},
        {"body": "See https://a.example http://b.example www.c.example now."},
        {"body": "Casino viagra and lottery, see https://a.example https://b.example"},
    ],
    ids=["trap field", "too fast", "links", "keywords"],
)
def test_each_spam_check_is_a_strike(fault):
    send(**fault)

    assert stored()[0].status == "spam"
    assert strikes() == 1


def test_good_messages_from_different_senders_never_strike():
    for n in range(5):
        assert send(f"sender{n}@strike-example.org").status_code == 201

    assert [m.status for m in stored()] == ["new"] * 5
    assert not cache.client().keys("contact:strike:*")
    assert not cache.client().keys("contact:hold:*")


def test_a_repeat_from_the_same_sender_is_a_strike(monkeypatch):
    words = text()
    assert send(body=words).status_code == 201
    assert strikes() == 0

    send(body=words.upper())

    assert [m.status for m in stored()] == ["new", "spam"]
    assert strikes() == 1


def test_a_repeated_message_is_quarantined_but_no_strike_for_another_sender():
    # The same scenario as test_contact.test_a_repeated_message_is_quarantined.
    words = "Please buy my product today, it is very good and cheap."
    assert send("one@example.com", body=words).status_code == 201

    send("two@example.com", body="  " + words.upper() + "\n")

    assert [m.status for m in stored()] == ["new", "spam"]
    assert strikes("one@example.com") == 0
    assert strikes("two@example.com") == 0


def test_another_senders_repeat_that_also_fails_a_check_is_a_strike():
    words = text()
    send(OTHER, body=words)

    send(body=words, age=0)

    assert strikes() == 1
    assert strikes(OTHER) == 0


def test_the_repeat_marker_holds_the_first_senders_hash():
    words = text()
    send(OTHER, body=words)
    send(body=words)

    (key,) = cache.client().keys("contact:body:*")
    assert cache.client().get(key).decode() == sender(OTHER)


def test_a_strike_dropped_by_the_spam_cap_still_counts(settings):
    settings.CONTACT_SPAM_DAILY_CAP = 0

    assert spam().status_code == 201

    assert stored() == []
    assert strikes() == 1


def test_two_strikes_both_dropped_by_the_spam_cap_still_hold(settings):
    settings.CONTACT_SPAM_DAILY_CAP = 0
    spam()
    spam()

    assert stored() == []
    assert held()


# What is not a strike


def test_cv_only_requests_never_earn_strikes():
    for n in range(2):
        response = send_cv_request(
            cv_request(email=SENDER, website="filled", note=f"Note {n}."), ip=ip()
        )
        assert response.status_code == 201

    assert [m.kind for m in stored()] == ["cv_request"] * 2
    assert [m.status for m in stored()] == ["spam"] * 2
    assert strikes() == 0
    assert not held()


def test_a_repeated_cv_only_request_is_not_a_strike():
    request = cv_request(email=SENDER, note="Same note.")
    send_cv_request(request, ip=ip())
    send_cv_request({**request, "turnstile": cv_request()["turnstile"]}, ip=ip())

    assert [m.status for m in stored()] == ["new", "spam"]
    assert strikes() == 0


def test_a_message_sent_with_the_cv_tick_earns_strikes():
    # The form sends the message to /contact and the CV tick as a request
    # with no note; the message is the one that is judged.
    spam()
    send_cv_request(cv_request(email=SENDER, website="filled", note=""), ip=ip())

    assert sorted(m.kind for m in stored()) == ["cv_request", "message"]
    assert strikes() == 1


def test_a_held_senders_cv_request_is_dropped_too(monkeypatch):
    hold()
    next_day(monkeypatch)
    before = len(stored())

    response = send_cv_request(cv_request(email=SENDER, note=""), ip=ip())

    assert response.status_code == 201
    assert len(stored()) == before
    assert dropped() == 1


def test_turnstile_failures_are_not_strikes():
    for token in ("wrong", "", None):
        assert spam(turnstile=token).status_code == 400

    assert stored() == []
    assert strikes() == 0


def test_the_per_email_limit_refusal_is_not_a_strike():
    send()
    send()

    assert spam().status_code == 429
    assert strikes() == 0


def test_the_per_address_limit_refusal_is_not_a_strike():
    for n in range(3):
        send(f"a{n}@strike-example.org", ip=ADDRESS)

    assert spam(ip=ADDRESS).status_code == 429
    assert strikes() == 0


def test_the_inbox_full_and_daily_cap_refusals_are_not_strikes(settings):
    settings.CONTACT_DAILY_CAP = 1
    send(OTHER)

    response = spam()

    assert response.status_code == 429
    assert strikes() == 0


# How long they last


def test_a_strike_lasts_seven_days_and_a_hold_fourteen():
    spam()
    first = ttl("strike")
    spam()

    assert 7 * DAY - 60 < first <= 7 * DAY
    assert 7 * DAY - 60 < ttl("strike") <= 7 * DAY
    assert 14 * DAY - 60 < ttl("hold") <= 14 * DAY


def test_the_dropped_count_ends_with_the_hold(monkeypatch):
    hold()
    cache.client().expire(f"contact:hold:{sender()}", 5 * DAY)
    next_day(monkeypatch)

    send()

    assert 5 * DAY - 60 < ttl("dropped") <= 5 * DAY


def test_once_the_hold_and_strikes_end_the_sender_starts_again(monkeypatch):
    hold()
    # What Redis does when the expiry passes.
    cache.client().delete(f"contact:hold:{sender()}", f"contact:strike:{sender()}")
    next_day(monkeypatch, days=14)

    assert send().status_code == 201
    assert stored()[-1].status == "new"
    spam()
    assert strikes() == 1
    assert not held()


def test_a_strike_that_ended_does_not_count_towards_a_hold(monkeypatch):
    spam()
    cache.client().delete(f"contact:strike:{sender()}")
    next_day(monkeypatch, days=7)

    spam()

    assert strikes() == 1
    assert not held()


# Clearing a sender


def sender_keys(email=SENDER):
    h = sender(email)
    return [f"contact:{kind}:{h}" for kind in ("hold", "strike", "dropped")]


def held_with_drops(monkeypatch):
    hold()
    next_day(monkeypatch)
    send()
    assert all(cache.client().exists(key) for key in sender_keys())
    return ContactMessage.objects.filter(email=SENDER).first()


def assert_cleared():
    assert not any(cache.client().exists(key) for key in sender_keys())


def test_release_clears_the_hold_and_audits_the_id_only(elevated, monkeypatch):
    message = held_with_drops(monkeypatch)

    response = elevated.post(f"/messages/{message.id}/release")

    assert response.status_code == 200
    assert response.json()["id"] == str(message.id)
    assert_cleared()
    entry = AuditLog.objects.order_by("-seq").first()
    assert (entry.event, entry.detail) == ("sender_released", {"id": str(message.id)})
    assert audit.verify_chain().ok


def test_release_needs_elevation(signed_in, monkeypatch):
    message = held_with_drops(monkeypatch)

    response = signed_in.post(f"/messages/{message.id}/release")

    assert response.status_code == 403
    assert response.json()["code"] == "elevation_required"
    assert held()


def test_release_of_an_unknown_message_is_not_found(elevated):
    response = elevated.post("/messages/00000000-0000-4000-8000-000000000000/release")

    assert response.status_code == 404


def test_release_takes_no_fields(elevated, monkeypatch):
    message = held_with_drops(monkeypatch)

    assert elevated.post(f"/messages/{message.id}/release", {"x": 1}).status_code == 400
    assert held()


def test_a_released_sender_gets_through(elevated, monkeypatch):
    message = held_with_drops(monkeypatch)
    elevated.post(f"/messages/{message.id}/release")
    before = len(stored())

    send(ip=ip())

    assert len(stored()) == before + 1


def test_not_spam_clears_the_sender(signed_in, monkeypatch):
    message = held_with_drops(monkeypatch)

    assert signed_in.post(f"/messages/{message.id}/not-spam").status_code == 200

    assert_cleared()


def test_block_sender_clears_the_sender(elevated, monkeypatch):
    message = held_with_drops(monkeypatch)

    response = elevated.post(f"/messages/{message.id}/block", {"keep_address": False})

    assert response.status_code == 200
    assert_cleared()


def test_erase_sender_clears_the_sender(monkeypatch, at_latest):  # noqa: F811
    message = held_with_drops(monkeypatch)

    erase.run({"email_hash": message.email_hash, "also_block": False})

    assert_cleared()
    assert not ContactMessage.objects.filter(email=SENDER).exists()


def test_clearing_one_sender_leaves_another(signed_in, monkeypatch):
    message = held_with_drops(monkeypatch)
    spam(OTHER)

    signed_in.post(f"/messages/{message.id}/not-spam")

    assert strikes(OTHER) == 1


# The Spam tab


def test_the_spam_listing_shows_held_and_dropped(signed_in, monkeypatch):
    held_with_drops(monkeypatch)
    send()
    spam(OTHER)

    rows = signed_in.get("/messages", {"status": "spam"}).json()["results"]

    flags = {(row["email"], row["held"], row["dropped"]) for row in rows}
    assert flags == {(SENDER, True, 2), (OTHER, False, 0)}
    assert len(rows) == 3


def test_other_tabs_have_no_sender_flags(signed_in):
    send()

    (row,) = signed_in.get("/messages").json()["results"]

    assert "held" not in row and "dropped" not in row


class Recording:
    """A Redis client that notes each command it is asked to run."""

    def __init__(self, client, calls):
        self._client, self._calls = client, calls

    def __getattr__(self, name):
        found = getattr(self._client, name)
        if callable(found):
            self._calls.append(name)
        return found


def listing_cost(api, monkeypatch, **params):
    real = cache.client
    calls = []
    monkeypatch.setattr(cache, "client", lambda: Recording(real(), calls))
    with CaptureQueriesContext(connection) as queries:
        response = api.get("/messages", params)
    monkeypatch.setattr(cache, "client", real)
    assert response.status_code == 200
    return len(queries.captured_queries), calls


def test_the_flags_cost_one_redis_read_and_no_query(signed_in, monkeypatch):
    for n in range(4):
        spam(f"s{n}@strike-example.org")
    for n in range(4):
        new_message(email=f"n{n}@strike-example.org", status="archived")
    signed_in.get("/messages")

    queries_plain, calls_plain = listing_cost(signed_in, monkeypatch, status="archived")
    queries_spam, calls_spam = listing_cost(signed_in, monkeypatch, status="spam")

    assert queries_spam == queries_plain
    extra = list(calls_spam)
    for call in calls_plain:
        extra.remove(call)
    assert extra == ["mget"]


# Nothing readable is kept


def test_no_address_email_or_text_reaches_redis_logs_or_audit(
    elevated,
    monkeypatch,
    caplog,
    at_latest,  # noqa: F811
):
    caplog.set_level(logging.DEBUG)
    words = "A private message with words nobody else should read, marmalade."
    address = "192.0.2.77"
    spam(body=words, ip=address)
    spam(body=words + " again", ip="192.0.2.78")
    next_day(monkeypatch)
    send(body=words + " dropped", ip="192.0.2.79")
    send(OTHER, body=words, ip="192.0.2.80")
    message = ContactMessage.objects.filter(email=SENDER).first()
    elevated.get("/messages", {"status": "spam"})
    elevated.post(f"/messages/{message.id}/release")

    everything = json.dumps(
        {
            k: v.decode() if isinstance(v, bytes) else v
            for k, v in redis_contents().items()
        }
    )
    everything += caplog.text
    everything += json.dumps(list(AuditLog.objects.values()), default=str)
    for private in (SENDER, OTHER, SENDER.split("@")[0], words, "marmalade", address):
        assert private not in everything
    for key in redis_contents():
        if key.startswith(("contact:hold:", "contact:strike:", "contact:dropped:")):
            assert key.rsplit(":", 1)[1] in {sender(), sender(OTHER)}
