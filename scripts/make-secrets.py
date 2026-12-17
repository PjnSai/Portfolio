"""Fill one environment's two secrets in Secret Manager.

    python3 scripts/make-secrets.py create staging
    python3 scripts/make-secrets.py update staging api REDIS_URL

docs/DEPLOY.md section 5 says when to run it and what to have ready. It runs in
Cloud Shell with Python 3.10 or newer, gcloud and psql, and needs nothing else.

Pasted values are asked for with hidden typing. Values reach gcloud and psql
only on their standard input or in psql's environment, never on a command line.
Nothing secret is printed or written to disk: only version numbers are shown,
and errors name the step, never a value.
"""

import argparse
import base64
import getpass
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import unicodedata
import warnings
from urllib.parse import quote, unquote, urlsplit

SECRET_IDS = {
    "staging": {"api": "api-staging", "cleanup": "cleanup-staging"},
    "live": {"api": "api-prod", "cleanup": "cleanup-prod"},
}
API_NAMES = (
    "DJANGO_SECRET_KEY",
    "AUDIT_CHAIN_KEY",
    "DATABASE_URL",
    "REDIS_URL",
    "TURNSTILE_SECRET_KEY",
    "RESEND_API_KEY",
    "PAGES_DEPLOY_HOOK_URL",
    "CLOUDFLARE_PURGE_TOKEN",
)
CLEANUP_NAMES = ("CLEANUP_DATABASE_URL", "AUDIT_CHAIN_KEY", "DJANGO_SECRET_KEY")
NAMES = {"api": API_NAMES, "cleanup": CLEANUP_NAMES}
# Each database address, its group role and its pair of logins. A password
# change moves to the other login of the pair, so the running service keeps
# the old one until the new version is deployed.
PAIRS = {
    "DATABASE_URL": ("app_rw", ("app_a", "app_b")),
    "CLEANUP_DATABASE_URL": ("migrator", ("migrator_a", "migrator_b")),
}
GROUP_OF = {login: group for group, pair in PAIRS.values() for login in pair}
OPTIONAL = {"CLOUDFLARE_PURGE_TOKEN"}

# Debian's bundle, as the API names it, so psql checks Neon's certificate the
# same way the API does.
CA_BUNDLE = "/etc/ssl/certs/ca-certificates.crt"
# The same patterns as core.deploy.HOOK and settings.TURNSTILE_DUMMY_SECRET in
# the API; a test keeps them equal.
HOOK = re.compile(
    r"https://api\.cloudflare\.com/client/v4/pages/webhooks/deploy_hooks/"
    r"[A-Za-z0-9-]{1,100}"
)
TURNSTILE_DUMMY = re.compile(r"[0-9]x0+AA")

SQL_NAME = re.compile(r"[a-z_][a-z0-9_]{0,62}")
SHOWABLE = re.compile(r"[A-Z][A-Z0-9_]{0,63}")
LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
HOST = re.compile(rf"{LABEL}(?:\.{LABEL})+")
B64 = r"[A-Za-z0-9+/]+={0,2}"
VERIFIER = re.compile(rf"SCRAM-SHA-256\$4096:{B64}\${B64}:{B64}")
ITERATIONS = 4096
VERSION = re.compile(r"/versions/([0-9]+)\s*")

# What a Postgres error code from the login step most likely means.
SQL_ERRORS = {
    "42704": "a group role is missing: run api/db/roles.sql first (section 3.4)",
    "42501": "the setup login is missing a right it needs",
    "P0001": (
        "a login already exists with more rights than it should have; drop it"
        " in the Neon SQL Editor and run this again"
    ),
}


class Stop(Exception):
    """A refusal or a failed step. The message never holds a value."""


def shown(name: str) -> str:
    return name if SHOWABLE.fullmatch(name) else "a name that is not shown"


# Checks on typed values. Each returns the value or raises Stop.


