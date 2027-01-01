"""The preview and download marks on CV versions: one holder each, which file
each kind of link gives, what a visitor gets with a mark missing, the admin
routes, and deletion."""

import io

import pytest

from core import blocklist, cv
from core.models import AuditLog, ContactMessage, CvVersion, CvView, PendingAction
from tests import pdfs
from tests.conftest import ADMIN, age_sessions, mature
from tests.test_cv_download import (
    SENT,
    ask,
    assert_link,
    download_url,
    good,
    switches,
    view_url,
)
from tests.test_cv_public import ask_link, body_of, fetch

pytestmark = pytest.mark.django_db

URL = "/cv/versions"
UNKNOWN = "00000000-0000-4000-8000-000000000000"
SHORT = pdfs.pdf(stream=b"(the short one)")
FULLER = pdfs.pdf(stream=b"(the fuller one)")
THIRD = pdfs.pdf(stream=b"(a third one)")


@pytest.fixture(autouse=True)
def cv_root(settings, tmp_path):
    settings.MEDIA_STORAGE = "local"
    settings.MEDIA_ROOT = tmp_path / "media"
    settings.CV_ROOT = tmp_path / "cv"
    return settings.CV_ROOT


@pytest.fixture
def preview():
    item = cv.add(SHORT)
    cv.set_live(item.id)
    return item


@pytest.fixture
def download():
    item = cv.add(FULLER)
    cv.set_download(item.id)
    return item


def holders():
    """(preview id, download id) as the database has them."""
    return (
        CvVersion.objects.filter(is_live=True).values_list("id", flat=True).first(),
        CvVersion.objects.filter(is_download=True).values_list("id", flat=True).first(),
    )


# Which file each link gives


def test_a_view_link_gives_the_preview_and_a_download_link_the_download(
    preview, download
):
    viewed, downloaded = fetch(view_url()), fetch(download_url())

    assert body_of(viewed) == SHORT
    assert viewed["Content-Disposition"].startswith("inline;")
    assert body_of(downloaded) == FULLER
    assert downloaded["Content-Disposition"].startswith("attachment;")
    assert set(CvView.objects.values_list("kind", "version")) == {
        ("view", preview.id),
        ("download", download.id),
    }


def test_links_never_cross_over_when_the_marks_are_swapped(preview, download):
    viewed, downloaded = view_url(), download_url()

    cv.set_live(download.id)
    cv.set_download(preview.id)

    assert fetch(viewed).status_code == 404
    assert fetch(downloaded).status_code == 404


def test_a_view_link_ends_when_its_version_becomes_the_download_only(preview, download):
    viewed = view_url()
    third = cv.add(THIRD)

    cv.set_download(preview.id)
    cv.set_live(third.id)

    assert fetch(viewed).status_code == 404


def test_moving_the_preview_ends_only_view_links(preview, download):
    viewed, downloaded = view_url(), download_url()

    cv.set_live(cv.add(THIRD).id)

    assert fetch(viewed).status_code == 404
    assert body_of(fetch(downloaded)) == FULLER


def test_moving_the_download_ends_only_download_links(preview, download):
    viewed, downloaded = view_url(), download_url()

    cv.set_download(cv.add(THIRD).id)

    assert fetch(downloaded).status_code == 404
    assert body_of(fetch(viewed)) == SHORT


def test_clearing_the_download_ends_only_download_links(preview, download):
    viewed, downloaded = view_url(), download_url()

    cv.clear_download(download.id)

    assert fetch(downloaded).status_code == 404
    assert body_of(fetch(viewed)) == SHORT


def test_one_version_can_be_both(preview):
    cv.set_download(preview.id)

    assert holders() == (preview.id, preview.id)
    assert body_of(fetch(view_url())) == SHORT
    assert body_of(fetch(download_url())) == SHORT


# A mark with no version


def senders():
    """One request each from a clean, a spam-flagged and a blocked sender."""
    blocklist.block_email("blocked@example.com")
    return [
        ask(good()),
        ask(good(website="http://spam.test")),
        ask(good(email="blocked@example.com")),
    ]


