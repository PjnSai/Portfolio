"""manage.py run_privileged_cleanup: old daily CV view totals, old alerts and,
when asked, the oldest audit log entries, removed only by a connection that
has the rights."""

import os
import subprocess
import sys
from datetime import UTC, date, datetime, timedelta
from io import StringIO
from pathlib import Path
from types import SimpleNamespace

import psycopg
import pytest
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import OperationalError, ProgrammingError, connection, transaction

from core import audit, privileged_cleanup
from core.models import Alert, AuditLog, CvDayCount

pytestmark = pytest.mark.django_db

API = Path(__file__).resolve().parent.parent
SQL = API / "db"
NOW = datetime(2026, 12, 10, 15, 30, tzinfo=UTC)
# Twelve calendar months before NOW, at midnight UTC.
CUT = datetime(2025, 12, 10, tzinfo=UTC)
DAY = timedelta(days=1)
SECOND = timedelta(seconds=1)


@pytest.fixture(autouse=True)
def fixed_now(monkeypatch):
    monkeypatch.setattr(privileged_cleanup, "_now", lambda: NOW)


@pytest.fixture(autouse=True)
def migrator_role_exists():
    """The owner check asks for the migrator role by name, as it will in
    production, where db/roles.sql has made it. A fresh test database has none."""
    with connection.cursor() as cursor:
        cursor.execute((SQL / "roles.sql").read_text())


def run(*args):
    out = StringIO()
    call_command("run_privileged_cleanup", *args, stdout=out)
    return out.getvalue()


def runs():
    return list(AuditLog.objects.filter(event="privileged_cleanup_run").order_by("seq"))


def entries_at(*times):
    """One audit entry made at each time, through the normal chain code."""
    real = audit.timezone
    made = []
    try:
        for when in times:
            audit.timezone = SimpleNamespace(now=lambda when=when: when)
            made.append(audit.record("login"))
    finally:
        audit.timezone = real
    return made


def seqs():
    return list(AuditLog.objects.order_by("seq").values_list("seq", flat=True))


def trigger_state():
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT tgenabled FROM pg_trigger WHERE tgname = 'audit_log_append_only'"
        )
        return cursor.fetchone()[0]


def unprotect():
    with connection.cursor() as cursor:
        cursor.execute("ALTER TABLE audit_log DISABLE TRIGGER audit_log_append_only")


def total(day, count=1):
    return CvDayCount.objects.create(day=day, count=count)


def alert(created_at, seen_at=None):
    return Alert.objects.create(
        kind="sign_in_failures",
        summary="Failed sign-ins.",
        created_at=created_at,
        seen_at=seen_at,
    )


# Month arithmetic


@pytest.mark.parametrize(
    ("day", "months", "expected"),
    [
        (date(2026, 12, 10), 12, date(2025, 12, 10)),
        (date(2026, 3, 31), 1, date(2026, 2, 28)),
        (date(2024, 3, 31), 1, date(2024, 2, 29)),
        (date(2024, 2, 29), 12, date(2023, 2, 28)),
        (date(2026, 1, 31), 13, date(2024, 12, 31)),
        (date(2026, 1, 15), 1, date(2025, 12, 15)),
    ],
)
def test_months_are_calendar_months(day, months, expected):
    assert privileged_cleanup.months_before(day, months) == expected


def test_the_cut_off_is_midnight_utc_twelve_months_back():
    assert privileged_cleanup.month_cutoff(NOW, 12) == CUT


# R4: daily CV view totals


def test_a_total_older_than_twelve_months_is_deleted():
    old = total(CUT.date() - DAY)

    run()

    assert not CvDayCount.objects.filter(id=old.id).exists()


def test_a_total_one_day_inside_the_period_is_kept():
    inside = total(CUT.date() + DAY)

    run()

    assert CvDayCount.objects.filter(id=inside.id).exists()


def test_the_total_exactly_twelve_months_old_is_kept_and_the_day_before_goes():
    edge = total(CUT.date())
    before = total(CUT.date() - DAY)

    run()

    assert list(CvDayCount.objects.values_list("id", flat=True)) == [edge.id]
    assert before.id not in set(CvDayCount.objects.values_list("id", flat=True))


