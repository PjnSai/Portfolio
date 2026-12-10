"""The clean-up the app role is not allowed to do (manage.py
run_privileged_cleanup): old daily CV view totals, old alerts and, only when
asked, the oldest audit log entries.

It is meant to run as the table owner (migrator) on its own connection, named
by CLEANUP_DATABASE_URL. It also runs on the app's own connection, where it
does only what that role may do: with db/optional-cleanup-grants.sql applied,
the totals and alerts; without it, nothing. It checks its rights before it
changes anything and reports each rule it skipped, and why.

Orphan files in storage are not handled here: the storage layer cannot list
files yet.
"""

import calendar
from datetime import UTC, date, datetime, timedelta

from django.conf import settings
from django.db import DEFAULT_DB_ALIAS, connections, transaction
from django.db.models import (
    BooleanField,
    CharField,
    F,
    Func,
    IntegerField,
    Max,
    Q,
    Subquery,
    Value,
)
from django.utils import timezone

from config import limits
from core import audit
from core.models import Alert, AuditLog, CvDayCount
from core.retention import _InBatch

ALIAS = "cleanup"
# Not the daily job's key, so the two jobs can run side by side.
# The role that owns the tables (db/roles.sql); the owner check asks for it by name.
# to_regrole gives NULL for a role that does not exist, so a database without it
# simply counts as not the owner, instead of an error.
OWNER_ROLE = "migrator"
LOCK_KEY = 4_820_190_417
BATCH_SIZE = 500
LOCK_TIMEOUT = "5s"

CV_TOTAL_MONTHS = limits.RETENTION_CV_TOTAL_MONTHS
ALERT_SEEN_DAYS = limits.RETENTION_ALERT_SEEN_DAYS
ALERT_UNSEEN_DAYS = limits.RETENTION_ALERT_UNSEEN_DAYS
AUDIT_MONTHS = limits.RETENTION_AUDIT_MONTHS

# Why a rule was skipped: short fixed words, the only text in the audit entry.
NO_RIGHT = "no_right"
NOT_OWNER = "not_owner"
NOT_ASKED = "not_asked"
CHAIN_BROKEN = "chain_broken"

# The only statements written by hand: Django has no way to switch a trigger.
# Only the table owner may run them.
TRIGGER_OFF = "ALTER TABLE audit_log DISABLE TRIGGER audit_log_append_only"
TRIGGER_ON = "ALTER TABLE audit_log ENABLE TRIGGER audit_log_append_only"


class Busy(Exception):
    """Another run holds the lock."""


def alias():
    """The job's own connection when CLEANUP_DATABASE_URL is set, else the
    normal one."""
    return ALIAS if ALIAS in settings.DATABASES else DEFAULT_DB_ALIAS


def _now():
    return timezone.now()


def months_before(day, months):
    """The same day of the month, months earlier; the month's last day when
    that month is shorter."""
    index = day.year * 12 + day.month - 1 - months
    year, month = divmod(index, 12)
    month += 1
    return date(year, month, min(day.day, calendar.monthrange(year, month)[1]))


def month_cutoff(now, months):
    """Midnight UTC at the start of the day months before today (UTC). Rows
    before it are older than the period in whole days."""
    day = months_before(now.astimezone(UTC).date(), months)
    return datetime(day.year, day.month, day.day, tzinfo=UTC)


def cv_total_rules(now):
    return (Q(day__lt=month_cutoff(now, CV_TOTAL_MONTHS).date()),)


def alert_rules(now):
    seen = Q(seen_at__lt=now - timedelta(days=ALERT_SEEN_DAYS))
    unseen = Q(
        seen_at__isnull=True, created_at__lt=now - timedelta(days=ALERT_UNSEEN_DAYS)
    )
    return (seen | unseen,)


class _Once(Func):
    """A function of fixed values, asked beside an aggregate so that the query
    gives exactly one row, and runs it once, however many rows the table has.
    The audit log is used because every role the job runs as may read it."""

    contains_aggregate = True


def _ask(using, **functions):
    answers = AuditLog.objects.using(using).aggregate(_newest=Max("seq"), **functions)
    del answers["_newest"]
    return answers


def _lock(using):
    """Take the job's advisory lock for this transaction, or raise Busy."""
    taken = _ask(
        using,
        taken=_Once(
            Value(LOCK_KEY),
            function="pg_try_advisory_xact_lock",
            output_field=BooleanField(),
        ),
    )["taken"]
    if taken is not True:
        raise Busy


def _may_delete(table):
    return _Once(
        Value(table),
        Value("DELETE"),
        function="has_table_privilege",
        output_field=BooleanField(),
    )


def _rights(using):
    return _ask(
        using,
        cv_totals=_may_delete("cv_day_counts"),
        alerts=_may_delete("alerts"),
        owner=_Once(
            Func(Value(OWNER_ROLE), function="to_regrole", output_field=IntegerField()),
            Value("USAGE"),
            function="pg_has_role",
            output_field=BooleanField(),
        ),
    )


