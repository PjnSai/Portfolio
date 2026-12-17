"""Cloud Run passes each holder's secret settings as one JSON object in
APP_SECRETS. The API unpacks it before any setting is read, and refuses to
start if it is anything but an object of known names with text values."""

import json
import os
import subprocess
import sys
from pathlib import Path
from unittest import mock

import pytest
from django.core.exceptions import ImproperlyConfigured

from config import app_secrets

API = Path(__file__).resolve().parent.parent
MARK = "Zq9-value-that-must-never-be-shown"


def good():
    return {
        "DJANGO_SECRET_KEY": MARK + "-key",
        "AUDIT_CHAIN_KEY": MARK + "-audit",
        "REDIS_URL": "rediss://u:" + MARK + "@redis.example.test:6379",
    }


def unpack(raw, **others):
    environ = {**others}
    if raw is not None:
        environ["APP_SECRETS"] = raw
    app_secrets.unpack(environ)
    return environ


def refused(raw, **others):
    with pytest.raises(ImproperlyConfigured) as caught:
        unpack(raw, **others)
    return str(caught.value)


def test_the_allowed_names_are_exactly_these():
    assert app_secrets.NAMES == {
        "DJANGO_SECRET_KEY",
        "AUDIT_CHAIN_KEY",
        "DATABASE_URL",
        "CLEANUP_DATABASE_URL",
        "REDIS_URL",
        "TURNSTILE_SECRET_KEY",
        "RESEND_API_KEY",
        "PAGES_DEPLOY_HOOK_URL",
        "CLOUDFLARE_PURGE_TOKEN",
    }


def test_absent_changes_nothing():
    environ = {"DJANGO_SECRET_KEY": "local", "REDIS_URL": "redis://127.0.0.1"}
    before = dict(environ)
    app_secrets.unpack(environ)
    assert environ == before


def test_each_value_becomes_its_own_setting_and_the_bundle_is_removed():
    values = good()
    environ = unpack(json.dumps(values), SITE_ORIGIN="https://portfolio.test")
    assert environ == {**values, "SITE_ORIGIN": "https://portfolio.test"}
    assert "APP_SECRETS" not in environ


def test_every_allowed_name_is_accepted():
    values = {name: MARK + name for name in app_secrets.NAMES}
    assert unpack(json.dumps(values)) == values


def test_the_real_environment_is_used_by_default():
    bundle = json.dumps({"RESEND_API_KEY": "re_test"})
    with mock.patch.dict(os.environ, {"APP_SECRETS": bundle}):
        os.environ.pop("RESEND_API_KEY", None)
        app_secrets.unpack()
        assert os.environ["RESEND_API_KEY"] == "re_test"
        assert "APP_SECRETS" not in os.environ


@pytest.mark.parametrize("raw", ["", "   ", "{}"])
def test_empty_is_refused(raw):
    assert "APP_SECRETS" in refused(raw)


@pytest.mark.parametrize("raw", ["{", "{'REDIS_URL': 'x'}", MARK, '{"A": "b",}'])
def test_text_that_is_not_json_is_refused(raw):
    assert "not valid JSON" in refused(raw)


@pytest.mark.parametrize("value", [[], ["a"], "text", 1, None, True])
def test_json_that_is_not_an_object_is_refused(value):
    assert "not a JSON object" in refused(json.dumps(value))


@pytest.mark.parametrize("value", [1, 1.5, None, True, [MARK], {"a": MARK}])
def test_a_value_that_is_not_text_is_refused(value):
    message = refused(json.dumps({"REDIS_URL": value}))
    assert "REDIS_URL" in message
    assert "not text" in message


def test_an_empty_value_is_refused():
    message = refused(json.dumps({"REDIS_URL": ""}))
    assert "REDIS_URL" in message
    assert "empty" in message


def test_a_name_given_twice_is_refused():
    raw = '{"REDIS_URL": "rediss://a", "REDIS_URL": "rediss://b"}'
    message = refused(raw)
    assert "REDIS_URL" in message
    assert "twice" in message


def test_an_unknown_name_is_refused_and_named():
    message = refused(json.dumps({**good(), "DJANGO_DEBUG": "1"}))
    assert "DJANGO_DEBUG" in message


