"""Every email sent in a UTC day is counted, required or not. At
EMAIL_DAILY_HARD_CAP nothing more goes out; at EMAIL_DAILY_ALERT_AT one alert
is raised for the day. The fake transport keeps everything off the network."""

import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest
import redis

from core import abuse, alerts, cache, notify, ratelimit
from core.models import AbuseCount, Alert, AuditLog

pytestmark = pytest.mark.django_db

ALL = [
    "core.notify.DatabaseNotifier",
    "core.notify.LogNotifier",
    "core.notify.ResendNotifier",
]
DAY = datetime(2026, 4, 1, 9, 0, tzinfo=UTC)


class FakeResponse:
    status = 200

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class Transport:
    def __init__(self):
        self.sent = []

    def __call__(self, request, timeout):
        self.sent.append(json.loads(request.data))
        return FakeResponse()

    def subjects(self):
        return [item["subject"] for item in self.sent]


@pytest.fixture
def configured(settings):
    settings.RESEND_API_KEY = "re_test_" + "k" * 24
    settings.NOTICE_EMAIL_FROM = "notices@mail.portfolio.test"
    settings.NOTICE_EMAIL_TO = "owner-inbox@portfolio.test"
    settings.NOTIFIERS = ALL
    return settings


@pytest.fixture
def transport(monkeypatch):
    fake = Transport()
    monkeypatch.setattr(notify, "urlopen", fake)
    return fake


@pytest.fixture
def day(monkeypatch):
    """The notifier reads this clock; Redis keys and the alert table keep the
    real one."""
    clock = SimpleNamespace(at=DAY)
    monkeypatch.setattr(notify, "timezone", SimpleNamespace(now=lambda: clock.at))
    return clock


def sent_today(at=DAY):
    value = cache.client().get(f"all-emails:{at.date().isoformat()}")
    return int(value) if value else 0


def required_notice(n=1):
    for _ in range(n):
        notify.send_required("vital_action_requested", kind="add_passkey")


def optional_notice(n=1):
    for _ in range(n):
        notify.send_if_possible("error_spike", count=20, minutes=5)


def skipped():
    abuse.flush()
    rows = AbuseCount.objects.filter(day=abuse.today(), kind=abuse.NOTICE_SKIPPED)
    return rows.first().count if rows.exists() else 0


def test_the_limits_are_a_hundred_and_an_alert_at_fifty(settings):
    assert settings.EMAIL_DAILY_HARD_CAP == 100
    assert settings.EMAIL_DAILY_ALERT_AT == 50
    assert settings.NOTICE_EMAIL_DAILY_BUDGET == 20


def test_the_total_counts_required_and_other_emails(configured, transport, day):
    required_notice(2)
    optional_notice(3)

    assert len(transport.sent) == 5
    assert sent_today() == 5


def test_an_email_that_is_not_sent_is_not_counted(configured, transport, day):
    notify.send_if_possible("not_an_email_event")

    assert transport.sent == []
    assert sent_today() == 0


def test_the_total_starts_again_each_utc_day(configured, transport, day):
    required_notice(2)
    day.at = DAY + timedelta(days=1)
    required_notice(1)

    assert sent_today(DAY) == 2
    assert sent_today(DAY + timedelta(days=1)) == 1


def test_the_budget_of_twenty_for_other_notices_still_holds(configured, transport, day):
    optional_notice(25)

    assert len(transport.sent) == 20
    assert sent_today() == 20
    assert skipped() == 5

    required_notice(1)
    assert len(transport.sent) == 21


def test_other_notices_stop_at_the_hundred_even_with_budget_left(
    configured, transport, day
):
    configured.NOTICE_EMAIL_DAILY_BUDGET = 50
    configured.EMAIL_DAILY_HARD_CAP = 5
    configured.EMAIL_DAILY_ALERT_AT = 1000
    required_notice(4)

    optional_notice(3)

    assert len(transport.sent) == 5
    assert skipped() == 2


def test_a_required_notice_is_refused_at_the_hundred(configured, transport, day):
    configured.EMAIL_DAILY_HARD_CAP = 3
    configured.EMAIL_DAILY_ALERT_AT = 1000
    required_notice(3)

    with pytest.raises(notify.Undelivered):
        required_notice(1)

    assert len(transport.sent) == 3
    entry = AuditLog.objects.get(event="email_cap_reached")
    assert entry.actor == "system"
    assert entry.detail == {"notice": "vital_action_requested", "required": True}


def test_a_vital_action_is_refused_when_its_notice_cannot_go(
    elevated, configured, transport, day
):
    configured.EMAIL_DAILY_HARD_CAP = 1
    configured.EMAIL_DAILY_ALERT_AT = 1000
    required_notice(1)

    response = elevated.post(
        "/vital-actions/request",
        {
            "kind": "cv_switches",
            "payload": {"view": False, "request": True, "instant_download": True},
        },
    )

    assert response.status_code == 503
    assert len(transport.sent) == 1
    assert AuditLog.objects.filter(
        event="vital_action_refused", detail__reason="notice not sent"
    ).exists()


