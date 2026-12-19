"""Rebuilding the static site on Cloudflare Pages after a change goes live.

The public pages are built from GET /api/v1/site, so a change reaches visitors
only after a new build. settings.SITE_DEPLOYER names a class with deploy(): in
development it only logs; PagesDeployer calls the project's deploy hook.

The hook URL is a credential: anyone holding it can start builds. It is read
from the environment, refused unless it points at Cloudflare's deploy hook
path, and never logged, stored, audited or returned.

At most one call per WINDOW. A change inside the window is kept as pending
and goes out with the next change after it, or with "Deploy now" in the admin.

Builds are also paced across the month (core.build_pacing). They are counted
from the audit log: one "site_deploy_requested" entry with result "ok" for each
call the hook accepted. A call that failed, or was refused because no build is
left, is not counted. When none is left for the day, the change stays saved,
the cache is not purged and the hook is not called; the attempt is audited as
"capped" and a build stays pending until the next change or "Deploy now" after
the allowance returns.
"""

import json
import logging
import math
import re
from collections import namedtuple
from datetime import UTC, datetime, timedelta
from urllib.request import Request

from django.conf import settings
from django.db import transaction
from django.db.models import Count
from django.db.models.functions import ExtractDay
from django.utils import timezone
from django.utils.module_loading import import_string

from core import audit, build_pacing, content, purge
from core.models import AuditLog, SiteSettings
from core.outbound import urlopen

log = logging.getLogger(__name__)

WINDOW = timedelta(seconds=settings.BUILD_MIN_GAP_SECONDS)
CAPPED = "capped"
BUILD_EVENT = "site_deploy_requested"
TIMEOUT = 5
HOOK = re.compile(
    r"https://api\.cloudflare\.com/client/v4/pages/webhooks/deploy_hooks/"
    r"[A-Za-z0-9-]{1,100}"
)


class DeployFailed(Exception):
    pass


class LogDeployer:
    def deploy(self):
        log.info("site deploy skipped: development deployer")


class PagesDeployer:
    def deploy(self):
        url = settings.PAGES_DEPLOY_HOOK_URL
        if not HOOK.fullmatch(url):
            raise DeployFailed("deploy hook is not set or not a Pages hook")
        # The pattern above allows https to api.cloudflare.com only.
        request = Request(url, data=b"", method="POST")  # noqa: S310
        try:
            with urlopen(request, timeout=TIMEOUT) as response:
                body = json.loads(response.read(65_536))
        except (OSError, ValueError) as error:
            # Only the type: an error message could quote the URL.
            raise DeployFailed(type(error).__name__) from None
        if not isinstance(body, dict) or body.get("success") is not True:
            raise DeployFailed("Cloudflare refused the deploy")


def _when(value):
    return value.isoformat() if value else None


def counted_days(now):
    """Builds counted on each UTC day of now's month, by day of the month. One
    query on the audit log, which the app role can read."""
    first = datetime(now.year, now.month, 1, tzinfo=UTC)
    after = datetime(now.year + now.month // 12, now.month % 12 + 1, 1, tzinfo=UTC)
    rows = (
        AuditLog.objects.filter(
            event=BUILD_EVENT,
            detail__result="ok",
            created_at__gte=first,
            created_at__lt=after,
        )
        .annotate(day=ExtractDay("created_at", tzinfo=UTC))
        .order_by()
        .values("day")
        .annotate(builds=Count("id"))
    )
    return {row["day"]: row["builds"] for row in rows}


def room(now):
    now = now.astimezone(UTC)
    return build_pacing.room(
        now,
        counted_days(now),
        settings.BUILD_MONTHLY_CAP,
        settings.BUILD_DAILY_CEILING,
        settings.BUILD_WEEKS_PER_MONTH,
    )


def status(row=None):
    row = row or content.site_settings()
    now = timezone.now()
    left = 0
    if row.deploy_pending and row.deploy_called_at:
        left = (row.deploy_called_at + WINDOW - now).total_seconds()
    builds = room(now)
    return {
        "called_at": _when(row.deploy_called_at),
        "result": row.deploy_result or None,
        "pending": row.deploy_pending,
        "auto_build": row.auto_build,
        # Seconds until "Deploy now" will call the hook; 0 means now.
        "retry_after": max(0, math.ceil(left)),
        "builds_left_today": builds.left_today,
        "builds_left_month": builds.left_month,
    }


def _hold(row, reason):
    """No build is left today: keep the change, call nothing, remember that a
    build is waiting. Not counted."""
    row.deploy_pending = True
    row.deploy_result = CAPPED
    row.save(update_fields=["deploy_pending", "deploy_result"])
    audit.record(BUILD_EVENT, reason=reason, result=CAPPED)


def request(reason):
    """Ask for a rebuild now, or mark one pending. Never raises."""
    row_id = content.site_settings().id
    now = timezone.now()
    with transaction.atomic():
        row = SiteSettings.objects.select_for_update().get(id=row_id)
        if row.deploy_called_at and now - row.deploy_called_at < WINDOW:
            row.deploy_pending = True
            row.save(update_fields=["deploy_pending"])
            audit.record("site_deploy_debounced", reason=reason)
            return status(row)
        if room(now).left_today <= 0:
            _hold(row, reason)
            return status(row)
        row.deploy_called_at = now
        row.deploy_pending = False
        row.save(update_fields=["deploy_called_at", "deploy_pending"])

    detail = {"reason": reason, "result": "ok"}
    try:
        import_string(settings.SITE_DEPLOYER)().deploy()
    except Exception as error:
        log.warning("site deploy failed: %s", type(error).__name__)
        detail.update(result="failed", error=type(error).__name__)
    SiteSettings.objects.filter(id=row_id).update(deploy_result=detail["result"])
    audit.record(BUILD_EVENT, **detail)
    return status(SiteSettings.objects.get(id=row_id))


def set_auto_build(value):
    """Turn automatic builds on or off and audit the change. Turning them on
    does not start a build: a waiting change goes out with the next publish or
    "Build the site now"."""
    with transaction.atomic():
        row = SiteSettings.objects.select_for_update().get(
            id=content.site_settings().id
        )
        old = row.auto_build
        if old != value:
            row.auto_build = value
            row.save(update_fields=["auto_build"])
            audit.record("auto_build_changed", old=old, new=value)
    return status()


def _held_for_owner(reason):
    """Manual mode: the change is live in the API, no build is asked for, and
    one is remembered as waiting. Not counted, and not a cap."""
    with transaction.atomic():
        row = SiteSettings.objects.select_for_update().get(
            id=content.site_settings().id
        )
        row.deploy_pending = True
        row.save(update_fields=["deploy_pending"])
    audit.record("site_deploy_held", reason=reason, mode="manual")


Live = namedtuple("Live", "purged capped")


def go_live(reason):
    """A change is live in the API: clear the edge cache, then rebuild the site.
    With no build left today, neither happens and the build stays pending. With
    automatic builds off, the cache is cleared and the build waits for the owner."""
    if not content.site_settings().auto_build:
        purged = purge.run(reason)
        _held_for_owner(reason)
        return Live(purged=purged, capped=False)
    if room(timezone.now()).left_today <= 0:
        with transaction.atomic():
            row = SiteSettings.objects.select_for_update().get(
                id=content.site_settings().id
            )
            _hold(row, reason)
        return Live(purged=False, capped=True)
    purged = purge.run(reason)
    request(reason)
    return Live(purged=purged, capped=False)


def went_live(reason):
    """True if the purge worked (the build result is shown separately)."""
    return go_live(reason).purged
