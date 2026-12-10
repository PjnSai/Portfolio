"""The daily job's rules for ended sessions, finished vital actions and old
revisions, and the default periods a new settings row starts with."""

import uuid
from datetime import timedelta
from io import StringIO

import pytest
from django.core.management import call_command
from django.utils import timezone

from config import limits
from core import audit, content, retention, sessions
from core.models import AuditLog, Owner, PendingAction, Revision, Session

pytestmark = pytest.mark.django_db

DAY = timedelta(days=1)
NOW = timezone.now().replace(microsecond=0)
Status = PendingAction.Status


@pytest.fixture(autouse=True)
def fixed_time(monkeypatch):
    monkeypatch.setattr(retention.timezone, "now", lambda: NOW)


def session(**fields):
    values = {
        "owner": Owner.objects.get(),
        "token_hash": uuid.uuid4().hex * 2,
        "created_at": NOW - 30 * DAY,
        "authenticated_at": NOW,
        "last_seen_at": NOW,
    }
    values.update(fields)
    return Session.objects.create(**values)


def action(status=Status.EXECUTED, resolved_days=None, **fields):
    values = {
        "kind": "erase_sender",
        "status": status,
        "requested_at": NOW - 400 * DAY,
        "execute_after": NOW - 399 * DAY,
        "expires_at": NOW - 398 * DAY,
        "resolved_at": None if resolved_days is None else NOW - resolved_days * DAY,
    }
    values.update(fields)
    return PendingAction.objects.create(**values)


def revisions(count, entity="section", entity_id=None):
    entity_id = entity_id or uuid.uuid4()
    for version in range(1, count + 1):
        Revision.objects.create(
            entity=entity, entity_id=entity_id, version=version, data={}
        )
    return entity_id


def versions(entity_id):
    return sorted(
        Revision.objects.filter(entity_id=entity_id).values_list("version", flat=True)
    )


def left(model):
    return set(model.objects.values_list("id", flat=True))


# Sessions

SESSION_CUT = NOW - limits.RETENTION_SESSION_DAYS * DAY


def test_a_session_revoked_past_the_period_is_deleted():
    old = session(revoked_at=SESSION_CUT - DAY)
    edge = session(revoked_at=SESSION_CUT)
    inside = session(revoked_at=SESSION_CUT + DAY)

    counts = retention.run()

    assert left(Session) == {inside.id}
    assert {old.id, edge.id}.isdisjoint(left(Session))
    assert counts["sessions_deleted"] == 2


def test_a_session_that_went_idle_past_the_period_is_deleted():
    old = session(last_seen_at=SESSION_CUT - sessions.IDLE - DAY)
    inside = session(last_seen_at=SESSION_CUT - sessions.IDLE + DAY)
    just_inside = session(
        last_seen_at=SESSION_CUT - sessions.IDLE + timedelta(seconds=1)
    )

    retention.run()

    assert left(Session) == {inside.id, just_inside.id}
    assert old.id not in left(Session)


def test_a_session_past_its_absolute_limit_for_the_period_is_deleted():
    signed_in = SESSION_CUT - sessions.ABSOLUTE
    old = session(authenticated_at=signed_in - DAY, last_seen_at=NOW)
    inside = session(authenticated_at=signed_in + DAY, last_seen_at=NOW)

    retention.run()

    assert left(Session) == {inside.id}
    assert old.id not in left(Session)


def test_a_live_session_is_never_deleted():
    live = session()

    retention.run()

    assert left(Session) == {live.id}


# Vital actions

VITAL_DAYS = limits.RETENTION_VITAL_ACTION_DAYS


@pytest.mark.parametrize("status", [Status.EXECUTED, Status.CANCELLED, Status.EXPIRED])
def test_a_finished_action_past_the_period_is_deleted(status):
    old = action(status, resolved_days=VITAL_DAYS + 1)
    edge = action(status, resolved_days=VITAL_DAYS)
    inside = action(status, resolved_days=VITAL_DAYS - 1)

    counts = retention.run()

    assert left(PendingAction) == {inside.id}
    assert {old.id, edge.id}.isdisjoint(left(PendingAction))
    assert counts["vital_actions_deleted"] == 2


