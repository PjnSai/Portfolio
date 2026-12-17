"""BUILD_MONTHLY_CAP lets one environment lower the monthly build cap, because
staging and the live site share one Cloudflare account's builds. It can never
raise it. The settings are loaded in a fresh interpreter, as at start-up.
"""

import os
import subprocess
import sys
from pathlib import Path

import pytest

from config import limits

API = Path(__file__).resolve().parent.parent
REFUSAL = (
    "django.core.exceptions.ImproperlyConfigured: BUILD_MONTHLY_CAP must be a "
    f"whole number from 1 to {limits.BUILD_MONTHLY_CAP}"
)


def load(value):
    """Load the settings with BUILD_MONTHLY_CAP set to value (None: unset)."""
    env = {
        key: setting
        for key, setting in os.environ.items()
        if key != "BUILD_MONTHLY_CAP" and not key.startswith(("K_", "DJANGO_SETTINGS"))
    }
    env.update(DJANGO_SECRET_KEY="x" * 50, AUDIT_CHAIN_KEY="y" * 32)
    if value is not None:
        env["BUILD_MONTHLY_CAP"] = value
    return subprocess.run(  # noqa: S603 - fixed interpreter and arguments.
        [
            sys.executable,
            "-c",
            "from config import settings; print(settings.BUILD_MONTHLY_CAP)",
        ],
        cwd=API,
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=60,
    )


def test_unset_keeps_the_approved_cap():
    result = load(None)

    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == str(limits.BUILD_MONTHLY_CAP) == "400"


@pytest.mark.parametrize("value", ["40", "1", "400"])
def test_an_environment_can_set_a_cap_up_to_the_approved_one(value):
    result = load(value)

    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == value


@pytest.mark.parametrize(
    "value",
    ["0", "-1", "-40", "401", "1000", "abc", "", " ", " 40", "40 ", "4.5", "4e1", "+40"]
    + ["٤٠"],  # 40 in Arabic-Indic digits, which int() would accept.
)
def test_anything_else_stops_start_up_without_echoing_the_value(value):
    result = load(value)

    assert result.returncode != 0
    assert result.stdout == ""
    assert result.stderr.strip().splitlines()[-1] == REFUSAL


def test_the_tests_run_with_the_approved_cap(settings):
    assert settings.BUILD_MONTHLY_CAP == limits.BUILD_MONTHLY_CAP
