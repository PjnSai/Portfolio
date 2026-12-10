"""Abuse counters (SPEC 5.13): how many refusals and flags of each kind there
were on each UTC day, so the owner can see abuse and tune the limits.

Counts only. Nothing here takes or keeps an address, an email, a message or a
key of any kind, only the kind and the day.

Counts are kept in memory in each process and written by flush(), so a
refused request costs the database nothing. The guard flushes after a reply
at most once a minute, and the server flushes when a worker stops. Up to a
minute of counts per worker is lost if the server is killed: they are
statistics only. Alert thresholds are counted in Redis (core.alerts) as each
count is made, so they are not delayed.

Counting is best effort. Neither count() nor flush() raises: a flush that
fails is logged, keeps its counts for the next try, and the request carries
on with the answer it would have had anyway.
"""

import atexit
import logging
import threading
import time
from datetime import UTC, timedelta

from django.db import transaction
from django.db.models import F
from django.utils import timezone

from core import alerts
from core.models import AbuseCount

log = logging.getLogger(__name__)

RATE_LIMITED = "rate_limited"
BLOCKED_SENDER = "blocked_sender"
TURNSTILE_FAILED = "turnstile_failed"
REJECTED_FORM = "rejected_form"
SPAM = "spam"
HONEYPOT_OR_TIMING = "honeypot_or_timing"
LOGIN_FAILED = "login_failed"
ELEVATION_FAILED = "elevation_failed"
GUARD_REFUSED = "guard_refused"
NOTICE_FAILED = "notice_failed"
# An email notice skipped because its daily budget was spent.
NOTICE_SKIPPED = "notice_skipped"
# A follow-up from a held sender, answered as if stored and dropped.
HELD_DROPPED = "held_dropped"

KINDS = (
    RATE_LIMITED,
    BLOCKED_SENDER,
    TURNSTILE_FAILED,
    REJECTED_FORM,
    SPAM,
    HONEYPOT_OR_TIMING,
    HELD_DROPPED,
    LOGIN_FAILED,
    ELEVATION_FAILED,
    GUARD_REFUSED,
    NOTICE_FAILED,
    NOTICE_SKIPPED,
)

# The counts are kept as long as a contact message (SPEC 6.2: 12 months), then
# removed by the daily job (core.retention).
KEEP_DAYS = 365
DEFAULT_DAYS = 30
MAX_DAYS = 366
FLUSH_EVERY = 60

_lock = threading.Lock()
# (UTC day, kind) -> counts not yet written.
_pending = {}
_last_flush = time.monotonic()


def today():
    return timezone.now().astimezone(UTC).date()


def _clock():
    return time.monotonic()


def count(kind):
    """Add one to today's count for this kind, in memory. Never raises."""
    if kind not in KINDS:
        log.error("abuse count skipped: unknown kind")
        return
    key = (today(), kind)
    with _lock:
        _pending[key] = _pending.get(key, 0) + 1
    alerts.observe(kind)


def due():
    return bool(_pending) and _clock() - _last_flush >= FLUSH_EVERY


def flush():
    """Write the counts held in this process. Never raises.

    The buffer is swapped out under the lock, so a count made during the
    write goes to the next flush. All or nothing: if a write fails, every
    count taken goes back into the buffer."""
    global _pending, _last_flush
    with _lock:
        taken, _pending = _pending, {}
        _last_flush = _clock()
    if not taken:
        return
    try:
        with transaction.atomic():
            for (day, kind), n in sorted(taken.items()):
                _add(kind, day, n)
    except Exception as error:
        log.warning("abuse flush failed error=%s", type(error).__name__)
        with _lock:
            for key, n in taken.items():
                _pending[key] = _pending.get(key, 0) + n


def flush_if_due():
    if due():
        flush()


atexit.register(flush)


def kind_of_spam(outcome):
    """The kind a contact spam outcome (core.contact.spam_score) counts as."""
    if outcome in ("spam_honeypot", "spam_timing"):
        return HONEYPOT_OR_TIMING
    return SPAM


def refused(kind, response):
    """Count the refusal and hand the response back unchanged."""
    count(kind)
    return response


def _add(kind, day, n):
    # One UPDATE adds n, so two processes can never lose a count. The first
    # write of a day finds no row: the day's rows are made at zero, any
    # already there are left alone, and the same UPDATE runs again.
    rows = AbuseCount.objects.filter(day=day, kind=kind)
    if rows.update(count=F("count") + n):
        return
    AbuseCount.objects.bulk_create(
        [AbuseCount(day=day, kind=name) for name in KINDS], ignore_conflicts=True
    )
    rows.update(count=F("count") + n)


def summary(start, end, kinds=KINDS):
    """Totals for each kind and the count for each day from start to end, both
    included, with zero for a day or kind that had none."""
    found = AbuseCount.objects.filter(
        day__gte=start, day__lte=end, kind__in=kinds
    ).values_list("day", "kind", "count")
    by_day = {}
    for day, kind, n in found:
        by_day.setdefault(day, {})[kind] = n
    days = []
    totals = dict.fromkeys(kinds, 0)
    day = start
    while day <= end:
        counts = {kind: by_day.get(day, {}).get(kind, 0) for kind in kinds}
        for kind, n in counts.items():
            totals[kind] += n
        days.append({"day": day.isoformat(), "counts": counts})
        day += timedelta(days=1)
    return {
        "from": start.isoformat(),
        "to": end.isoformat(),
        "kinds": list(kinds),
        "totals": totals,
        "days": days,
    }


def cutoff(now):
    """Days before this one are removed by the daily job."""
    return now.astimezone(UTC).date() - timedelta(days=KEEP_DAYS)