def test_the_cut_off_moves_with_the_time(monkeypatch):
    edge = total(CUT.date())
    monkeypatch.setattr(privileged_cleanup, "_now", lambda: NOW + DAY)

    run()

    assert not CvDayCount.objects.filter(id=edge.id).exists()


# R6: alerts


def test_an_alert_seen_more_than_30_days_ago_is_deleted():
    gone = alert(NOW - 40 * DAY, seen_at=NOW - 31 * DAY)

    run()

    assert not Alert.objects.filter(id=gone.id).exists()


def test_an_alert_seen_29_days_ago_is_kept_however_old_it_is():
    kept = alert(NOW - 400 * DAY, seen_at=NOW - 29 * DAY)

    run()

    assert Alert.objects.filter(id=kept.id).exists()


def test_the_seen_boundary():
    edge = alert(NOW - 40 * DAY, seen_at=NOW - 30 * DAY)
    past = alert(NOW - 40 * DAY, seen_at=NOW - 30 * DAY - SECOND)

    run()

    assert list(Alert.objects.values_list("id", flat=True)) == [edge.id]
    assert not Alert.objects.filter(id=past.id).exists()


def test_an_unseen_alert_older_than_90_days_is_deleted():
    gone = alert(NOW - 91 * DAY)

    run()

    assert not Alert.objects.filter(id=gone.id).exists()


def test_an_unseen_alert_89_days_old_is_kept():
    kept = alert(NOW - 89 * DAY)

    run()

    assert Alert.objects.filter(id=kept.id).exists()


def test_the_unseen_boundary():
    edge = alert(NOW - 90 * DAY)
    past = alert(NOW - 90 * DAY - SECOND)

    run()

    assert list(Alert.objects.values_list("id", flat=True)) == [edge.id]
    assert not Alert.objects.filter(id=past.id).exists()


def test_alerts_and_totals_go_in_batches():
    for n in range(5):
        alert(NOW - (100 + n) * DAY)
        total(CUT.date() - (n + 1) * DAY)
    fresh = alert(NOW - DAY)

    run("--batch-size", "2")

    assert list(Alert.objects.values_list("id", flat=True)) == [fresh.id]
    assert CvDayCount.objects.count() == 0
    (entry,) = runs()
    assert entry.detail["alerts_deleted"] == 5
    assert entry.detail["cv_totals_deleted"] == 5


# The run itself


def test_a_dry_run_counts_and_deletes_nothing():
    old_total = total(CUT.date() - DAY)
    old_alert = alert(NOW - 91 * DAY)
    entries_at(CUT - 3 * DAY, CUT - 2 * DAY, NOW - DAY)
    before = list(AuditLog.objects.order_by("seq").values_list("seq", "hash"))

    output = run("--dry-run", "--prune-audit")

    assert CvDayCount.objects.filter(id=old_total.id).exists()
    assert Alert.objects.filter(id=old_alert.id).exists()
    after = list(AuditLog.objects.order_by("seq").values_list("seq", "hash"))
    assert after[: len(before)] == before
    assert [entry.event for entry in AuditLog.objects.all()[len(before) :]] == [
        "privileged_cleanup_run"
    ]
    (entry,) = runs()
    assert entry.detail == {
        "cv_totals_deleted": 1,
        "alerts_deleted": 1,
        "audit_deleted": 2,
        "skipped": {},
        "dry_run": True,
    }
    assert "Would delete 1 daily CV view totals" in output
    assert "Would delete 2 audit log entries" in output
    assert trigger_state() == "O"


def test_one_audit_entry_per_run_with_counts_and_fixed_words_only():
    total(CUT.date() - DAY)
    alert(NOW - 91 * DAY)

    run()

    (entry,) = runs()
    assert entry.actor == "system"
    assert entry.detail == {
        "cv_totals_deleted": 1,
        "alerts_deleted": 1,
        "audit_deleted": 0,
        "skipped": {"audit": "not_asked"},
        "dry_run": False,
    }
    assert audit.verify_chain().ok