def test_with_no_download_a_request_is_kept_and_answered_without_a_link(preview):
    for response in senders():
        assert response.status_code == 201
        assert response.json() == SENT

    assert sorted(ContactMessage.objects.values_list("kind", "status")) == [
        ("cv_request", "new"),
        ("cv_request", "spam"),
    ]


def test_with_a_download_every_sender_gets_a_link_to_it(preview, download):
    for response in senders():
        assert_link(response)
        assert body_of(fetch(response.json()["url"])) == FULLER


def test_with_no_preview_viewing_is_off_and_the_download_still_works(download):
    refused = ask_link()

    assert refused.status_code == 403
    assert refused.json() == {"detail": "Forbidden."}
    assert body_of(fetch(download_url())) == FULLER


# The status


def dated(item, day):
    CvVersion.objects.filter(id=item.id).update(created_at=f"{day}T12:00:00Z")


def status():
    return fetch("/api/v1/cv").json()


def test_the_status_gives_the_downloads_date_when_it_applies(preview, download):
    dated(preview, "2026-01-05")
    dated(download, "2026-02-06")

    assert status() == {
        "can_view": True,
        "can_request": True,
        "instant_download": True,
        "updated": "2026-02-06",
    }


@pytest.mark.parametrize(
    "off", [{"instant_download": False}, {"request": False}], ids=["off", "no request"]
)
def test_the_status_gives_the_previews_date_with_the_download_off(
    preview, download, off
):
    dated(preview, "2026-01-05")
    dated(download, "2026-02-06")
    switches(**off)

    assert "instant_download" not in status()
    assert status()["updated"] == "2026-01-05"


def test_the_status_with_only_a_preview(preview):
    dated(preview, "2026-01-05")

    assert status() == {
        "can_view": True,
        "can_request": True,
        "updated": "2026-01-05",
    }


def test_the_status_with_only_a_download(download):
    dated(download, "2026-02-06")

    assert status() == {
        "can_view": False,
        "can_request": True,
        "instant_download": True,
        "updated": "2026-02-06",
    }


def test_the_status_has_no_date_with_only_a_download_that_is_switched_off(download):
    switches(instant_download=False)

    assert status() == {"can_view": False, "can_request": True, "updated": None}


# The admin routes


def upload(api, data):
    if api.csrf is None:
        api.fetch_csrf()
    handle = io.BytesIO(data)
    handle.name, handle.content_type = "cv.pdf", "application/pdf"
    response = api.client.post(
        ADMIN + URL, {"file": handle}, secure=True, headers=api.headers()
    )
    assert response.status_code == 201, response.content
    return response.json()["id"]


def marks(response):
    assert response.status_code == 200, response.content
    return response.json()["is_live"], response.json()["is_download"]


def events():
    found = AuditLog.objects.filter(event="cv_download_changed").order_by("seq")
    return [entry.detail for entry in found]


def test_an_upload_has_neither_mark(elevated):
    version = upload(elevated, SHORT)

    assert holders() == (None, None)
    (row,) = elevated.get(URL).json()["versions"]
    assert (row["id"], row["is_live"], row["is_download"]) == (version, False, False)


def test_giving_the_download_to_another_version_moves_it(elevated):
    first, second = upload(elevated, SHORT), upload(elevated, FULLER)
    elevated.post(f"{URL}/{first}/live")

    assert marks(elevated.post(f"{URL}/{first}/download")) == (True, True)
    assert marks(elevated.post(f"{URL}/{second}/download")) == (False, True)

    assert [str(held) for held in holders()] == [first, second]
    assert events() == [{"version": first}, {"version": second}]


def test_setting_the_preview_leaves_the_download_alone(elevated):
    first, second = upload(elevated, SHORT), upload(elevated, FULLER)
    elevated.post(f"{URL}/{first}/download")

    elevated.post(f"{URL}/{second}/live")

    assert [str(held) for held in holders()] == [second, first]
    assert events() == [{"version": first}]