def test_the_first_refusal_of_the_day_is_audited_once_for_other_notices(
    configured, transport, day
):
    configured.NOTICE_EMAIL_DAILY_BUDGET = 50
    configured.EMAIL_DAILY_HARD_CAP = 2
    configured.EMAIL_DAILY_ALERT_AT = 1000
    optional_notice(6)

    assert len(transport.sent) == 2
    entries = AuditLog.objects.filter(event="email_cap_reached")
    assert entries.count() == 1
    assert entries.get().detail == {"notice": "error_spike", "required": False}


def test_the_alert_fires_once_a_day_when_the_count_reaches_the_mark(
    configured, transport, day
):
    configured.EMAIL_DAILY_ALERT_AT = 3
    configured.NOTICE_EMAIL_DAILY_BUDGET = 50

    required_notice(2)
    assert not Alert.objects.filter(kind=alerts.MANY_EMAILS).exists()
    required_notice(1)
    required_notice(4)

    assert Alert.objects.filter(kind=alerts.MANY_EMAILS).count() == 1
    assert transport.subjects().count("Portfolio: Many emails sent today") == 1
    # Three notices, the alert's own email, then four more.
    assert sent_today() == 8

    day.at = DAY + timedelta(days=1)
    required_notice(3)
    assert Alert.objects.filter(kind=alerts.MANY_EMAILS).count() == 2


def test_the_alert_email_is_a_required_notice(configured, transport, day):
    configured.EMAIL_DAILY_ALERT_AT = 2
    configured.NOTICE_EMAIL_DAILY_BUDGET = 0

    required_notice(2)

    assert Alert.objects.filter(kind=alerts.MANY_EMAILS).count() == 1
    assert "Portfolio: Many emails sent today" in transport.subjects()
    assert len(transport.sent) == 3


def test_the_alert_goes_out_after_twenty_other_and_thirty_required_emails(
    configured, transport, day
):
    configured.NOTICE_EMAIL_DAILY_BUDGET = 20
    configured.EMAIL_DAILY_ALERT_AT = 50

    optional_notice(20)
    required_notice(29)
    assert not Alert.objects.filter(kind=alerts.MANY_EMAILS).exists()
    required_notice(1)

    assert Alert.objects.filter(kind=alerts.MANY_EMAILS).count() == 1
    assert transport.subjects().count("Portfolio: Many emails sent today") == 1
    assert sent_today() == 51
    assert skipped() == 0


def test_the_alert_is_refused_like_any_email_past_the_hundred(
    configured, transport, day
):
    configured.NOTICE_EMAIL_DAILY_BUDGET = 100
    configured.EMAIL_DAILY_ALERT_AT = 3
    cache.client().set(f"all-emails:{DAY.date().isoformat()}", 100)

    notify._tell_many_emails(3)

    assert "Portfolio: Many emails sent today" not in transport.subjects()
    assert Alert.objects.filter(kind=alerts.MANY_EMAILS).count() == 1
    entry = AuditLog.objects.get(event="email_cap_reached")
    assert entry.detail == {"notice": "many_emails", "required": True}


def test_the_alert_summary_takes_a_number_only():
    text = alerts.summary(alerts.MANY_EMAILS, {"count": "a@example.com"})

    assert "@" not in text
    assert text.startswith("0 emails")
    assert "50" in alerts.summary(alerts.MANY_EMAILS, {"count": 50})


def test_the_alert_is_a_known_kind_with_an_email():
    assert alerts.MANY_EMAILS in alerts.KINDS
    assert alerts.EVENTS[alerts.MANY_EMAILS] == alerts.MANY_EMAILS
    subject, body = notify.email_text(alerts.MANY_EMAILS, {"count": 50})
    assert subject == "Portfolio: Many emails sent today"
    assert "50 emails" in body


def test_with_the_total_unreadable_a_required_notice_goes_and_others_do_not(
    configured, transport, monkeypatch
):
    real = ratelimit.hit

    def total_down(name, seconds):
        if name.startswith("all-emails"):
            raise redis.ConnectionError("down")
        return real(name, seconds)

    monkeypatch.setattr(ratelimit, "hit", total_down)

    optional_notice(1)
    assert transport.sent == []
    assert Alert.objects.filter(kind="error_spike").exists()
    assert skipped() == 1

    required_notice(1)
    assert len(transport.sent) == 1


def test_with_redis_down_nothing_changes_from_before(
    configured, transport, monkeypatch
):
    def down(*args, **kwargs):
        raise redis.ConnectionError("down")

    monkeypatch.setattr(ratelimit, "hit", down)

    optional_notice(1)
    assert transport.sent == []
    required_notice(1)
    assert len(transport.sent) == 1