def test_the_output_says_what_ran_and_what_was_skipped():
    output = run()

    assert "Deleted 0 daily CV view totals older than 12 months." in output
    assert "Deleted 0 old alerts." in output
    assert (
        "Skipped audit log entries older than 12 months: not asked for "
        "(--prune-audit)." in output
    )
    assert "Skipped orphan files: deferred until storage can list files." in output


def test_a_database_without_the_owner_role_counts_as_not_the_owner(monkeypatch):
    # A fresh database has no migrator role; the check must not fail on that.
    monkeypatch.setattr(privileged_cleanup, "OWNER_ROLE", "no_such_role_for_this_test")
    entries_at(*old(3), NOW - DAY)
    before = seqs()

    output = run("--prune-audit")

    assert "this connection does not own the audit log" in output
    assert seqs() == before + [max(before) + 1]


def test_a_failure_part_way_deletes_nothing(monkeypatch):
    old_total = total(CUT.date() - DAY)
    old_alert = alert(NOW - 91 * DAY)

    def broken(*args, **kwargs):
        raise OperationalError("audit write failed")

    monkeypatch.setattr(audit, "record", broken)

    with pytest.raises(CommandError, match="Nothing was deleted"):
        run()

    assert CvDayCount.objects.filter(id=old_total.id).exists()
    assert Alert.objects.filter(id=old_alert.id).exists()


def test_the_database_being_down_fails_and_deletes_nothing(monkeypatch):
    old_alert = alert(NOW - 91 * DAY)

    def down(cursor):
        raise OperationalError("database down")

    monkeypatch.setattr(privileged_cleanup, "_lock", down)

    with pytest.raises(CommandError, match="Database error. Nothing was deleted."):
        run()

    monkeypatch.undo()
    assert Alert.objects.filter(id=old_alert.id).exists()
    assert runs() == []


@pytest.fixture
def other_session():
    """A second database connection, as a second run would have."""
    db = connection.settings_dict
    other = psycopg.connect(
        dbname=db["NAME"],
        user=db["USER"],
        password=db["PASSWORD"],
        host=db["HOST"],
        port=db["PORT"],
        autocommit=True,
    )
    yield other
    other.close()


def test_a_second_run_while_one_holds_the_lock_does_nothing(other_session):
    old_alert = alert(NOW - 91 * DAY)
    other_session.execute("SELECT pg_advisory_lock(%s)", [privileged_cleanup.LOCK_KEY])

    with pytest.raises(CommandError, match="in progress"):
        run()

    assert Alert.objects.filter(id=old_alert.id).exists()
    assert runs() == []

    other_session.execute(
        "SELECT pg_advisory_unlock(%s)", [privileged_cleanup.LOCK_KEY]
    )
    run()
    assert not Alert.objects.filter(id=old_alert.id).exists()


def test_the_daily_job_holds_a_different_lock(other_session):
    from core import retention

    assert retention.LOCK_KEY != privileged_cleanup.LOCK_KEY
    other_session.execute("SELECT pg_advisory_lock(%s)", [retention.LOCK_KEY])
    try:
        run()
    finally:
        other_session.execute("SELECT pg_advisory_unlock(%s)", [retention.LOCK_KEY])

    assert len(runs()) == 1


def test_the_job_uses_its_own_connection_only_when_one_is_set(monkeypatch):
    monkeypatch.setattr(
        privileged_cleanup, "settings", SimpleNamespace(DATABASES={"default": {}})
    )
    assert privileged_cleanup.alias() == "default"

    monkeypatch.setattr(
        privileged_cleanup,
        "settings",
        SimpleNamespace(DATABASES={"default": {}, "cleanup": {}}),
    )
    assert privileged_cleanup.alias() == "cleanup"