def plain(label: str, value: str) -> str:
    if not value:
        raise Stop(f"{label} is empty")
    if any(ch.isspace() or unicodedata.category(ch)[0] == "C" for ch in value):
        raise Stop(f"{label} has a space or a control character")
    return value


def check_host(value: str) -> str:
    host = plain("The Neon host", value).lower()
    if "://" in host:
        raise Stop("The Neon host must be the host name only, with no scheme")
    if "/" in host:
        raise Stop("The Neon host must be the host name only, with no path")
    if "-pooler" in host:
        raise Stop("The Neon host is the pooled one: use the direct host")
    if not HOST.fullmatch(host):
        raise Stop("The Neon host is not a host name")
    return host


def check_redis(value: str) -> str:
    plain("REDIS_URL", value)
    try:
        host = urlsplit(value).hostname
    except ValueError:
        host = None
    if not value.startswith("rediss://") or not host:
        raise Stop("REDIS_URL must start with rediss:// and name a host")
    return value


def check_turnstile(value: str) -> str:
    if TURNSTILE_DUMMY.fullmatch(plain("TURNSTILE_SECRET_KEY", value)):
        raise Stop("TURNSTILE_SECRET_KEY is a Cloudflare test key")
    return value


def check_resend(value: str) -> str:
    if not plain("RESEND_API_KEY", value).startswith("re_") or len(value) < 4:
        raise Stop("RESEND_API_KEY must be a Resend key, starting with re_")
    return value


def check_hook(value: str) -> str:
    if not HOOK.fullmatch(plain("PAGES_DEPLOY_HOOK_URL", value)):
        raise Stop("PAGES_DEPLOY_HOOK_URL must be a Cloudflare Pages deploy hook")
    return value


def check_purge_token(value: str) -> str:
    return plain("CLOUDFLARE_PURGE_TOKEN", value)


PASTED = {
    "REDIS_URL": check_redis,
    "TURNSTILE_SECRET_KEY": check_turnstile,
    "RESEND_API_KEY": check_resend,
    "PAGES_DEPLOY_HOOK_URL": check_hook,
    "CLOUDFLARE_PURGE_TOKEN": check_purge_token,
}


def check_sql_name(label: str, value: str) -> str:
    if not SQL_NAME.fullmatch(value):
        raise Stop(f"{label} must be lower-case letters, digits and _")
    return value


def ask(label: str) -> str:
    """Hidden typing. Refuses rather than echo when there is no terminal."""
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        try:
            return getpass.getpass(f"{label} (hidden): ")
        except getpass.GetPassWarning:
            raise Stop(
                "Hidden typing needs a terminal: run it in Cloud Shell"
            ) from None


def ask_setup_password(owner: str) -> str:
    return plain(f"The {owner} password", ask(f"Password of the setup login {owner}"))


# Random values and logins.


def random_key() -> str:
    return secrets.token_urlsafe(48)


def new_password() -> str:
    return secrets.token_urlsafe(32)


def scram_verifier(password: str, salt: bytes | None = None) -> str:
    """Postgres's stored form of a SCRAM-SHA-256 password, made here so the
    password itself never reaches the server."""
    salt = secrets.token_bytes(16) if salt is None else salt
    salted = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, ITERATIONS)
    client_key = hmac.new(salted, b"Client Key", hashlib.sha256).digest()
    stored_key = hashlib.sha256(client_key).digest()
    server_key = hmac.new(salted, b"Server Key", hashlib.sha256).digest()

    def b64(data: bytes) -> str:
        return base64.b64encode(data).decode("ascii")

    return f"SCRAM-SHA-256${ITERATIONS}:{b64(salt)}${b64(stored_key)}:{b64(server_key)}"


