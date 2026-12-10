"""Append-only audit log with an HMAC hash chain.

Each entry's hash covers its own fields and the hash of the entry before it, keyed
with AUDIT_CHAIN_KEY. Changing, removing or reordering an entry breaks the chain,
and someone with database access but not the key cannot recompute it.

Limit: removing the newest entries leaves a shorter chain that still verifies.
Catching that needs the latest seq and hash to be kept somewhere else.

The oldest entries may be removed by the table owner (core.privileged_cleanup),
which then appends an "audit_pruned" entry naming the last removed seq and its
hash. The chain then starts from the first remaining entry, but only if such an
entry matches it; a log that simply lost its start does not verify.
"""

import hashlib
import hmac
import json
from dataclasses import dataclass

from django.conf import settings
from django.core.serializers.json import DjangoJSONEncoder
from django.db import DEFAULT_DB_ALIAS, IntegrityError, transaction
from django.utils import timezone

from core.models import AuditLog

GENESIS = "0" * 64
PRUNED = "audit_pruned"

# Security events the owner should look at. The audit page can show only these.
FLAGGED = frozenset(
    {
        "login_failed",
        "bootstrap_failed",
        "recovery_failed",
        "recovery_used",
        "recovery_refused",
        "lockout",
        "elevation_failed",
        "sessions_revoked",
        "access_revoked",
        "passkey_added",
        "passkey_revoked",
        "vital_action_requested",
        "vital_action_executed",
        "vital_action_refused",
    }
)
ATTEMPTS = 5


@dataclass(frozen=True)
class Result:
    ok: bool
    entries: int
    first_bad_seq: int | None = None


def entry_hash(seq, created_at, event, actor, detail, prev_hash):
    message = json.dumps(
        [seq, created_at.isoformat(), event, actor, detail, prev_hash],
        sort_keys=True,
        separators=(",", ":"),
    )
    key = settings.AUDIT_CHAIN_KEY.encode()
    return hmac.new(key, message.encode(), hashlib.sha256).hexdigest()


def record(event, actor="admin", *, using=DEFAULT_DB_ALIAS, **detail):
    """Append one entry and return it. Detail must never hold secrets or IPs.
    using names the database connection, for a job with its own."""
    detail = json.loads(json.dumps(detail, cls=DjangoJSONEncoder))
    for attempt in range(ATTEMPTS):
        try:
            with transaction.atomic(using=using):
                return _append(event, actor, detail, using)
        except IntegrityError:
            # Another writer took this place in the chain. Read the tail again.
            if attempt == ATTEMPTS - 1:
                raise


def _append(event, actor, detail, using=DEFAULT_DB_ALIAS):
    rows = AuditLog.objects.using(using)
    last = rows.order_by("-seq").first()
    seq = last.seq + 1 if last else 1
    prev_hash = last.hash if last else GENESIS
    created_at = timezone.now()
    return rows.create(
        seq=seq,
        created_at=created_at,
        event=event,
        actor=actor,
        detail=detail,
        prev_hash=prev_hash,
        hash=entry_hash(seq, created_at, event, actor, detail, prev_hash),
    )


def _start(rows):
    """The seq and previous hash the chain must start from, or None. A log
    starting at seq 1 starts from GENESIS. One whose oldest entries were
    removed starts from its first entry only if a later "audit_pruned" entry
    names the seq just before it and that entry's prev_hash; the walk then
    checks that entry like any other."""
    first = rows.order_by("seq").values_list("seq", "prev_hash").first()
    if first is None or first[0] == 1:
        return 1, GENESIS
    seq, prev_hash = first
    anchored = (
        rows.filter(
            seq__gt=seq,
            event=PRUNED,
            detail__through_seq=seq - 1,
            detail__anchor_hash=prev_hash,
        )
    ).exists()
    return (seq, prev_hash) if anchored else None


def verify_chain(using=DEFAULT_DB_ALIAS):
    """Walk the whole log and report the first entry that does not fit."""
    rows = AuditLog.objects.using(using)
    start = _start(rows)
    if start is None:
        first = rows.order_by("seq").values_list("seq", flat=True).first()
        return Result(False, 0, first)
    (expected_seq, prev_hash), checked = start, 0
    for entry in rows.order_by("seq").iterator():
        expected = entry_hash(
            entry.seq,
            entry.created_at,
            entry.event,
            entry.actor,
            entry.detail,
            entry.prev_hash,
        )
        if (
            entry.seq != expected_seq
            or entry.prev_hash != prev_hash
            or not hmac.compare_digest(entry.hash, expected)
        ):
            return Result(False, checked, entry.seq)
        expected_seq, prev_hash = entry.seq + 1, entry.hash
        checked += 1
    return Result(True, checked)