def test_a_waiting_action_is_never_deleted_even_long_past_its_expiry():
    waiting = action(Status.PENDING)
    stale = action(Status.PENDING, resolved_days=VITAL_DAYS * 10)

    retention.run()

    assert left(PendingAction) == {waiting.id, stale.id}


def test_a_finished_action_with_no_resolved_time_is_kept():
    unknown = action(Status.EXECUTED, resolved_days=None)

    retention.run()

    assert left(PendingAction) == {unknown.id}


# Revisions

KEPT = limits.REVISIONS_KEPT


def test_only_the_newest_revisions_of_each_section_and_the_settings_are_kept():
    section = revisions(KEPT + 5)
    settings_row = revisions(KEPT + 2, entity="settings")
    short = revisions(KEPT - 1)

    counts = retention.run()

    assert versions(section) == list(range(6, KEPT + 6))
    assert versions(settings_row) == list(range(3, KEPT + 3))
    assert versions(short) == list(range(1, KEPT))
    assert counts["revisions_deleted"] == 7


def test_exactly_the_kept_number_of_revisions_loses_none():
    section = revisions(KEPT)

    retention.run()

    assert versions(section) == list(range(1, KEPT + 1))


def test_revisions_are_deleted_in_batches_and_never_below_the_newest():
    section = revisions(KEPT + 7)

    counts = retention.run(batch_size=2)

    assert versions(section) == list(range(8, KEPT + 8))
    assert counts["revisions_deleted"] == 7


def test_revisions_with_gaps_keep_the_newest_by_version():
    entity_id = uuid.uuid4()
    for version in range(2, 2 * (KEPT + 3), 2):
        Revision.objects.create(
            entity="section", entity_id=entity_id, version=version, data={}
        )
    newest = sorted(
        Revision.objects.filter(entity_id=entity_id).values_list("version", flat=True)
    )[-KEPT:]

    retention.run()

    assert versions(entity_id) == newest


# Dry run, failure and the audit entry


def everything_due():
    session(revoked_at=SESSION_CUT - DAY)
    action(Status.CANCELLED, resolved_days=VITAL_DAYS + 1)
    return revisions(KEPT + 3)


def test_a_dry_run_counts_and_deletes_nothing():
    section = everything_due()

    counts = retention.run(dry_run=True)

    assert Session.objects.count() == 1
    assert PendingAction.objects.count() == 1
    assert len(versions(section)) == KEPT + 3
    assert (
        counts["sessions_deleted"],
        counts["vital_actions_deleted"],
        counts["revisions_deleted"],
    ) == (1, 1, 3)


def test_a_failed_run_deletes_nothing(monkeypatch):
    section = everything_due()

    def broken(*args, **kwargs):
        raise RuntimeError("audit failed")

    monkeypatch.setattr(audit, "record", broken)

    with pytest.raises(RuntimeError):
        retention.run()

    assert Session.objects.count() == 1
    assert PendingAction.objects.count() == 1
    assert len(versions(section)) == KEPT + 3


def test_the_audit_entry_and_the_command_give_counts_only():
    everything_due()
    out = StringIO()

    call_command("run_retention", stdout=out)

    entry = AuditLog.objects.get(event="retention_run")
    assert entry.detail["sessions_deleted"] == 1
    assert entry.detail["vital_actions_deleted"] == 1
    assert entry.detail["revisions_deleted"] == 3
    assert all(
        isinstance(value, int)
        for key, value in entry.detail.items()
        if key != "dry_run"
    )
    text = out.getvalue()
    assert "1 ended sessions; 1 finished vital actions; 3 old revisions." in text


# Default periods


def test_a_new_settings_row_starts_with_the_default_periods():
    row = content.site_settings()

    assert (row.retention_spam_days, row.retention_message_days) == (
        limits.RETENTION_SPAM_DAYS,
        limits.RETENTION_MESSAGE_DAYS,
    )
    assert retention.periods() == (
        limits.RETENTION_SPAM_DAYS,
        limits.RETENTION_MESSAGE_DAYS,
    )