@pytest.mark.parametrize(
    "name", ["redis_url", "rediss://u:p@host", "A" * 65, "1ABC", "A-B", "A B", ""]
)
def test_a_name_that_could_be_a_value_is_never_shown(name):
    message = refused(json.dumps({name: "x"}))
    assert "not known" in message
    if name:
        assert name not in message


def test_a_strange_name_given_twice_is_not_shown():
    message = refused('{"' + MARK + '": "a", "' + MARK + '": "b"}')
    assert "twice" in message
    assert MARK not in message


def test_a_name_also_set_on_its_own_is_refused():
    message = refused(json.dumps(good()), REDIS_URL="redis://127.0.0.1")
    assert "REDIS_URL" in message


def test_a_name_also_set_on_its_own_is_refused_even_when_empty():
    assert "REDIS_URL" in refused(json.dumps(good()), REDIS_URL="")


def test_a_refusal_changes_nothing():
    raw = json.dumps({**good(), "DJANGO_DEBUG": "1"})
    environ = {"APP_SECRETS": raw}
    with pytest.raises(ImproperlyConfigured):
        app_secrets.unpack(environ)
    assert environ == {"APP_SECRETS": raw}


REFUSALS = [
    (MARK, {}),
    ("{" + json.dumps(MARK), {}),
    (json.dumps([MARK]), {}),
    (json.dumps(MARK), {}),
    (json.dumps({"REDIS_URL": [MARK]}), {}),
    (json.dumps({"REDIS_URL": {"x": MARK}}), {}),
    (json.dumps({**good(), "REDIS_URL": ""}), {}),
    ('{"REDIS_URL": "' + MARK + '", "REDIS_URL": "' + MARK + '2"}', {}),
    (json.dumps({**good(), MARK: MARK}), {}),
    (json.dumps({**good(), "NOTICE_EMAIL_TO": MARK}), {}),
    (json.dumps(good()), {"REDIS_URL": MARK + "-own"}),
    (json.dumps(good()), {"DJANGO_SECRET_KEY": "", "AUDIT_CHAIN_KEY": ""}),
]


@pytest.mark.parametrize(("raw", "others"), REFUSALS)
def test_no_value_or_raw_json_appears_in_any_error(raw, others):
    message = refused(raw, **others)
    assert "APP_SECRETS" in message
    assert MARK not in message
    assert raw not in message
    for value in good().values():
        assert value not in message


def load_settings(**env):
    clean = {
        key: value
        for key, value in os.environ.items()
        if key not in app_secrets.NAMES
        and not key.startswith(("K_", "DJANGO_SETTINGS", "APP_SECRETS"))
    }
    clean.update(env)
    script = (
        "import os, config.settings as s; "
        "print(s.SECRET_KEY == os.environ['DJANGO_SECRET_KEY'], "
        "s.AUDIT_CHAIN_KEY == 'audit-" + MARK + "', "
        "'APP_SECRETS' in os.environ)"
    )
    return subprocess.run(  # noqa: S603 - fixed interpreter and arguments.
        [sys.executable, "-c", script],
        cwd=API,
        env=clean,
        capture_output=True,
        text=True,
        timeout=60,
    )


def test_settings_unpack_it_before_any_setting_is_read():
    secrets = {"DJANGO_SECRET_KEY": "k" * 50, "AUDIT_CHAIN_KEY": "audit-" + MARK}
    result = load_settings(APP_SECRETS=json.dumps(secrets))
    assert result.returncode == 0, result.stderr
    assert result.stdout.split() == ["True", "True", "False"]


def test_settings_refuse_to_start_on_a_bad_bundle_without_showing_it():
    secrets = {"DJANGO_SECRET_KEY": "k" * 50, "AUDIT_CHAIN_KEY": MARK}
    result = load_settings(
        APP_SECRETS=json.dumps(secrets), AUDIT_CHAIN_KEY="also-" + MARK
    )
    assert result.returncode != 0
    assert "ImproperlyConfigured" in result.stderr
    assert "AUDIT_CHAIN_KEY" in result.stderr
    assert MARK not in result.stderr
    assert MARK not in result.stdout