def login_statements(logins: list[tuple[str, str]]) -> str:
    """SQL that makes each login, or sets its password if it exists, and
    grants its group role. A login with any other right or role stops it.

    The attributes are set only when the login is made: Postgres lets only a
    superuser name SUPERUSER or NOSUPERUSER in ALTER ROLE, and Neon's setup
    login is not one."""
    parts = []
    for login, verifier in logins:
        group = GROUP_OF[login]
        if not VERIFIER.fullmatch(verifier):
            raise Stop("A password verifier was not in SCRAM form")
        parts.append(
            f"""DO $login$
BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = '{login}') THEN
        ALTER ROLE {login} WITH LOGIN PASSWORD '{verifier}';
    ELSE
        CREATE ROLE {login} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
            PASSWORD '{verifier}';
    END IF;
    IF EXISTS (
        SELECT FROM pg_roles
        WHERE rolname = '{login}'
          AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication
               OR rolbypassrls OR NOT rolinherit)
    ) OR EXISTS (
        SELECT FROM pg_auth_members a
        JOIN pg_roles m ON m.oid = a.roleid
        JOIN pg_roles r ON r.oid = a.member
        WHERE r.rolname = '{login}' AND m.rolname <> '{group}'
    ) THEN
        RAISE EXCEPTION 'login {login} has more rights than it should';
    END IF;
END
$login$;
GRANT {group} TO {login};
"""  # noqa: S608 - names from a fixed set, verifier checked above.
        )
    return "".join(parts)


def psql_script(logins: list[tuple[str, str]]) -> str:
    # Errors show only their code, never the statement or its context.
    return (
        "\\set VERBOSITY sqlstate\n"
        "\\set SHOW_CONTEXT never\n"
        "SET client_min_messages = warning;\n"
        "BEGIN;\n" + login_statements(logins) + "COMMIT;\n"
    )


def address(login: str, password: str, host: str, database: str) -> str:
    return (
        f"postgresql://{login}:{quote(password, safe='')}@{host}/"
        f"{quote(database, safe='')}?sslmode=verify-full"
    )


# Child processes.


def program(name: str) -> str:
    path = shutil.which(name)
    if not path:
        raise Stop(f"{name} was not found (docs/DEPLOY.md section 5.3)")
    return path


def gcloud_detail(stderr: str) -> str:
    # gcloud gets values only on stdin, so its messages hold none.
    return " ".join(stderr.split())[:500]


def psql_detail(stderr: str) -> str:
    codes = re.findall(r"ERROR:\s+([0-9A-Z]{5})\b", stderr)
    if codes:
        return SQL_ERRORS.get(codes[0], f"Postgres error code {codes[0]}")
    if "password authentication failed" in stderr:
        return "Neon refused the setup login or its password"
    if "certificate" in stderr:
        return "Neon's certificate could not be checked"
    return "psql could not connect: check the host, and that the project exists"


def child(step, argv, stdin="", env=None, detail=gcloud_detail):
    try:
        result = subprocess.run(  # noqa: S603 - fixed programs and arguments.
            argv,
            input=stdin,
            env=env,
            capture_output=True,
            text=True,
            check=False,
            timeout=180,
        )
    except (OSError, subprocess.TimeoutExpired):
        raise Stop(f"{step} failed: the command did not run or took too long") from None
    if result.returncode != 0:
        raise Stop(f"{step} failed: {detail(result.stderr or '')}")
    return result.stdout


class Database:
    """Neon, reached as the setup login with a full certificate check."""

    def __init__(self, host: str, name: str, owner: str, password: str):
        self.host, self.name, self.owner, self.password = host, name, owner, password

    def make_logins(self, logins: list[tuple[str, str]]) -> None:
        env = {key: value for key, value in os.environ.items() if key[:2] != "PG"}
        env.update(
            PGHOST=self.host,
            PGDATABASE=self.name,
            PGUSER=self.owner,
            PGPASSWORD=self.password,
            PGSSLMODE="verify-full",
            PGSSLROOTCERT=CA_BUNDLE,
            PGCONNECT_TIMEOUT="30",
        )
        made = [(login, scram_verifier(password)) for login, password in logins]
        child(
            "Making the database logins",
            [program("psql"), "-X", "-q", "-v", "ON_ERROR_STOP=1"],
            stdin=psql_script(made),
            env=env,
            detail=psql_detail,
        )