def load_databases(**env):
    clean = {
        key: value
        for key, value in os.environ.items()
        if not key.startswith(("K_", "CLEANUP_", "DJANGO_SETTINGS"))
    }
    clean.update({"DJANGO_SECRET_KEY": "x" * 50, "AUDIT_CHAIN_KEY": "y" * 32, **env})
    script = (
        "import config.settings as s; "
        "print(sorted(s.DATABASES), s.DATABASES.get('cleanup', {}).get('USER'))"
    )
    return subprocess.run(  # noqa: S603 - fixed interpreter and arguments.
        [sys.executable, "-c", script],
        cwd=API,
        env=clean,
        capture_output=True,
        text=True,
        timeout=60,
        check=True,
    ).stdout.strip()


def test_settings_add_the_cleanup_connection_only_when_its_url_is_set():
    assert load_databases() == "['default'] None"
    url = "postgres://cleaner:not-a-secret@db.example:5432/portfolio"
    assert load_databases(CLEANUP_DATABASE_URL=url) == "['cleanup', 'default'] cleaner"


# R7: the audit log


def old(n):
    return [CUT - (10 - i) * DAY for i in range(n)]


def test_without_the_flag_nothing_in_the_audit_log_changes():
    made = entries_at(*old(3), NOW - DAY)
    before = seqs()

    output = run()

    assert seqs()[: len(before)] == before
    assert [entry.hash for entry in AuditLog.objects.filter(seq__lte=4)] == [
        entry.hash for entry in made
    ]
    assert "not asked for" in output


def test_pruning_removes_exactly_the_old_prefix():
    made = entries_at(*old(3), CUT + DAY, CUT - DAY, NOW - DAY)

    output = run("--prune-audit")

    # The fifth entry is old too but comes after a kept one, so it stays.
    assert seqs()[:3] == [4, 5, 6]
    (pruned,) = AuditLog.objects.filter(event=audit.PRUNED)
    assert pruned.detail == {
        "through_seq": 3,
        "anchor_hash": made[2].hash,
        "deleted": 3,
    }
    assert pruned.actor == "system"
    (entry,) = runs()
    assert entry.detail["audit_deleted"] == 3
    assert entry.seq > pruned.seq
    assert "Deleted 3 audit log entries older than 12 months." in output
    assert audit.verify_chain().ok
    assert trigger_state() == "O"


def test_the_newest_entry_is_never_pruned():
    made = entries_at(*old(3))

    run("--prune-audit")

    assert seqs()[0] == 3
    assert AuditLog.objects.get(seq=3).hash == made[2].hash
    assert audit.verify_chain().ok


def test_nothing_old_means_nothing_pruned_and_no_prune_entry():
    entries_at(CUT + DAY, NOW - DAY)

    run("--prune-audit")

    assert seqs()[:2] == [1, 2]
    assert not AuditLog.objects.filter(event=audit.PRUNED).exists()
    assert audit.verify_chain().ok


def test_a_second_prune_a_year_later_still_verifies(monkeypatch):
    entries_at(*old(3), CUT + DAY)
    run("--prune-audit")
    later = NOW + 400 * DAY
    monkeypatch.setattr(privileged_cleanup, "_now", lambda: later)
    entries_at(later - DAY)

    run("--prune-audit")

    assert AuditLog.objects.filter(event=audit.PRUNED).count() >= 1
    result = audit.verify_chain()
    assert result.ok
    assert result.entries == AuditLog.objects.count()


def test_the_trigger_is_back_on_and_refuses_the_owner_again():
    entries_at(*old(3), NOW - DAY)

    run("--prune-audit")

    assert trigger_state() == "O"
    with pytest.raises(ProgrammingError), transaction.atomic():
        with connection.cursor() as cursor:
            cursor.execute("DELETE FROM audit_log")
    with pytest.raises(ProgrammingError), transaction.atomic():
        with connection.cursor() as cursor:
            cursor.execute("UPDATE audit_log SET event = 'changed'")


def test_a_failure_after_the_delete_puts_everything_back(monkeypatch):
    made = entries_at(*old(3), NOW - DAY)
    record = audit.record

    def fail_on_prune(event, *args, **kwargs):
        if event == audit.PRUNED:
            raise OperationalError("prune entry failed")
        return record(event, *args, **kwargs)

    monkeypatch.setattr(audit, "record", fail_on_prune)

    with pytest.raises(CommandError, match="Nothing was deleted"):
        run("--prune-audit")

    assert seqs() == [1, 2, 3, 4]
    assert [entry.hash for entry in AuditLog.objects.all()] == [
        entry.hash for entry in made
    ]
    assert trigger_state() == "O"
    assert audit.verify_chain().ok


