"""The Spam tab with Redis unreachable: the rows are still listed and the
answer says the held and dropped details are missing. Everything that changes
a sender's hold, and the uploads, still fail closed; so does an empty
REDIS_URL."""

import pytest

from core.models import BlockedSender, ContactMessage, CvVersion, Media, PendingAction
from tests import pdfs
from tests.conftest import age_sessions, mature
from tests.test_cv_upload import upload as upload_cv
from tests.test_media import picture
from tests.test_media import upload as upload_image
from tests.test_spam_strikes import OTHER, SENDER, held, hold, send, spam

pytestmark = pytest.mark.django_db

DEAD_REDIS = "redis://127.0.0.1:1/0"
UNAVAILABLE = {"detail": "Service unavailable."}


@pytest.fixture(autouse=True)
def files(settings, tmp_path):
    settings.MEDIA_STORAGE = "local"
    settings.MEDIA_ROOT = tmp_path / "media"
    settings.CV_ROOT = tmp_path / "cv"


@pytest.fixture
def spam_rows():
    hold()
    spam(OTHER)
    return list(ContactMessage.objects.filter(email=SENDER))


def spam_tab(api):
    return api.get("/messages", {"status": "spam"})


def test_with_redis_unreachable_the_spam_tab_lists_rows_without_details(
    signed_in, spam_rows, settings
):
    settings.REDIS_URL = DEAD_REDIS

    response = spam_tab(signed_in)

    assert response.status_code == 200
    body = response.json()
    assert body["held_unavailable"] is True
    assert {row["email"] for row in body["results"]} == {SENDER, OTHER}
    assert len(body["results"]) == 3
    for row in body["results"]:
        assert "held" not in row and "dropped" not in row


def test_with_redis_up_the_spam_tab_has_no_unavailable_flag(signed_in, spam_rows):
    body = spam_tab(signed_in).json()

    assert "held_unavailable" not in body
    assert {(row["email"], row["held"]) for row in body["results"]} == {
        (SENDER, True),
        (OTHER, False),
    }


def test_other_tabs_answer_as_before_with_redis_unreachable(
    signed_in, spam_rows, settings
):
    send(OTHER)
    settings.REDIS_URL = DEAD_REDIS

    body = signed_in.get("/messages").json()

    assert "held_unavailable" not in body
    assert [row["email"] for row in body["results"]] == [OTHER]


def test_with_an_empty_redis_url_the_spam_tab_still_fails_closed(
    signed_in, spam_rows, settings
):
    settings.REDIS_URL = ""

    response = spam_tab(signed_in)

    assert response.status_code == 503
    assert response.json() == UNAVAILABLE


@pytest.mark.parametrize("action", ["release", "not-spam", "block"])
def test_sender_actions_stay_closed_with_redis_unreachable(
    elevated, spam_rows, settings, action
):
    message = spam_rows[0]
    settings.REDIS_URL = DEAD_REDIS

    response = elevated.post(f"/messages/{message.id}/{action}", {})

    assert response.status_code == 503
    assert response.json() == UNAVAILABLE
    message.refresh_from_db()
    assert message.status == ContactMessage.Status.SPAM
    assert not BlockedSender.objects.exists()


def test_erasing_a_sender_stays_closed_with_redis_unreachable(
    elevated, passkey, spam_rows, settings
):
    message = spam_rows[0]
    asked = elevated.post(
        "/vital-actions/request",
        {
            "kind": "erase_sender",
            "payload": {"message": str(message.id), "also_block": False},
        },
    )
    assert asked.status_code == 201, asked.content
    mature(PendingAction.objects.get(), hours=24, seconds=1)
    age_sessions(minutes=6)
    assert elevated.elevate(passkey).status_code == 200
    settings.REDIS_URL = DEAD_REDIS

    response = elevated.post(f"/vital-actions/{asked.json()['id']}/execute")

    assert response.status_code == 503
    assert ContactMessage.objects.filter(email=SENDER).count() == 2


def test_uploads_stay_closed_with_redis_unreachable(elevated, settings):
    settings.REDIS_URL = DEAD_REDIS

    image = upload_image(elevated, picture())
    document = upload_cv(elevated, pdfs.GOOD)

    assert (image.status_code, document.status_code) == (503, 503)
    assert not Media.objects.exists()
    assert not CvVersion.objects.exists()


def test_the_hold_is_still_there_once_redis_is_back(signed_in, spam_rows, settings):
    working = settings.REDIS_URL
    settings.REDIS_URL = DEAD_REDIS
    assert spam_tab(signed_in).status_code == 200
    settings.REDIS_URL = working

    assert held(SENDER)
    assert "held_unavailable" not in spam_tab(signed_in).json()
