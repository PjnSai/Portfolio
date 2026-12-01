"""No route sends a browser anywhere. No view reads a next, return or redirect
value, and the API never answers with a redirect, so it cannot be turned into
an open redirect. Every route is tried, signed in, with such values in the
query and the body."""

import json
from urllib.parse import urlencode

import pytest
from django.urls import URLPattern, URLResolver, get_resolver

from tests.conftest import fill_path

pytestmark = pytest.mark.django_db

OUTSIDE = [
    "https://evil.example/",
    "//evil.example/",
    "/\\evil.example/",
    "\\\\evil.example/",
    "javascript:alert(1)",
]
NAMES = [
    "next",
    "return",
    "return_to",
    "returnTo",
    "redirect",
    "redirect_uri",
    "continue",
    "url",
]


def every_route(patterns=None, prefix="/"):
    found = []
    for pattern in patterns if patterns is not None else get_resolver().url_patterns:
        here = prefix + str(pattern.pattern)
        if isinstance(pattern, URLResolver):
            found += every_route(pattern.url_patterns, here)
        elif isinstance(pattern, URLPattern):
            methods = getattr(pattern.callback, "admin_methods", None) or [
                "GET",
                "POST",
            ]
            found += [
                pytest.param(m, fill_path(here), id=f"{m} {here}") for m in methods
            ]
    return found


ROUTES = every_route()


def assert_not_redirected(response):
    assert not 300 <= response.status_code < 400, response.status_code
    assert "Location" not in response.headers
    assert "Refresh" not in response.headers


def test_the_walk_finds_public_and_admin_routes():
    paths = {route.values[1] for route in ROUTES}

    assert "/api/v1/contact" in paths
    assert "/api/v1/admin/login/verify" in paths
    assert "/api/v1/admin/logout" in paths
    assert len(paths) >= 40


@pytest.mark.parametrize("value", OUTSIDE)
@pytest.mark.parametrize("method,path", ROUTES)
def test_no_route_redirects_to_an_outside_address(signed_in, method, path, value):
    query = urlencode({name: value for name in NAMES})
    headers = signed_in.headers(None)
    if method == "GET":
        response = signed_in.client.get(f"{path}?{query}", secure=True, headers=headers)
    else:
        response = signed_in.client.generic(
            method,
            f"{path}?{query}",
            data=json.dumps({name: value for name in NAMES}),
            content_type="application/json",
            secure=True,
            headers=headers,
        )

    assert_not_redirected(response)


@pytest.mark.parametrize(
    "path",
    [
        "//evil.example/",
        "//evil.example/api/v1/site",
        "/\\evil.example/",
        "/%2F%2Fevil.example/",
        "/%5Cevil.example/",
        "/api/v1/site/",
        "/api/v1//evil.example",
        "/api/v1/admin",
    ],
)
def test_odd_paths_are_not_redirected(signed_in, path):
    response = signed_in.client.get(path, secure=True, headers=signed_in.headers(None))

    assert_not_redirected(response)