def enabled_versions(secret_id: str) -> bool:
    out = child(
        f"Checking {secret_id} for versions",
        [
            program("gcloud"),
            "secrets",
            "versions",
            "list",
            secret_id,
            "--filter=state:enabled",
            "--format=value(name)",
        ],
    )
    return bool(out.strip())


def no_repeats(pairs):
    found = {}
    for name, value in pairs:
        if name in found:
            raise Stop(f"The stored secret has {shown(name)} twice")
        found[name] = value
    return found


def read_current(secret_id: str, holder: str) -> dict:
    text = child(
        f"Reading {secret_id}",
        [
            program("gcloud"),
            "secrets",
            "versions",
            "access",
            "latest",
            f"--secret={secret_id}",
        ],
    )
    try:
        values = json.loads(text, object_pairs_hook=no_repeats)
    except ValueError:
        raise Stop(f"{secret_id} does not hold valid JSON") from None
    if not isinstance(values, dict):
        raise Stop(f"{secret_id} does not hold a JSON object")
    for name, value in values.items():
        if name not in NAMES[holder]:
            raise Stop(f"{secret_id} holds {shown(name)}, which it should not")
        if not isinstance(value, str) or not value:
            raise Stop(f"{secret_id} holds {name} with no text")
    return values


def upload(secret_id: str, values: dict) -> str:
    out = child(
        f"Uploading {secret_id}",
        [
            program("gcloud"),
            "secrets",
            "versions",
            "add",
            secret_id,
            "--data-file=-",
            "--format=value(name)",
        ],
        stdin=json.dumps(values, separators=(",", ":")),
    )
    found = VERSION.search(out)
    if not found:
        raise Stop(
            f"Uploading {secret_id} gave no version number: check"
            f" gcloud secrets versions list {secret_id}"
        )
    return found.group(1)


def ordered(values: dict, holder: str) -> dict:
    return {name: values[name] for name in NAMES[holder] if name in values}


# Commands.


def create(environment: str, owner: str, database: str) -> None:
    ids = SECRET_IDS[environment]
    check_sql_name("--owner", owner)
    check_sql_name("--database", database)
    program("gcloud")
    program("psql")

    host = check_host(ask("Neon direct host"))
    db = Database(host, database, owner, ask_setup_password(owner))
    pasted = {}
    for name, check in PASTED.items():
        value = ask(name + (" (blank to leave it out)" if name in OPTIONAL else ""))
        if value or name not in OPTIONAL:
            pasted[name] = check(value)

    for secret_id in ids.values():
        if enabled_versions(secret_id):
            raise Stop(
                f"{secret_id} already has an enabled version. create never"
                " replaces one, so the AUDIT_CHAIN_KEY is kept: use update"
            )

    audit_key = random_key()
    app_password, migrator_password = new_password(), new_password()
    db.make_logins([("app_a", app_password), ("migrator_a", migrator_password)])
    print("Database logins app_a and migrator_a are ready.")

    api = {
        "DJANGO_SECRET_KEY": random_key(),
        "AUDIT_CHAIN_KEY": audit_key,
        "DATABASE_URL": address("app_a", app_password, host, database),
        **pasted,
    }
    cleanup = {
        "CLEANUP_DATABASE_URL": address(
            "migrator_a", migrator_password, host, database
        ),
        "AUDIT_CHAIN_KEY": audit_key,
        "DJANGO_SECRET_KEY": random_key(),
    }
    api_version = upload(ids["api"], ordered(api, "api"))
    print(f"{ids['api']}: version {api_version}")
    try:
        cleanup_version = upload(ids["cleanup"], ordered(cleanup, "cleanup"))
    except Stop as stop:
        raise Stop(
            f"{stop}. {ids['api']} already has version {api_version}: destroy it"
            f" (gcloud secrets versions destroy {api_version}"
            f" --secret={ids['api']}) and run create again"
        ) from None
    print(f"{ids['cleanup']}: version {cleanup_version}")
    print(
        'Write down both numbers: the deploy uses these exact versions, never "latest".'
    )