def test_a_broken_chain_is_not_pruned():
    entries_at(*old(3), NOW - DAY)
    unprotect()
    AuditLog.objects.filter(seq=2).update(event="changed")
    with connection.cursor() as cursor:
        cursor.execute("ALTER TABLE audit_log ENABLE TRIGGER audit_log_append_only")

    output = run("--prune-audit")

    assert seqs()[:4] == [1, 2, 3, 4]
    (entry,) = runs()
    assert entry.detail["skipped"] == {"audit": "chain_broken"}
    assert entry.detail["audit_deleted"] == 0
    assert "the audit chain does not verify" in output
    assert trigger_state() == "O"


# The chain check after pruning


def test_a_chain_that_lost_its_start_does_not_verify():
    entries_at(*old(4))
    unprotect()
    AuditLog.objects.filter(seq__lte=2).delete()

    result = audit.verify_chain()

    assert result.ok is False
    assert result.first_bad_seq == 3
    assert result.entries == 0


def by_hand(through, anchor_hash):
    """Remove the first entries by hand, then append a prune entry with the
    given details through the normal chain code."""
    unprotect()
    AuditLog.objects.filter(seq__lte=2).delete()
    audit.record(audit.PRUNED, through_seq=through, anchor_hash=anchor_hash, deleted=2)


def test_a_prune_entry_with_the_right_anchor_verifies():
    made = entries_at(*old(4))

    by_hand(2, made[1].hash)

    assert audit.verify_chain().ok


def test_a_prune_entry_with_the_wrong_anchor_hash_does_not_verify():
    made = entries_at(*old(4))

    by_hand(2, made[0].hash)

    result = audit.verify_chain()
    assert result.ok is False
    assert result.first_bad_seq == 3


def test_a_prune_entry_with_the_wrong_seq_does_not_verify():
    made = entries_at(*old(4))

    by_hand(1, made[1].hash)

    assert audit.verify_chain().ok is False


def test_the_first_kept_entry_with_a_changed_prev_hash_does_not_verify():
    entries_at(*old(3), NOW - DAY)
    run("--prune-audit")
    unprotect()
    assert AuditLog.objects.order_by("seq").first().seq == 4
    AuditLog.objects.filter(seq=4).update(prev_hash="e" * 64)

    result = audit.verify_chain()

    assert result.ok is False
    assert result.first_bad_seq == 4


def test_a_prune_entry_that_was_changed_does_not_verify():
    entries_at(*old(3), NOW - DAY)
    run("--prune-audit")
    unprotect()
    pruned = AuditLog.objects.get(event=audit.PRUNED)
    AuditLog.objects.filter(id=pruned.id).update(detail={**pruned.detail, "deleted": 1})

    result = audit.verify_chain()

    assert result.ok is False
    assert result.first_bad_seq == pruned.seq


def test_a_chain_from_seq_one_is_checked_as_before():
    entries_at(*old(3))

    result = audit.verify_chain()

    assert (result.ok, result.entries, result.first_bad_seq) == (True, 3, None)


# Run as the real roles


def set_up_roles():
    with connection.cursor() as cursor:
        for name in ("roles.sql", "grants-schema.sql", "grants.sql"):
            cursor.execute((SQL / name).read_text())


@pytest.fixture
def roles():
    set_up_roles()


@pytest.fixture
def optional_grants(roles):
    with connection.cursor() as cursor:
        cursor.execute((SQL / "optional-cleanup-grants.sql").read_text())


