"""What a refused request costs: each public read has its own counter, the CV
routes count before they read the database, a CV link works a few times, the
contact form has a daily limit per address and refuses at once when the inbox
is full for the day, and the owner is told once when it fills."""

from types import SimpleNamespace

import pytest
from django.test import Client

from core import abuse, alerts, contact, cv, limits, notify, ratelimit
from core.models import Alert, CvView
from tests import pdfs
from tests import turnstile as fake
from tests.test_contact import SENT, stored, submit
from tests.test_cv_public import (
    ADDRESS,
    NOT_FOUND,
    STATUS,
    ask_link,
    body_of,
    fetch,
    view_url,
)

pytestmark = pytest.mark.django_db

SITE = "/api/v1/site"
MEDIA = "/api/v1/media/00000000000000000000000000000000-480.webp"
INBOX_FULL = {
    "detail": "The inbox is full for today. Please try again tomorrow.",
    "code": "rate_limited",
}


@pytest.fixture(autouse=True)
def fresh_stand_in(settings, tmp_path):
    fake.spent.clear()
    fake.asked.clear()
    settings.MEDIA_STORAGE = "local"
    settings.MEDIA_ROOT = tmp_path / "media"
    settings.CV_ROOT = tmp_path / "cv"


@pytest.fixture
def live():
    item = cv.add(pdfs.GOOD)
    cv.set_live(item.id)
    item.refresh_from_db()
    return item


def read(path, ip=ADDRESS):
    return Client().get(path, secure=True, headers={"Cf-Connecting-Ip": ip})


def cv_file(url, ip=ADDRESS):
    return fetch(url, **{"Cf-Connecting-Ip": ip})


def ask_copy(ip=ADDRESS):
    from tests.test_cv_download import ask

    return ask(ip=ip)


# The numbers


def test_the_new_defaults():
    from django.conf import settings

    assert settings.PUBLIC_SITE_PER_MINUTE == 20
    assert settings.PUBLIC_MEDIA_PER_MINUTE == 60
    assert settings.CV_STATUS_PER_MINUTE == 10
    assert settings.CV_FILE_PER_MINUTE == 20
    assert settings.CONTACT_PER_ADDRESS_PER_DAY == 6
    assert cv.LINK_USES == 3


def test_the_fixed_limits_list_the_new_ones():
    rows = {row["name"]: row["value"] for row in limits.fixed()}

    assert rows["public_site_per_minute"] == 20
    assert rows["public_media_per_minute"] == 60
    assert rows["cv_status_per_minute"] == 10
    assert rows["cv_file_per_minute"] == 20
    assert rows["contact_per_address_per_day"] == 6
    assert "public_requests_per_minute" not in rows


# Each public read has its own counter


def test_each_public_read_has_its_own_counter(settings, live):
    settings.PUBLIC_SITE_PER_MINUTE = 1
    settings.PUBLIC_MEDIA_PER_MINUTE = 1
    settings.CV_STATUS_PER_MINUTE = 1
    settings.CV_FILE_PER_MINUTE = 1
    file = view_url()

    first = [read(SITE), read(MEDIA), read(STATUS), cv_file(file)]
    second = [read(SITE), read(MEDIA), read(STATUS), cv_file(file)]

    assert [r.status_code for r in first] == [200, 404, 200, 200]
    assert [r.status_code for r in second] == [429, 429, 429, 429]


@pytest.mark.parametrize(
    "setting,path,allowed",
    [
        ("PUBLIC_SITE_PER_MINUTE", SITE, 20),
        ("PUBLIC_MEDIA_PER_MINUTE", MEDIA, 60),
        ("CV_STATUS_PER_MINUTE", STATUS, 10),
    ],
)
def test_a_public_read_is_refused_past_its_own_limit(setting, path, allowed):
    for _ in range(allowed):
        assert read(path).status_code in (200, 404)

    refused = read(path)

    assert refused.status_code == 429
    assert refused.json() == {"detail": "Too many requests.", "code": "rate_limited"}
    assert read(path, ip="198.51.100.200").status_code in (200, 404)


def test_the_cv_file_is_refused_past_its_own_limit(live, monkeypatch):
    # One link used many times, so only the per-minute limit can refuse it.
    monkeypatch.setattr(cv, "LINK_USES", 100)
    url = view_url()
    for _ in range(20):
        assert cv_file(url).status_code == 200

    refused = cv_file(url)

    assert refused.status_code == 429


# The CV routes count before they read the database


def test_a_refused_cv_status_runs_no_query(settings, django_assert_num_queries):
    settings.CV_STATUS_PER_MINUTE = 0

    with django_assert_num_queries(0):
        response = read(STATUS)

    assert response.status_code == 429