def update(environment: str, holder: str, names: list[str], owner: str) -> None:
    secret_id = SECRET_IDS[environment][holder]
    check_sql_name("--owner", owner)
    if len(set(names)) != len(names):
        raise Stop("A name is given twice")
    for name in names:
        if name == "AUDIT_CHAIN_KEY":
            raise Stop(
                "AUDIT_CHAIN_KEY never changes: a new key would fail the whole"
                " audit chain's check"
            )
        if name not in NAMES[holder]:
            raise Stop(f"{shown(name)} is not in the {holder} secret")
    addresses = [name for name in names if name in PAIRS]
    program("gcloud")
    if addresses:
        program("psql")

    new = {}
    setup_password = ask_setup_password(owner) if addresses else ""
    for name in names:
        if name == "DJANGO_SECRET_KEY":
            new[name] = random_key()
        elif name in PASTED:
            new[name] = PASTED[name](ask(name))

    current = read_current(secret_id, holder)
    swaps = []
    for name in addresses:
        group, pair = PAIRS[name]
        if name not in current:
            raise Stop(f"{secret_id} has no {name} to take the host from")
        parts = urlsplit(current[name])
        old = parts.username
        if old not in pair:
            raise Stop(f"The login in {name} is not {pair[0]} or {pair[1]}")
        login = pair[1] if old == pair[0] else pair[0]
        host = check_host(parts.hostname or "")
        database = check_sql_name("The database name", unquote(parts.path[1:]))
        password = new_password()
        Database(host, database, owner, setup_password).make_logins([(login, password)])
        new[name] = address(login, password, host, database)
        swaps.append((old, login))

    version = upload(secret_id, ordered({**current, **new}, holder))
    print(f"{secret_id}: version {version}")
    print(
        "Nothing changes until a deploy uses this number. Once it is deployed"
        " and proven, destroy the old version:\n"
        f"  gcloud secrets versions destroy <OLD_NUMBER> --secret={secret_id}"
    )
    for old, login in swaps:
        print(
            f"The new version uses the login {login}. Once it is proven, drop"
            f" {old} in the Neon SQL Editor:\n  DROP ROLE {old};"
        )


def parser() -> argparse.ArgumentParser:
    top = argparse.ArgumentParser(
        prog="make-secrets.py",
        description="Fill the API and clean-up secrets in Secret Manager.",
    )
    commands = top.add_subparsers(dest="command", required=True)
    made = commands.add_parser("create", help="first fill of both secrets")
    made.add_argument("environment", choices=sorted(SECRET_IDS))
    made.add_argument("--owner", default="portfolio_owner")
    made.add_argument("--database", default="portfolio")
    changed = commands.add_parser("update", help="change values in one secret")
    changed.add_argument("environment", choices=sorted(SECRET_IDS))
    changed.add_argument("holder", choices=sorted(NAMES))
    changed.add_argument("names", nargs="+", metavar="NAME")
    changed.add_argument("--owner", default="portfolio_owner")
    return top


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    try:
        if args.command == "create":
            create(args.environment, args.owner, args.database)
        else:
            update(args.environment, args.holder, args.names, args.owner)
    except Stop as stop:
        print(f"make-secrets: {stop}", file=sys.stderr)
        return 1
    except (KeyboardInterrupt, EOFError):
        print("make-secrets: stopped", file=sys.stderr)
        return 1
    except Exception as error:  # Its message could hold a value.
        print(f"make-secrets: stopped by {type(error).__name__}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
