"""Public POSTs are capped per client per minute, counted by the guard before
anything else reads the request."""

import json
from types import SimpleNamespace

import pytest
from django.test import Client

from core import cache, contact, ratelimit
from core.models import ContactMessage
from tests import turnstile as fake
from tests.test_contact import ADDRESS, ORIGIN, good, redis_down, send, visitor

pytestmark = pytest.mark.django_db

CONTACT = "/api/v1/contact"
LIMITED = {"detail": "Too many requests.", "code": "rate_limited"}
# Five seconds into a minute, so no test crosses into the next one.
START = 1_800_000_000 - 1_800_000_000 % 60 + 5


@pytest.fixture(autouse=True)
def clock(monkeypatch):
    now = SimpleNamespace(value=START)
    monkeypatch.setattr(ratelimit, "time", SimpleNamespace(time=lambda: now.value))
    fake.spent.clear()
    return now


def post(path=CONTACT, ip=ADDRESS, data="{", content_type="application/json"):
    return Client().post(
        path,
        data,
        content_type=content_type,
        secure=True,
        headers={
            "Origin": ORIGIN,
            "Sec-Fetch-Site": "same-site",
            "Cf-Connecting-Ip": ip,
        },
    )


def junk(count, **fields):
    return [post(**fields).status_code for _ in range(count)]


def post_keys():
    return [k.decode() for k in cache.client().keys("post:*")]


def test_six_posts_a_minute_then_the_seventh_is_refused_with_retry_after():
    assert junk(6) == [400] * 6

    refused = post()

    assert refused.status_code == 429
    assert 1 <= int(refused["Retry-After"]) <= 60
    assert refused.json() == LIMITED


def test_the_limit_is_six(settings):
    assert settings.PUBLIC_POST_PER_MINUTE == 6


def test_the_refusal_comes_before_any_form_checking(monkeypatch):
    junk(6)

    def must_not_run(*args, **kwargs):
        raise AssertionError("the form was read")

    monkeypatch.setattr(contact, "clean", must_not_run)
    client = visitor()
    body = good(client)

    assert send(client, body).status_code == 429
    assert ContactMessage.objects.count() == 0
    # The Turnstile token was never checked, so it is still unused.
    assert body["turnstile"] not in fake.spent


def test_a_body_over_the_size_limit_is_counted_and_refused_by_the_cap(settings):
    big = "x" * (settings.MAX_BODY_BYTES + 1)
    assert junk(6, data=big) == [413] * 6

    assert post(data=big).status_code == 429


def test_a_post_from_another_origin_is_counted_too():
    statuses = [
        Client()
        .post(
            CONTACT,
            "{}",
            content_type="application/json",
            secure=True,
            headers={"Origin": "https://evil.test", "Cf-Connecting-Ip": ADDRESS},
        )
        .status_code
        for _ in range(7)
    ]

    assert statuses == [403] * 6 + [429]


def test_every_public_post_route_shares_the_count():
    paths = ["/api/v1/contact", "/api/v1/cv/link", "/api/v1/cv/request"]
    for path in paths * 2:
        assert post(path=path).status_code != 429

    assert post(path="/api/v1/cv/link").status_code == 429


def test_a_post_to_an_unknown_public_path_is_counted():
    junk(6, path="/api/v1/nothing-here")

    assert post().status_code == 429


def test_a_good_message_counts_as_one_post():
    client = visitor()
    assert send(client, good(client)).status_code == 201
    junk(5)

    assert post().status_code == 429


def test_another_address_is_not_affected():
    junk(7)

    assert post(ip="198.51.100.9").status_code == 400


def test_addresses_in_one_ipv6_slash_64_share_the_count():
    for n in range(1, 7):
        assert post(ip=f"2001:db8:0:1::{n}").status_code == 400

    assert post(ip="2001:db8:0:1::99").status_code == 429
    assert post(ip="2001:db8:0:2::1").status_code == 400


def test_a_new_minute_starts_again(clock):
    junk(7)
    clock.value += 60

    assert post().status_code == 400


def test_preflights_are_not_counted():
    for _ in range(10):
        Client().options(
            CONTACT,
            secure=True,
            headers={
                "Origin": ORIGIN,
                "Access-Control-Request-Method": "POST",
                "Cf-Connecting-Ip": ADDRESS,
            },
        )

    assert post_keys() == []
    assert junk(6) == [400] * 6


def test_public_reads_are_not_counted(client):
    for _ in range(10):
        client.get("/api/v1/status", secure=True, headers={"Cf-Connecting-Ip": ADDRESS})

    assert post_keys() == []


def test_admin_posts_are_not_counted(api):
    statuses = [api.post("/login/options").status_code for _ in range(10)]

    assert 429 not in statuses
    assert post_keys() == []


def test_the_count_expires_with_its_minute():
    post()

    (key,) = post_keys()
    assert 0 < cache.client().ttl(key) <= 60


def test_without_redis_a_public_post_is_refused_with_503(monkeypatch):
    redis_down(monkeypatch)
    client = visitor()

    response = send(client, good(client))

    assert response.status_code == 503
    assert response.json() == {"detail": "Service unavailable."}
    assert ContactMessage.objects.count() == 0


def test_without_redis_public_reads_still_answer(monkeypatch, client):
    redis_down(monkeypatch)

    assert client.get("/api/v1/status", secure=True).status_code == 200


def test_the_cap_answer_holds_no_address():
    junk(6)

    refused = post()

    assert ADDRESS not in json.dumps(refused.json())
    assert ADDRESS not in str(refused.headers)
