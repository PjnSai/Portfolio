"""Build the site by hand: with automatic builds off, a change that goes live
clears the cache and waits; only "Build the site now" calls the deploy hook."""

from datetime import timedelta

import pytest
from django.test import Client

from core import admin_urls, audit, deploy
from core.authz import Level
from core.models import AuditLog, SiteSettings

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


class Purger:
    def purge(self):
        Calls.purge += 1


@pytest.fixture(autouse=True)
def stubs(settings):
    Calls.hook = Calls.purge = 0
    settings.SITE_DEPLOYER = "tests.test_manual_build.Hook"
    settings.CACHE_PURGER = "tests.test_manual_build.Purger"
    settings.PAGES_DEPLOY_HOOK_URL = HOOK


@pytest.fixture
def manual(signed_in):
    assert signed_in.patch("/deploy/auto", {"auto_build": False}).status_code == 200
    return signed_in


def publish(api):
    section = api.post("/sections", {"type": "text", "title": "Hello"}).json()["id"]
    return api.post(f"/sections/{section}/publish", {})


def builds():
    return AuditLog.objects.filter(event=deploy.BUILD_EVENT).count()


def test_automatic_building_is_the_default(signed_in):
    assert signed_in.get("/deploy").json()["auto_build"] is True
    assert SiteSettings.objects.get().auto_build is True


def test_publishing_with_builds_off_purges_and_waits(manual):
    response = publish(manual)

    assert response.status_code == 200
    assert response.json() == {
        "version": 1,
        "cache_purged": True,
    }
    assert Calls.hook == 0
    assert Calls.purge == 1
    assert builds() == 0
    status = manual.get("/deploy").json()
    assert status["pending"] is True
    assert status["result"] is None
    assert status["called_at"] is None
    assert status["auto_build"] is False
    assert status["builds_left_today"] > 0


def test_a_held_change_is_audited_with_its_reason(manual):
    publish(manual)

    held = AuditLog.objects.get(event="site_deploy_held")
    assert held.detail == {"reason": "section_published", "mode": "manual"}


def test_other_changes_that_go_live_wait_too(manual):
    section = manual.post("/sections", {"type": "text", "title": "Hi"}).json()["id"]

    assert manual.post("/sections/reorder", {"ids": [section]}).status_code == 200
    assert manual.post("/settings/publish", {}).status_code == 200

    assert Calls.hook == 0
    assert Calls.purge == 2
    assert builds() == 0
    assert manual.get("/deploy").json()["pending"] is True


def test_build_now_calls_the_hook_once_and_clears_the_wait(manual):
    publish(manual)
    before = manual.get("/deploy").json()["builds_left_month"]

    status = manual.post("/deploy").json()

    assert Calls.hook == 1
    assert status["pending"] is False
    assert status["result"] == "ok"
    assert builds() == 1
    assert status["builds_left_month"] == before - 1


def test_build_now_still_keeps_the_two_minute_gap(manual):
    manual.post("/deploy")
    publish(manual)

    early = manual.post("/deploy").json()

    assert Calls.hook == 1
    assert early["pending"] is True
    row = SiteSettings.objects.get()
    row.deploy_called_at -= timedelta(minutes=2)
    row.save(update_fields=["deploy_called_at"])
    assert manual.post("/deploy").json()["pending"] is False
    assert Calls.hook == 2


def test_build_now_still_keeps_the_monthly_cap(manual, settings):
    settings.BUILD_MONTHLY_CAP = 3
    for _ in range(3):
        audit.record(deploy.BUILD_EVENT, reason="earlier", result="ok")
    publish(manual)

    status = manual.post("/deploy").json()

    assert Calls.hook == 0
    assert status["builds_left_today"] == 0
    assert status["pending"] is True
    assert status["result"] == "capped"


def test_switching_back_on_does_not_build(manual):
    publish(manual)

    status = manual.patch("/deploy/auto", {"auto_build": True}).json()

    assert status["auto_build"] is True
    assert status["pending"] is True
    assert Calls.hook == 0
    publish(manual)
    assert Calls.hook == 1
    assert manual.get("/deploy").json()["pending"] is False


def test_the_setting_is_not_in_the_public_site_or_the_settings_copies(manual):
    body = manual.get("/settings").json()
    assert "auto_build" not in str(body)

    site = Client().get("/api/v1/site")
    assert site.status_code == 200
    assert "auto_build" not in site.content.decode()
    row = SiteSettings.objects.get()
    assert "auto_build" not in row.draft
    assert "auto_build" not in row.published


def test_each_change_is_audited_with_old_and_new(signed_in):
    signed_in.patch("/deploy/auto", {"auto_build": False})
    signed_in.patch("/deploy/auto", {"auto_build": False})
    signed_in.patch("/deploy/auto", {"auto_build": True})

    entries = AuditLog.objects.filter(event="auto_build_changed").order_by("seq")
    assert [e.detail for e in entries] == [
        {"old": True, "new": False},
        {"old": False, "new": True},
    ]


def test_the_route_needs_a_session(api):
    response = api.patch("/deploy/auto", {"auto_build": False})

    assert response.status_code in (401, 403)
    assert not AuditLog.objects.filter(event="auto_build_changed").exists()


@pytest.mark.parametrize("value", ["false", 0, 1, None, "", [], {}])
def test_only_true_or_false_is_accepted(signed_in, value):
    response = signed_in.patch("/deploy/auto", {"auto_build": value})

    assert response.status_code == 400
    assert signed_in.get("/deploy").json()["auto_build"] is True


@pytest.mark.parametrize("body", [{}, {"auto_build": False, "extra": 1}])
def test_a_missing_or_extra_key_is_refused(signed_in, body):
    assert signed_in.patch("/deploy/auto", body).status_code == 400


def test_the_route_is_listed_at_session_level():
    view = dict((str(p.pattern), p.callback) for p in admin_urls.urlpatterns)
    assert view["deploy/auto"].admin_levels == {"PATCH": Level.SESSION}
