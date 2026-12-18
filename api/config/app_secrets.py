"""Cloud Run passes every secret setting for one holder as one JSON object in
APP_SECRETS. It is unpacked into ordinary settings before any is read.

Errors end up in the logs, so they name the problem and, where it looks like a
setting name, the name: never a value or the raw text.
"""

import json
import os
import re
from collections.abc import MutableMapping

from django.core.exceptions import ImproperlyConfigured

SETTING = "APP_SECRETS"
NAMES = frozenset(
    {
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
)
SHOWABLE = re.compile(r"[A-Z][A-Z0-9_]{0,63}")


def shown(name: str) -> str:
    return name if SHOWABLE.fullmatch(name) else "a name that is not shown"


def refused(problem: str) -> ImproperlyConfigured:
    return ImproperlyConfigured(f"{SETTING} {problem}")


def no_repeats(pairs: list[tuple[str, object]]) -> dict:
    found = {}
    for name, value in pairs:
        if name in found:
            raise refused(f"has {shown(name)} twice")
        found[name] = value
    return found


def problems(values: dict, environ: MutableMapping[str, str]) -> list[str]:
    found = []
    for name, value in values.items():
        if name not in NAMES:
            found.append(f"{shown(name)} is not known")
        elif not isinstance(value, str):
            found.append(f"{name} is not text")
        elif not value:
            found.append(f"{name} is empty")
        elif name in environ:
            found.append(f"{name} is also set on its own")
    return found


def unpack(environ: MutableMapping[str, str] | None = None) -> None:
    environ = os.environ if environ is None else environ
    raw = environ.get(SETTING)
    if raw is None:
        return
    if not raw.strip():
        raise refused("is empty")
    try:
        values = json.loads(raw, object_pairs_hook=no_repeats)
    except ValueError:
        raise refused("is not valid JSON") from None
    if not isinstance(values, dict):
        raise refused("is not a JSON object")
    if not values:
        raise refused("is empty")
    if found := problems(values, environ):
        raise refused("is refused: " + "; ".join(found))
    for name, value in values.items():
        environ[name] = value
    del environ[SETTING]
