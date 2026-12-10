"""A follow-up from a held sender is counted as its own abuse kind and nothing
else: the reply is the stored message's reply, and no other count, limit,
strike or alert moves."""

import pytest

from core import abuse, cache
from core.models import AbuseCount, Alert
from tests import turnstile as fake
from tests.test_contact import SENT
from tests.test_spam_strikes import (
    OTHER,
    dropped,
    hold,
    next_day,
    send,
    strikes,
)

pytestmark = pytest.mark.django_db


@pytest.fixture(autouse=True)
def fresh_stand_in():
    fake.spent.clear()
    fake.asked.clear()


def counts():
    abuse.flush()
    return {row.kind: row.count for row in AbuseCount.objects.filter(day=abuse.today())}


def spam_keys():
    client = cache.client()
    return {
        key.decode(): client.get(key)
        for pattern in (
            "contact:spam:*",
            "contact:human:*",
            "contact:body:*",
            "alert:*",
        )
        for key in client.keys(pattern)
    }


def test_a_held_follow_up_counts_once_as_held_dropped(monkeypatch):
    hold()
    next_day(monkeypatch)
    before_counts = counts()
    before_strikes, before_alerts = strikes(), Alert.objects.count()

    stored_answer = send(OTHER)
    after_stored = counts()
    after_stored_keys = spam_keys()
    dropped_answer = send()
    after_dropped_keys = spam_keys()

    assert before_counts.get(abuse.HELD_DROPPED, 0) == 0
    assert after_stored.get(abuse.HELD_DROPPED, 0) == 0
    after = counts()
    assert after[abuse.HELD_DROPPED] == 1
    assert {k: v for k, v in after.items() if k != abuse.HELD_DROPPED} == {
        k: v for k, v in after_stored.items() if k != abuse.HELD_DROPPED
    }
    assert dropped() == 1
    assert dropped_answer.status_code == stored_answer.status_code == 201
    assert dropped_answer.json() == stored_answer.json() == SENT
    assert dropped_answer.content == stored_answer.content
    assert sorted(dropped_answer.items()) == sorted(stored_answer.items())
    assert strikes() == before_strikes
    assert Alert.objects.count() == before_alerts
    # The dropped message changed no spam, human, body or alert key.
    assert after_dropped_keys == after_stored_keys
