"""Migration 0028 (an index on the audit log for the monthly build count) and
0029 (the retention defaults follow config.limits)."""

import pytest
from django.db import ProgrammingError, connection, transaction
from django.db.utils import InternalError

from config import limits
from core import audit, deploy
from core.models import AuditLog, SiteSettings
from tests.test_contact_migrations import at_latest, migrate  # noqa: F401

pytestmark = pytest.mark.django_db

INDEX = "audit_event_created_idx"


def indexes(table):
    with connection.cursor() as cursor:
        found = connection.introspection.get_constraints(cursor, table)
    return {name: value for name, value in found.items() if value["index"]}


def triggers(table):
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT tgname FROM pg_trigger WHERE tgrelid = %s::regclass "
            "AND NOT tgisinternal",
            [table],
        )
        return {row[0] for row in cursor.fetchall()}


def refused(sql):
    with pytest.raises((InternalError, ProgrammingError)), transaction.atomic():
        with connection.cursor() as cursor:
            cursor.execute(sql)


def test_the_audit_log_has_the_event_and_time_index():
    assert indexes("audit_log")[INDEX]["columns"] == ["event", "created_at"]


def test_the_index_leaves_the_audit_log_append_only():
    audit.record("publish", marker="kept")

    assert triggers("audit_log") == {"audit_log_append_only"}
    refused("UPDATE audit_log SET event = 'changed'")
    refused("DELETE FROM audit_log")
    refused("TRUNCATE audit_log")
    assert AuditLog.objects.get().event == "publish"
    assert audit.verify_chain().ok is True


def test_0028_reverses_and_applies_again_with_the_rows_kept(at_latest):  # noqa: F811
    audit.record(deploy.BUILD_EVENT, reason="test", result="ok")

    migrate([("core", "0027_more_palettes")])
    assert INDEX not in indexes("audit_log")
    assert triggers("audit_log") == {"audit_log_append_only"}

    migrate([("core", "0028_audit_event_created_index")])
    assert INDEX in indexes("audit_log")
    assert AuditLog.objects.filter(event=deploy.BUILD_EVENT).count() == 1


def test_the_build_count_reads_the_same_with_the_index():
    audit.record(deploy.BUILD_EVENT, reason="test", result="ok")
    audit.record(deploy.BUILD_EVENT, reason="test", result="capped")
    audit.record("publish")
    today = deploy.timezone.now()

    assert deploy.counted_days(today) == {today.day: 1}


def test_the_model_defaults_are_the_limits():
    fields = {field.name: field for field in SiteSettings._meta.get_fields()}

    assert fields["retention_spam_days"].default == limits.RETENTION_SPAM_DAYS
    assert fields["retention_message_days"].default == limits.RETENTION_MESSAGE_DAYS
    assert (limits.RETENTION_SPAM_DAYS, limits.RETENTION_MESSAGE_DAYS) == (14, 90)


def test_a_new_settings_row_takes_the_limits():
    SiteSettings.objects.all().delete()

    row = SiteSettings.objects.create()

    assert (row.retention_spam_days, row.retention_message_days) == (
        limits.RETENTION_SPAM_DAYS,
        limits.RETENTION_MESSAGE_DAYS,
    )


def test_0029_keeps_the_periods_a_stored_row_holds(at_latest):  # noqa: F811
    # The model as it was then: later columns do not exist at this point.
    apps = migrate([("core", "0028_audit_event_created_index")])
    before = apps.get_model("core", "SiteSettings")
    before.objects.all().delete()
    before.objects.create(retention_spam_days=30, retention_message_days=365)

    apps = migrate([("core", "0029_retention_defaults")])

    row = apps.get_model("core", "SiteSettings").objects.get()
    assert (row.retention_spam_days, row.retention_message_days) == (30, 365)