def test_a_refused_cv_link_runs_no_query(live, settings, django_assert_num_queries):
    settings.CV_VIEW_PER_ADDRESS_PER_HOUR = 0

    with django_assert_num_queries(0):
        response = ask_link()

    assert response.status_code == 429


def test_a_refused_cv_file_runs_no_query(live, settings, django_assert_num_queries):
    settings.CV_FILE_PER_MINUTE = 0
    url = f"/api/v1/cv/file/{cv.link_token(live)}"

    with django_assert_num_queries(0):
        response = cv_file(url)

    assert response.status_code == 429


def test_a_cv_link_refused_for_the_address_is_counted_even_with_viewing_off(
    live, settings
):
    from core.models import SiteSettings

    # Every ask is a public POST from one address inside one minute.
    settings.PUBLIC_POST_PER_MINUTE = 100
    SiteSettings.objects.create(draft={}, cv_view_enabled=False)
    for _ in range(settings.CV_VIEW_PER_ADDRESS_PER_HOUR):
        assert ask_link().status_code == 403

    assert ask_link().status_code == 429


# A CV link works three times


def test_a_cv_link_works_three_times_then_answers_like_an_expired_one(live):
    url = view_url()

    answers = [fetch(url) for _ in range(cv.LINK_USES)]
    used_up = fetch(url)

    assert [r.status_code for r in answers] == [200] * 3
    assert all(body_of(r).startswith(b"%PDF") for r in answers)
    assert used_up.status_code == 404
    assert used_up.json() == NOT_FOUND
    assert CvView.objects.count() == 3


def test_each_cv_link_has_its_own_uses(live):
    first, second = view_url(), view_url(ip="198.51.100.9")
    assert first != second
    for _ in range(cv.LINK_USES):
        fetch(first)

    assert fetch(first).status_code == 404
    assert fetch(second).status_code == 200


def test_links_made_in_the_same_second_are_different(live, monkeypatch):
    monkeypatch.setattr("django.core.signing.time.time", lambda: 1_800_000_000)

    tokens = {cv.link_token(live) for _ in range(5)}

    assert len(tokens) == 5
    assert all(cv.linked(token)[0] == cv.VIEW for token in tokens)


def test_the_use_count_is_kept_under_a_hash_of_the_link(live):
    from core import cache

    url = view_url()
    fetch(url)
    token = url.rsplit("/", 1)[1]

    keys = [k.decode() for k in cache.client().keys("cv:link-use:*")]
    assert len(keys) == 1
    assert token not in keys[0]
    assert 0 < cache.client().ttl(keys[0]) <= cv.LINK_SECONDS


def test_a_cv_file_is_not_sent_when_the_use_count_cannot_be_taken(live, monkeypatch):
    import redis

    url = view_url()

    def down(name, seconds):
        raise redis.ConnectionError("down")

    monkeypatch.setattr(ratelimit, "hit", down)

    response = fetch(url)

    assert response.status_code == 503
    assert CvView.objects.count() == 0


# Contact form: six a day per address


