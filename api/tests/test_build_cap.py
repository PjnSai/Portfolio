"""Site builds are paced over the month (core.build_pacing) and counted from
the audit log. At the cap a change is kept, and neither the cache purge nor the
deploy hook is called."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest

from core import audit, cv, deploy
from core.models import AuditLog, PendingAction, SiteSettings
from tests.conftest import age_sessions, mature

pytestmark = pytest.mark.django_db

HOOK = (
    "https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/"
    "0b7c7a5e-hook-secret-part"
)


class Calls:
    hook = 0
    purge = 0


class Hook:
    def deploy(self):
        Calls.hook += 1


class Broken:
    def deploy(self):
        raise deploy.DeployFailed("cloudflare said no")


class Purger:
    def purge(self):
        Calls.purge += 1


class Clock:
    def __init__(self, at):
        self.at = at

    def now(self):
        return self.at

    def move(self, **delta):
        self.at += timedelta(**delta)


@pytest.fixture(autouse=True)
def stubs(settings):
    Calls.hook = Calls.purge = 0
    settings.SITE_DEPLOYER = "tests.test_build_cap.Hook"
    settings.CACHE_PURGER = "tests.test_build_cap.Purger"
    settings.PAGES_DEPLOY_HOOK_URL = HOOK


@pytest.fixture
def clock(monkeypatch):
    """The build code and the audit log read this clock; sessions keep the
    real one."""
    fake = Clock(datetime(2026, 4, 1, 9, 0, tzinfo=UTC))
    patched = SimpleNamespace(now=fake.now)
    monkeypatch.setattr("core.deploy.timezone", patched)
    monkeypatch.setattr("core.audit.timezone", patched)
    return fake


def publish(api):
    section = api.post("/sections", {"type": "text", "title": "Hello"}).json()["id"]
    return api.post(f"/sections/{section}/publish", {})


def count_builds(n, reason="earlier"):
    for _ in range(n):
        audit.record(deploy.BUILD_EVENT, reason=reason, result="ok")


def audit_results():
    return [
        entry.detail["result"]
        for entry in AuditLog.objects.filter(event=deploy.BUILD_EVENT)
    ]


def test_the_status_says_how_many_builds_are_left(signed_in, clock):
    first = signed_in.get("/deploy").json()
    assert first["builds_left_today"] == 15
    assert first["builds_left_month"] == 400

    count_builds(4)
    later = signed_in.get("/deploy").json()
    assert later["builds_left_today"] == 11
    assert later["builds_left_month"] == 396


def test_a_build_is_counted_when_the_hook_accepts_it(signed_in, clock):
    assert publish(signed_in).status_code == 200

    assert Calls.hook == 1
    assert audit_results() == ["ok"]
    assert signed_in.get("/deploy").json()["builds_left_month"] == 399


def test_at_the_daily_cap_nothing_is_purged_or_built(signed_in, clock):
    count_builds(15)

    response = publish(signed_in)

    assert response.status_code == 200
    assert response.json() == {
        "version": 1,
        "cache_purged": False,
        "build_capped": True,
    }
    assert Calls.hook == 0
    assert Calls.purge == 0


def test_a_capped_attempt_is_audited_and_not_counted(signed_in, clock):
    count_builds(15)

    publish(signed_in)

    capped = AuditLog.objects.filter(event=deploy.BUILD_EVENT).order_by("-seq").first()
    assert capped.detail == {"reason": "section_published", "result": "capped"}
    status = signed_in.get("/deploy").json()
    assert status["builds_left_month"] == 385
    assert status["builds_left_today"] == 0
    assert deploy.counted_days(clock.at) == {1: 15}


def test_a_capped_change_stays_saved_and_a_build_is_waiting(signed_in, clock):
    count_builds(15)

    response = publish(signed_in)

    assert response.json()["version"] == 1
    status = signed_in.get("/deploy").json()
    assert status["pending"] is True
    assert status["result"] == "capped"
    assert status["called_at"] is None
    assert SiteSettings.objects.get().deploy_called_at is None


def test_build_now_at_the_cap_calls_nothing(signed_in, clock):
    count_builds(15)

    response = signed_in.post("/deploy")

    assert response.status_code == 200
    assert response.json()["builds_left_today"] == 0
    assert response.json()["pending"] is True
    assert Calls.hook == 0
    assert audit_results()[-1] == "capped"


def test_the_next_day_builds_again_and_clears_the_waiting_build(signed_in, clock):
    count_builds(15)
    publish(signed_in)
    assert signed_in.get("/deploy").json()["pending"] is True

    clock.move(days=1)
    response = signed_in.post("/deploy")

    assert response.json()["pending"] is False
    assert response.json()["result"] == "ok"
    assert Calls.hook == 1
    assert Calls.purge == 0
    publish(signed_in)
    assert Calls.purge == 1


def test_a_day_not_used_leaves_more_for_the_next(signed_in, clock):
    clock.move(days=1)
    assert signed_in.get("/deploy").json()["builds_left_today"] == 17
    clock.move(days=1)
    assert signed_in.get("/deploy").json()["builds_left_today"] == 20


def test_failed_calls_are_not_counted(signed_in, clock, settings):
    settings.SITE_DEPLOYER = "tests.test_build_cap.Broken"
    for _ in range(3):
        publish(signed_in)
        clock.move(minutes=3)

    assert audit_results() == ["failed"] * 3
    status = signed_in.get("/deploy").json()
    assert status["builds_left_month"] == 400
    assert status["builds_left_today"] == 15


def test_the_two_minute_gap_still_holds(signed_in, clock):
    publish(signed_in)
    publish(signed_in)

    assert Calls.hook == 1
    assert signed_in.get("/deploy").json()["pending"] is True

    clock.move(minutes=2)
    publish(signed_in)

    assert Calls.hook == 2
    assert audit_results() == ["ok", "ok"]


def test_the_gap_is_one_setting(settings):
    assert deploy.WINDOW == timedelta(seconds=settings.BUILD_MIN_GAP_SECONDS)
    assert deploy.WINDOW == timedelta(minutes=2)


def test_the_month_resets_at_midnight_utc_on_the_first(signed_in, clock, settings):
    settings.BUILD_MONTHLY_CAP = 3
    clock.at = datetime(2026, 1, 31, 23, 59, 58, tzinfo=UTC)
    count_builds(3)

    clock.at = datetime(2026, 1, 31, 23, 59, 59, tzinfo=UTC)
    assert signed_in.get("/deploy").json()["builds_left_month"] == 0
    assert publish(signed_in).json()["build_capped"] is True
    assert Calls.hook == 0

    clock.at = datetime(2026, 2, 1, 0, 0, 0, tzinfo=UTC)
    status = signed_in.get("/deploy").json()
    assert status["builds_left_month"] == 3
    assert status["builds_left_today"] == 1
    assert publish(signed_in).json()["cache_purged"] is True
    assert Calls.hook == 1


def test_a_month_that_is_used_up_blocks_every_day_of_it(signed_in, clock, settings):
    settings.BUILD_MONTHLY_CAP = 3
    count_builds(3)
    clock.move(days=10)

    status = signed_in.get("/deploy").json()

    assert status["builds_left_month"] == 0
    assert status["builds_left_today"] == 0
    assert publish(signed_in).json()["build_capped"] is True


def test_each_day_is_counted_by_its_utc_date(clock):
    clock.at = datetime(2026, 4, 1, 23, 59, 59, tzinfo=UTC)
    count_builds(2)
    clock.at = datetime(2026, 4, 2, 0, 0, 0, tzinfo=UTC)
    count_builds(1)
    clock.at = datetime(2026, 5, 1, 0, 0, 0, tzinfo=UTC)
    count_builds(1)

    assert deploy.counted_days(datetime(2026, 4, 15, tzinfo=UTC)) == {1: 2, 2: 1}
    assert deploy.counted_days(datetime(2026, 12, 15, tzinfo=UTC)) == {}


def test_other_audit_entries_and_other_results_are_not_builds(clock):
    audit.record("site_deploy_debounced", reason="x")
    audit.record(deploy.BUILD_EVENT, reason="x", result="failed")
    audit.record(deploy.BUILD_EVENT, reason="x", result="capped")
    audit.record("login")
    count_builds(1)

    assert deploy.counted_days(clock.at) == {1: 1}


def test_a_cv_switch_change_at_the_cap_is_saved_but_not_built(
    elevated, passkey, clock, django_capture_on_commit_callbacks
):
    count_builds(15)
    off = {"view": False, "request": True, "instant_download": True}
    elevated.post("/vital-actions/request", {"kind": "cv_switches", "payload": off})
    action = PendingAction.objects.get()
    mature(action, hours=24, seconds=1)
    age_sessions(minutes=6)
    assert elevated.elevate(passkey).status_code == 200

    with django_capture_on_commit_callbacks(execute=True):
        response = elevated.post(f"/vital-actions/{action.id}/execute")

    assert response.status_code == 200
    assert cv.switches() == off
    assert Calls.hook == 0
    assert Calls.purge == 0
    assert audit_results()[-1] == "capped"
    assert elevated.get("/deploy").json()["pending"] is True