def _set_lock_timeout(using):
    """Wait at most LOCK_TIMEOUT for the audit log, until the transaction
    ends (set_config with is_local true is SET LOCAL)."""
    _ask(
        using,
        timeout=_Once(
            Value("lock_timeout"),
            Value(LOCK_TIMEOUT),
            Value(True),
            function="set_config",
            output_field=CharField(),
        ),
    )


def _switch_trigger(statement, using):
    if statement not in (TRIGGER_OFF, TRIGGER_ON):
        raise ValueError("not a trigger statement")
    with connections[using].cursor() as cursor:
        cursor.execute(statement)


def _in_batches(model, conditions, order, size, using, dry_run):
    """Like the daily job: each DELETE picks a batch, skips rows another
    transaction holds and checks every rule again on the row it deletes."""
    rows = model.objects.using(using)
    if dry_run:
        return rows.filter(*conditions).count()
    deleted = 0
    while True:
        batch = (
            rows.filter(*conditions)
            .order_by(*order)
            .select_for_update(skip_locked=True)
            .values("id")[:size]
        )
        due = rows.filter(*conditions, _InBatch(F("id"), Subquery(batch)))
        removed = due._raw_delete(using)
        deleted += removed
        if removed < size:
            return deleted


def prune_bound(now, using):
    """(through_seq, anchor_hash) of the oldest run of entries older than the
    period, or None. It stops at the first entry that is not old enough and
    never takes the newest entry, so nothing after a kept entry goes."""
    rows = AuditLog.objects.using(using)
    newest = rows.order_by("-seq").values_list("seq", flat=True).first()
    if newest is None:
        return None
    kept = (
        rows.filter(created_at__gte=month_cutoff(now, AUDIT_MONTHS))
        .order_by("seq")
        .values_list("seq", flat=True)
        .first()
    )
    stop = kept or newest
    return rows.filter(seq__lt=stop).order_by("-seq").values_list("seq", "hash").first()


def _prune_audit(now, using, dry_run):
    """Remove the oldest entries past the period and anchor the chain. The
    trigger is switched off only inside this transaction, so it is back on at
    commit, at rollback and if the process dies. The chain is checked first;
    a broken one is left as it is, for the owner to look at."""
    if dry_run:
        bound = prune_bound(now, using)
        if bound is None:
            return 0, None
        through, _ = bound
        return AuditLog.objects.using(using).filter(seq__lte=through).count(), None
    _set_lock_timeout(using)
    _switch_trigger(TRIGGER_OFF, using)
    if not audit.verify_chain(using=using).ok:
        _switch_trigger(TRIGGER_ON, using)
        return 0, CHAIN_BROKEN
    bound = prune_bound(now, using)
    deleted = 0
    if bound is not None:
        through, anchor = bound
        rows = AuditLog.objects.using(using).filter(seq__lte=through)
        deleted = rows._raw_delete(using)
    _switch_trigger(TRIGGER_ON, using)
    if deleted:
        audit.record(
            audit.PRUNED,
            actor="system",
            using=using,
            through_seq=through,
            anchor_hash=anchor,
            deleted=deleted,
        )
    return deleted, None


def run(dry_run=False, batch_size=BATCH_SIZE, prune_audit=False, using=None):
    """Run every rule the connection has the rights for, in one transaction
    under the job's lock. If anything fails, nothing is removed and nothing
    recorded. Returns counts and the reason each skipped rule was skipped."""
    using = using or alias()
    now = _now()
    with transaction.atomic(using=using):
        _lock(using)
        rights = _rights(using)
        skipped = {}
        counts = {"cv_totals_deleted": 0, "alerts_deleted": 0, "audit_deleted": 0}

        if rights["cv_totals"]:
            counts["cv_totals_deleted"] = _in_batches(
                CvDayCount, cv_total_rules(now), ("day",), batch_size, using, dry_run
            )
        else:
            skipped["cv_totals"] = NO_RIGHT

        if rights["alerts"]:
            counts["alerts_deleted"] = _in_batches(
                Alert,
                alert_rules(now),
                ("created_at", "id"),
                batch_size,
                using,
                dry_run,
            )
        else:
            skipped["alerts"] = NO_RIGHT

        if not prune_audit:
            skipped["audit"] = NOT_ASKED
        elif not rights["owner"]:
            skipped["audit"] = NOT_OWNER
        else:
            counts["audit_deleted"], reason = _prune_audit(now, using, dry_run)
            if reason:
                skipped["audit"] = reason

        result = {**counts, "skipped": skipped, "dry_run": dry_run}
        audit.record("privileged_cleanup_run", actor="system", using=using, **result)
    return result