@pytest.fixture
def clock(monkeypatch):
    start = [(int(contact.now()) // contact.DAY) * contact.DAY + 60]
    monkeypatch.setattr(contact, "now", lambda: start[0])
    monkeypatch.setattr(ratelimit, "time", SimpleNamespace(time=lambda: start[0]))
    return start


def test_six_messages_a_day_per_address_across_hours(clock):
    sent = []
    for _ in range(2):
        sent += [submit().status_code for _ in range(3)]
        clock[0] += contact.HOUR

    assert sent == [201] * 6
    assert submit().status_code == 429
    assert submit(ip="198.51.100.77").status_code == 201
    assert len(stored()) == 7


def test_the_day_limit_per_address_starts_again_the_next_day(clock):
    for _ in range(2):
        for _ in range(3):
            submit()
        clock[0] += contact.HOUR
    assert submit().status_code == 429

    clock[0] += contact.DAY

    assert submit().status_code == 201


def test_the_day_limit_per_address_applies_to_cv_requests_too(clock, live):
    for _ in range(2):
        for _ in range(3):
            assert ask_copy().status_code == 201
        clock[0] += contact.HOUR

    assert ask_copy().status_code == 429


# Contact form: the inbox full for the day


def fill_inbox(settings, cap=2):
    settings.CONTACT_DAILY_CAP = cap
    for n in range(cap):
        assert submit(ip=f"198.51.100.{n + 1}").status_code == 201


def test_a_full_inbox_is_refused_before_the_human_check(settings):
    fill_inbox(settings)
    asked = len(fake.asked)

    response = submit(ip="198.51.100.50")

    assert response.status_code == 429
    assert response.json() == INBOX_FULL
    assert int(response["Retry-After"]) >= 1
    assert len(fake.asked) == asked
    assert len(stored()) == 2


def test_a_full_inbox_refusal_runs_one_query_for_the_limits(
    settings, django_assert_num_queries
):
    fill_inbox(settings)

    with django_assert_num_queries(1):
        response = submit(ip="198.51.100.50")

    assert response.status_code == 429


def test_a_full_inbox_refusal_is_counted_as_rate_limited(settings):
    fill_inbox(settings)

    submit(ip="198.51.100.50")
    abuse.flush()

    from tests.conftest import abuse_count

    assert abuse_count(abuse.RATE_LIMITED) == 1


def test_a_full_inbox_also_refuses_cv_requests(settings, live):
    fill_inbox(settings)

    response = ask_copy(ip="198.51.100.60")

    assert response.status_code == 429
    assert response.json() == INBOX_FULL


def test_spam_does_not_fill_the_inbox(settings):
    settings.CONTACT_DAILY_CAP = 1
    for n in range(3):
        assert submit(ip=f"198.51.100.{n + 1}", website="x").status_code == 201

    assert submit(ip="198.51.100.9").status_code == 201


def test_the_other_limits_keep_their_own_words(settings):
    for _ in range(3):
        submit()

    response = submit()

    assert response.json()["detail"] == "Too many messages. Please try again later."


# Contact form: the owner is told once when the inbox fills


def test_the_message_that_fills_the_inbox_raises_one_alert(settings):
    fill_inbox(settings, cap=2)
    submit(ip="198.51.100.50")

    found = list(Alert.objects.values_list("kind", "summary"))

    assert found == [
        (
            alerts.INBOX_FULL,
            "The inbox is full for today: 2 messages were taken. New messages "
            "are refused until midnight UTC.",
        )
    ]


def test_no_alert_before_the_inbox_is_full(settings):
    settings.CONTACT_DAILY_CAP = 3
    submit(ip="198.51.100.1")
    submit(ip="198.51.100.2")

    assert not Alert.objects.exists()


def test_the_inbox_full_alert_is_not_a_required_notice(settings, monkeypatch):
    sent = []
    monkeypatch.setattr(
        notify, "send_if_possible", lambda event, **c: sent.append((event, c))
    )

    def never(*args, **kwargs):
        raise AssertionError("send_required must not be used")

    monkeypatch.setattr(notify, "send_required", never)

    fill_inbox(settings, cap=2)

    assert sent == [(alerts.INBOX_FULL, {"count": 2})]


def test_a_failed_inbox_full_alert_does_not_change_the_answer(settings, monkeypatch):
    def broken(*args, **kwargs):
        raise RuntimeError("down")

    monkeypatch.setattr(Alert.objects, "create", broken)
    settings.CONTACT_DAILY_CAP = 1

    response = submit()

    assert response.status_code == 201
    assert response.json() == SENT
    assert len(stored()) == 1


def test_the_inbox_full_alert_is_a_known_kind_with_an_email():
    assert alerts.INBOX_FULL in alerts.KINDS
    assert alerts.EVENTS[alerts.INBOX_FULL] == alerts.INBOX_FULL
    subject, body = notify.email_text(alerts.INBOX_FULL, {"count": 15})

    assert subject == "Portfolio: Inbox full for today"
    assert body.startswith(
        "The inbox is full for today: 15 messages were taken. New messages are "
        "refused until midnight UTC."
    )


def test_the_inbox_full_summary_takes_numbers_only():
    text = alerts.summary(alerts.INBOX_FULL, {"count": "a@example.com"})

    assert "@" not in text
    assert "0 messages" in text


# Refusals by the request guard


@pytest.mark.parametrize(
    "headers",
    [
        {"Origin": "https://evil.test", "Sec-Fetch-Site": "cross-site"},
        {"Sec-Fetch-Site": "cross-site"},
        {},
    ],
)
def test_a_contact_post_from_another_site_runs_no_query(
    headers, django_assert_num_queries
):
    with django_assert_num_queries(0):
        response = Client().post(
            "/api/v1/contact",
            "{}",
            content_type="application/json",
            secure=True,
            headers={**headers, "Cf-Connecting-Ip": ADDRESS},
        )

    assert response.status_code == 403
    assert stored() == []


@pytest.mark.parametrize("path", ["/session", "/messages", "/settings"])
def test_an_admin_request_with_a_bad_access_token_runs_no_query(
    api, path, django_assert_num_queries
):
    with django_assert_num_queries(0):
        response = api.get(path, headers={"Cf-Access-Jwt-Assertion": "garbage"})

    assert response.status_code == 403
