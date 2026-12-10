"""The client key reads Cf-Connecting-Ip only when it holds a real address."""

import pytest
from django.test import RequestFactory

from core.ratelimit import client_address, client_key, keyed

REMOTE = "10.0.0.9"


def request_with(header=None):
    headers = {} if header is None else {"Cf-Connecting-Ip": header}
    return RequestFactory().get("/api/v1/site", headers=headers, REMOTE_ADDR=REMOTE)


@pytest.mark.parametrize(
    ("header", "expected"),
    [
        ("203.0.113.7", "203.0.113.7"),
        ("2001:db8::1", "2001:db8::/64"),
        ("2001:DB8:0:0:0:0:0:1", "2001:db8::/64"),
    ],
)
def test_valid_address_in_header_is_used(header, expected):
    request = request_with(header)

    assert client_address(request) == expected
    assert client_key(request) == keyed(f"ip:{expected}")


@pytest.mark.parametrize(
    "header", ["not-an-ip", "203.0.113.7, 198.51.100.1", "999.1.1.1", "", "a" * 500]
)
def test_invalid_header_falls_back_to_remote_addr(header):
    request = request_with(header)

    assert client_address(request) == REMOTE
    assert client_key(request) == keyed(f"ip:{REMOTE}")


def test_missing_header_falls_back_to_remote_addr():
    assert client_address(request_with()) == REMOTE


def test_random_strings_share_one_key():
    keys = {client_key(request_with(f"junk-{n}")) for n in range(5)}

    assert keys == {keyed(f"ip:{REMOTE}")}


# IPv6: one /64 network is one client


@pytest.mark.parametrize(
    "header", ["2001:db8:0:1::1", "2001:db8:0:1::2", "2001:db8:0:1:ffff:ffff:ffff:ffff"]
)
def test_an_ipv6_address_stands_for_its_slash_64(header):
    assert client_address(request_with(header)) == "2001:db8:0:1::/64"


def test_addresses_in_one_slash_64_share_a_key():
    keys = {client_key(request_with(f"2001:db8:0:1::{n:x}")) for n in range(1, 50)}

    assert keys == {keyed("ip:2001:db8:0:1::/64")}


def test_neighbouring_slash_64_networks_have_their_own_keys():
    one = client_key(request_with("2001:db8:0:1::1"))
    other = client_key(request_with("2001:db8:0:2::1"))

    assert one != other


def test_an_ipv4_mapped_address_is_its_ipv4_address():
    mapped = request_with("::ffff:203.0.113.7")

    assert client_address(mapped) == "203.0.113.7"
    assert client_key(mapped) == client_key(request_with("203.0.113.7"))
    assert client_key(mapped) != client_key(request_with("::ffff:203.0.113.8"))


@pytest.mark.parametrize("header", ["203.0.113.7", "198.51.100.200"])
def test_ipv4_is_not_grouped(header):
    assert client_address(request_with(header)) == header


def test_an_ipv6_connection_address_is_grouped_too():
    request = RequestFactory().get("/api/v1/site", REMOTE_ADDR="2001:db8:0:3::9")

    assert client_address(request) == "2001:db8:0:3::/64"


def test_a_connection_address_that_does_not_parse_is_kept_as_it_is():
    request = RequestFactory().get("/api/v1/site", REMOTE_ADDR="not-an-ip")

    assert client_address(request) == "not-an-ip"
