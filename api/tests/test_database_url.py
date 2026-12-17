"""The database address says how TLS is used. Local and CI databases have no
query; Neon's addresses end with ?sslmode=verify-full, so the certificate and
host name are checked. Anything else is refused, and production takes nothing
less than verify-full."""

import pytest
from django.core.exceptions import ImproperlyConfigured

from config.settings import CA_BUNDLE, database_from_url

PASSWORD = "Pw9-not-shown"  # noqa: S105 - not a real password.
URL = f"postgresql://app_a:{PASSWORD}@ep-example.us-east-1.aws.neon.test/portfolio"


def refused(url, name="DATABASE_URL", production=False):
    with pytest.raises(ImproperlyConfigured) as caught:
        database_from_url(url, name, production=production)
    message = str(caught.value)
    assert name in message
    assert PASSWORD not in message
    assert url not in message
    return message


def test_the_bundle_is_the_debian_one():
    assert CA_BUNDLE == "/etc/ssl/certs/ca-certificates.crt"


def test_no_query_sets_no_sslmode():
    assert database_from_url(URL)["OPTIONS"] == {"connect_timeout": 10}


def test_an_empty_query_is_the_same_as_none():
    assert database_from_url(URL + "?")["OPTIONS"] == {"connect_timeout": 10}


def test_require_is_kept():
    options = database_from_url(URL + "?sslmode=require")["OPTIONS"]
    assert options == {"sslmode": "require", "connect_timeout": 10}


def test_verify_full_names_the_certificate_file():
    options = database_from_url(URL + "?sslmode=verify-full")["OPTIONS"]
    assert options == {
        "sslmode": "verify-full",
        "sslrootcert": "/etc/ssl/certs/ca-certificates.crt",
        "connect_timeout": 10,
    }


def test_the_rest_of_the_address_is_read_as_before():
    config = database_from_url(URL + "?sslmode=verify-full")
    assert config["NAME"] == "portfolio"
    assert config["USER"] == "app_a"
    assert config["PASSWORD"] == PASSWORD
    assert config["HOST"] == "ep-example.us-east-1.aws.neon.test"
    assert config["PORT"] == ""


@pytest.mark.parametrize(
    "mode",
    ["disable", "allow", "prefer", "verify-ca", "", "VERIFY-FULL", "require%20"],
)
def test_any_other_sslmode_is_refused(mode):
    assert "sslmode" in refused(f"{URL}?sslmode={mode}")


@pytest.mark.parametrize(
    "query",
    [
        "sslrootcert=/tmp/ca.pem",
        "sslmode=verify-full&sslrootcert=/tmp/ca.pem",
        "sslmode=verify-full&sslmode=verify-full",
        "sslmode=require&sslmode=verify-full",
        "options=-csearch_path%3Dpublic",
        "target_session_attrs=read-write",
        "sslmode",
        "&",
        "sslmode=verify-full&",
        f"password={PASSWORD}",
    ],
)
def test_any_other_query_is_refused(query):
    refused(f"{URL}?{query}")


def test_the_clean_up_address_is_named_in_its_own_errors():
    message = refused(URL + "?sslmode=disable", name="CLEANUP_DATABASE_URL")
    assert "CLEANUP_DATABASE_URL" in message


def test_a_non_postgres_address_is_still_refused():
    refused(URL.replace("postgresql", "mysql", 1))


def test_production_accepts_verify_full():
    config = database_from_url(URL + "?sslmode=verify-full", production=True)
    assert config["OPTIONS"]["sslmode"] == "verify-full"


@pytest.mark.parametrize("name", ["DATABASE_URL", "CLEANUP_DATABASE_URL"])
@pytest.mark.parametrize("query", ["", "?sslmode=require"])
def test_production_refuses_less_than_verify_full(name, query):
    message = refused(URL + query, name=name, production=True)
    assert "verify-full" in message