def test_the_download_can_be_taken_off_with_nothing_in_its_place(elevated):
    version = upload(elevated, SHORT)
    elevated.post(f"{URL}/{version}/live")
    elevated.post(f"{URL}/{version}/download")

    assert marks(elevated.post(f"{URL}/{version}/download/clear")) == (True, False)

    assert [held and str(held) for held in holders()] == [version, None]
    assert events() == [{"version": version}, {"version": version}]


def test_clearing_from_a_version_without_the_mark_changes_nothing(elevated):
    first, second = upload(elevated, SHORT), upload(elevated, FULLER)
    elevated.post(f"{URL}/{first}/download")

    response = elevated.post(f"{URL}/{second}/download/clear")

    assert response.status_code == 404
    assert str(holders()[1]) == first
    assert events() == [{"version": first}]


@pytest.mark.parametrize("route", ["download", "download/clear"])
def test_an_unknown_version_is_not_found(elevated, route):
    assert elevated.post(f"{URL}/{UNKNOWN}/{route}").status_code == 404
    assert events() == []


@pytest.mark.parametrize("route", ["download", "download/clear"])
def test_the_download_routes_need_a_fresh_passkey(elevated, new_api, route):
    held, other = upload(elevated, SHORT), upload(elevated, FULLER)
    elevated.post(f"{URL}/{held}/download")
    target = other if route == "download" else held
    age_sessions(minutes=6)

    response = elevated.post(f"{URL}/{target}/{route}")

    assert response.status_code == 403
    assert response.json()["code"] == "elevation_required"
    assert new_api().post(f"{URL}/{target}/{route}").status_code in (401, 403)
    assert str(holders()[1]) == held


@pytest.mark.parametrize("route", ["download", "download/clear"])
def test_the_site_is_rebuilt_once_after_the_commit(
    elevated, monkeypatch, django_capture_on_commit_callbacks, route
):
    version = upload(elevated, SHORT)
    cv.set_download(version)
    calls = []
    monkeypatch.setattr("core.deploy.went_live", calls.append)

    with django_capture_on_commit_callbacks() as callbacks:
        response = elevated.post(f"{URL}/{version}/{route}")
        assert calls == []

    assert response.status_code == 200
    for callback in callbacks:
        callback()
    assert calls == ["cv_version_download"]


# Deletion


def request_delete(api, version):
    return api.post(
        "/vital-actions/request",
        {
            "kind": "permanent_delete",
            "payload": {"entity": "cv_version", "id": version},
        },
    )


@pytest.mark.parametrize("route", ["live", "download"])
def test_a_version_holding_either_mark_cannot_be_asked_to_go(elevated, route):
    version = upload(elevated, SHORT)
    elevated.post(f"{URL}/{version}/{route}")

    assert request_delete(elevated, version).status_code == 400
    assert PendingAction.objects.count() == 0


@pytest.mark.parametrize("route", ["live", "download"])
def test_a_version_given_either_mark_during_the_wait_is_kept(
    elevated, passkey, cv_root, route
):
    version = upload(elevated, SHORT)
    action = request_delete(elevated, version).json()["id"]
    elevated.post(f"{URL}/{version}/{route}")
    mature(PendingAction.objects.get(), hours=24, seconds=1)
    age_sessions(minutes=6)
    assert elevated.elevate(passkey).status_code == 200

    response = elevated.post(f"/vital-actions/{action}/execute")

    assert response.status_code == 409
    item = CvVersion.objects.get()
    assert (cv_root / item.storage_key).read_bytes() == SHORT


def test_a_version_that_lost_its_download_mark_can_be_asked_to_go(elevated):
    version = upload(elevated, SHORT)
    elevated.post(f"{URL}/{version}/download")
    elevated.post(f"{URL}/{version}/download/clear")

    assert request_delete(elevated, version).status_code == 201