@pytest.fixture
def migrator_owns():
    """In production migrator runs the migrations, so it owns the tables; in
    the tests the superuser made them.

    The tables are locked before grants.sql runs. Its grants change each
    table's pg_class row, and a vacuum of the table (autovacuum, after the
    rows earlier tests rolled back) waits for this transaction before it
    writes that row, while holding a lock the ALTER below waits for: a
    deadlock. Locked first, the vacuum waits or is cancelled instead."""
    with connection.cursor() as cursor:
        cursor.execute(
            "LOCK TABLE alerts, cv_day_counts, audit_log IN ACCESS EXCLUSIVE MODE"
        )
    set_up_roles()
    with connection.cursor() as cursor:
        for table in ("alerts", "cv_day_counts", "audit_log"):
            cursor.execute(f"ALTER TABLE {table} OWNER TO migrator")


def as_role(name):
    class Role:
        def __enter__(self):
            with connection.cursor() as cursor:
                cursor.execute(f"SET ROLE {name}")
            return self

        def __exit__(self, *exc):
            with connection.cursor() as cursor:
                cursor.execute("RESET ROLE")

    return Role()


def denied(sql):
    with pytest.raises(ProgrammingError), transaction.atomic():
        with connection.cursor() as cursor:
            cursor.execute(sql)


def old_rows():
    total(CUT.date() - DAY)
    alert(NOW - 91 * DAY)
    entries_at(*old(3), NOW - DAY)


def test_the_app_role_alone_cannot_delete_alerts_or_totals(roles):
    with as_role("app_rw"):
        denied("DELETE FROM alerts")
        denied("DELETE FROM cv_day_counts")


def test_as_the_app_role_every_rule_is_skipped_and_reported(roles):
    old_rows()
    before = seqs()

    with as_role("app_rw"):
        output = run("--prune-audit")

    assert CvDayCount.objects.count() == 1
    assert Alert.objects.count() == 1
    assert seqs()[: len(before)] == before
    (entry,) = runs()
    assert entry.detail["skipped"] == {
        "cv_totals": "no_right",
        "alerts": "no_right",
        "audit": "not_owner",
    }
    assert "Skipped old alerts: this connection may not delete" in output
    assert "Skipped audit log entries older than 12 months: this connection" in output
    assert trigger_state() == "O"


def test_with_the_optional_grants_the_app_role_does_r4_and_r6_only(optional_grants):
    old_rows()
    before = seqs()

    with as_role("app_rw"):
        run("--prune-audit")
        denied("DELETE FROM audit_log")

    assert CvDayCount.objects.count() == 0
    assert Alert.objects.count() == 0
    assert seqs()[: len(before)] == before
    (entry,) = runs()
    assert entry.detail["skipped"] == {"audit": "not_owner"}
    assert (entry.detail["cv_totals_deleted"], entry.detail["alerts_deleted"]) == (
        1,
        1,
    )


def test_the_optional_grants_are_not_in_grants_sql():
    code = "\n".join(
        line
        for name in ("grants-schema.sql", "grants.sql")
        for line in (SQL / name).read_text().splitlines()
        if not line.lstrip().startswith("--")
    )
    deletes = [statement for statement in code.split(";") if "DELETE" in statement]
    assert deletes
    assert not any(
        "alerts" in statement or "cv_day_counts" in statement for statement in deletes
    )


def test_as_the_table_owner_every_rule_runs(migrator_owns):
    old_rows()

    with as_role("migrator"):
        output = run("--prune-audit")
        assert audit.verify_chain().ok
        denied("DELETE FROM audit_log")

    assert CvDayCount.objects.count() == 0
    assert Alert.objects.count() == 0
    assert seqs()[0] == 4
    (entry,) = runs()
    assert entry.detail["skipped"] == {}
    assert entry.detail["audit_deleted"] == 3
    assert "Deleted 3 audit log entries" in output
    assert trigger_state() == "O"


def test_as_the_table_owner_a_failure_leaves_the_trigger_on(migrator_owns, monkeypatch):
    old_rows()
    record = audit.record

    def fail_on_prune(event, *args, **kwargs):
        if event == audit.PRUNED:
            raise OperationalError("prune entry failed")
        return record(event, *args, **kwargs)

    monkeypatch.setattr(audit, "record", fail_on_prune)

    with as_role("migrator"), pytest.raises(CommandError):
        run("--prune-audit")

    assert seqs() == [1, 2, 3, 4]
    assert trigger_state() == "O"
