"""scripts/make-secrets.py fills each environment's two secrets. It runs in
Cloud Shell, so here gcloud and psql are replaced by a fake that records what
the script sends them. The login SQL, and the scrambled form Postgres keeps of a
plain password sent in it, are checked against the test database."""

import ast
import base64
import hashlib
import hmac
import importlib.util
import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

import psycopg
import pytest
from django.db import DatabaseError, connection, transaction

from config import settings as api_settings
from core import deploy

ROOT = Path(__file__).resolve().parent.parent.parent
SCRIPT = ROOT / "scripts" / "make-secrets.py"
ROLES_SQL = ROOT / "api" / "db" / "roles.sql"


def load():
    spec = importlib.util.spec_from_file_location("make_secrets", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ms = load()

HOST = "ep-quiet-sun-a1b2c3d4.us-east-1.aws.neon.tech"
OWNER_PASSWORD = "Owner-pw-9aZ"  # noqa: S105 - not a real password.
PASTED = {
    "REDIS_URL": "rediss://default:Redis-pw-7q@pretty-fox.upstash.io:6379",
    "TURNSTILE_SECRET_KEY": "0x4AAAAAAA-real-secret-Tq",
    "RESEND_API_KEY": "re_Resend9key",
    "PAGES_DEPLOY_HOOK_URL": (
        "https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/abc-123"
    ),
}
PURGE = "Purge-token-5x"
API_KEYS = {
    "DJANGO_SECRET_KEY",
    "AUDIT_CHAIN_KEY",
    "DATABASE_URL",
    "REDIS_URL",
    "TURNSTILE_SECRET_KEY",
    "RESEND_API_KEY",
    "PAGES_DEPLOY_HOOK_URL",
}
CLEANUP_KEYS = {"CLEANUP_DATABASE_URL", "AUDIT_CHAIN_KEY", "DJANGO_SECRET_KEY"}
PSQL_ARGV = ["/usr/bin/psql", "-X", "-q", "-v", "ON_ERROR_STOP=1"]


def done(argv, stdout="", returncode=0, stderr=""):
    return subprocess.CompletedProcess(argv, returncode, stdout, stderr)


class Fake:
    """gcloud and psql as the script sees them."""

    def __init__(self, enabled=None, current=None):
        self.calls = []
        self.enabled = enabled or {}
        self.current = current or {}
        self.uploaded = {}
        self.psql = []
        self.version = 6
        self.fail = None

    def __call__(self, argv, **kwargs):
        argv = list(argv)
        self.calls.append((argv, kwargs))
        program = Path(argv[0]).name
        if self.fail and self.fail[0] == program:
            return done(argv, returncode=1, stderr=self.fail[1])
        if program == "psql":
            self.psql.append(kwargs)
            return done(argv)
        assert program == "gcloud"
        rest = argv[1:]
        if rest[:3] == ["secrets", "versions", "list"]:
            return done(argv, "\n".join(self.enabled.get(rest[3], [])) + "\n")
        if rest[:4] == ["secrets", "versions", "access", "latest"]:
            return done(argv, self.current[rest[4].removeprefix("--secret=")])
        if rest[:3] == ["secrets", "versions", "add"]:
            self.uploaded[rest[3]] = kwargs["input"]
            self.version += 1
            name = f"projects/123/secrets/{rest[3]}/versions/{self.version}"
            return done(argv, name + "\n")
        raise AssertionError(f"unexpected gcloud call {rest[:3]}")

    def programs(self):
        return [Path(argv[0]).name for argv, _ in self.calls]

    def json(self, secret_id):
        return json.loads(self.uploaded[secret_id])


@pytest.fixture
def fake(monkeypatch):
    runner = Fake()
    monkeypatch.setattr(ms.subprocess, "run", runner)
    monkeypatch.setattr(ms.shutil, "which", lambda name: f"/usr/bin/{name}")
    return runner


@pytest.fixture
def answers(monkeypatch):
    """Hidden answers by the start of the prompt; records every prompt."""
    given = {
        "Neon direct host": HOST,
        "Password of the setup login": OWNER_PASSWORD,
        **PASTED,
        "CLOUDFLARE_PURGE_TOKEN": "",
    }
    asked = []

    def getpass(prompt=""):
        asked.append(prompt)
        for start, value in given.items():
            if prompt.startswith(start):
                return value
        raise AssertionError(f"unexpected prompt {prompt!r}")

    monkeypatch.setattr(ms.getpass, "getpass", getpass)
    given["asked"] = asked
    return given


def run(*argv):
    try:
        return ms.main(list(argv))
    except SystemExit as stop:
        return stop.code


def login_of(url):
    parts = urlsplit(url)
    return parts.username, unquote(parts.password)


def passwords_in(text):
    """Each login's password in the SQL sent to psql. The ALTER ROLE and the
    CREATE ROLE of one login must carry the same one."""
    found = re.findall(
        r"(ALTER|CREATE) ROLE (\w+) WITH LOGIN\b[^;]*?PASSWORD '([^']*)';", text
    )
    passwords = {}
    for _, login, password in found:
        assert passwords.setdefault(login, password) == password
    assert sorted((login, kind) for kind, login, _ in found) == [
        (login, kind) for login in sorted(passwords) for kind in ("ALTER", "CREATE")
    ]
    return passwords


def scram_holds(stored, password):
    """Whether Postgres's stored SCRAM-SHA-256 form (RFC 5802) is of this
    password, worked out the way the server checks a login."""
    method, rest = stored.split("$", 1)
    count_salt, keys = rest.split("$")
    count, salt = count_salt.split(":")
    stored_key, server_key = (base64.b64decode(key) for key in keys.split(":"))
    salted = hashlib.pbkdf2_hmac(
        "sha256", password.encode(), base64.b64decode(salt), int(count)
    )
    client_key = hmac.new(salted, b"Client Key", "sha256").digest()
    return (
        method == "SCRAM-SHA-256"
        and hashlib.sha256(client_key).digest() == stored_key
        and hmac.new(salted, b"Server Key", "sha256").digest() == server_key
    )


# The script and the API agree.


def test_the_hook_pattern_is_the_apis_own():
    assert ms.HOOK.pattern == deploy.HOOK.pattern


def test_the_turnstile_test_key_rule_is_the_apis_own():
    assert ms.TURNSTILE_DUMMY.pattern == api_settings.TURNSTILE_DUMMY_SECRET.pattern


def test_the_names_are_the_ones_the_api_accepts():
    from config import app_secrets

    assert set(ms.API_NAMES) | set(ms.CLEANUP_NAMES) <= app_secrets.NAMES
    assert set(ms.API_NAMES) == API_KEYS | {"CLOUDFLARE_PURGE_TOKEN"}
    assert set(ms.CLEANUP_NAMES) == CLEANUP_KEYS


def test_the_certificate_file_is_the_apis_own():
    assert ms.CA_BUNDLE == api_settings.CA_BUNDLE


def test_the_script_uses_the_standard_library_only():
    tree = ast.parse(SCRIPT.read_text(encoding="utf-8"))
    modules = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            modules |= {alias.name.split(".")[0] for alias in node.names}
        elif isinstance(node, ast.ImportFrom):
            modules.add(node.module.split(".")[0])
    assert modules <= sys.stdlib_module_names


# Passwords: one shape, sent plain, kept scrambled by Postgres.


def test_new_passwords_always_have_the_shape_the_login_sql_takes():
    assert ms.PASSWORD.pattern == r"[A-Za-z0-9_-]{43}"
    made = {ms.new_password() for _ in range(2000)}
    assert len(made) == 2000
    for password in made:
        assert ms.PASSWORD.fullmatch(password)


SCRAM_LIKE = "SCRAM-SHA-256$4096:" + "A" * 22 + "==$" + "B" * 43 + "=:" + "C" * 43 + "="


@pytest.mark.parametrize(
    "password",
    [
        "a" * 21 + "'" + "a" * 21,
        "a" * 21 + " " + "a" * 21,
        "a" * 21 + "\\" + "a" * 21,
        "a" * 21 + "$" + "a" * 21,
        "a" * 21 + "\u00e9" + "a" * 21,
        "a" * 42 + "\n",
        "a" * 42,
        "a" * 44,
        "",
        SCRAM_LIKE,
    ],
)
def test_the_login_sql_refuses_a_password_of_any_other_shape(password):
    good = ms.new_password()
    for logins in [[("app_a", password)], [("app_a", good), ("migrator_a", password)]]:
        with pytest.raises(ms.Stop) as refused:
            ms.login_statements(logins)
        message = str(refused.value)
        assert good not in message
        assert not password or password not in message


def connect(db, **overrides):
    params = {
        "host": db["HOST"] or "127.0.0.1",
        "port": db["PORT"] or 5432,
        "dbname": db["NAME"],
        "user": db["USER"],
        "password": db["PASSWORD"],
        "connect_timeout": 10,
    }
    return psycopg.connect(**{**params, **overrides}, autocommit=True)


@pytest.mark.django_db
def test_postgres_keeps_the_plain_password_scrambled_and_lets_in_only_it(
    no_login_roles,
):
    """The login SQL runs committed, so the login can then sign in."""
    db = connection.settings_dict
    password, wrong = ms.new_password(), ms.new_password()
    admin = connect(db)
    found = "SELECT FROM pg_roles WHERE rolname = 'app_rw'"
    made_group = admin.execute(found).fetchone() is None
    try:
        if made_group:
            admin.execute("CREATE ROLE app_rw NOLOGIN")
        admin.execute(ms.login_statements([("app_a", password)]))
        stored = admin.execute(
            "SELECT rolpassword FROM pg_authid WHERE rolname = 'app_a'"
        ).fetchone()[0]
        assert stored.startswith("SCRAM-SHA-256$")
        assert password not in stored
        assert scram_holds(stored, password)
        assert not scram_holds(stored, wrong)
        with connect(db, user="app_a", password=password) as signed_in:
            assert signed_in.execute("SELECT current_user").fetchone() == ("app_a",)
        for refused in [wrong, password + "x", password[:-1]]:
            with pytest.raises(psycopg.OperationalError):
                connect(db, user="app_a", password=refused).close()
    finally:
        admin.execute("DROP ROLE IF EXISTS app_a")
        if made_group:
            admin.execute("DROP ROLE IF EXISTS app_rw")
        admin.close()


def role_row(cursor, name):
    cursor.execute(
        "SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolinherit,"
        " rolpassword FROM pg_authid WHERE rolname = %s",
        [name],
    )
    return cursor.fetchone()


def groups_of(cursor, name):
    cursor.execute(
        "SELECT m.rolname FROM pg_auth_members a"
        " JOIN pg_roles m ON m.oid = a.roleid JOIN pg_roles r ON r.oid = a.member"
        " WHERE r.rolname = %s",
        [name],
    )
    return {row[0] for row in cursor.fetchall()}


@pytest.fixture
def no_login_roles():
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT count(*) FROM pg_roles WHERE rolname = ANY(%s)",
            [list(ms.GROUP_OF)],
        )
        if cursor.fetchone()[0]:
            pytest.skip("this database server already has the deploy logins")


@pytest.mark.django_db
def test_the_login_sql_makes_then_resets_a_login_as_a_setup_login(no_login_roles):
    """Neon's setup login has CREATEROLE but is not a superuser."""
    first, second = ms.new_password(), ms.new_password()
    with connection.cursor() as cursor:
        cursor.execute(ROLES_SQL.read_text())
        cursor.execute("CREATE ROLE setup_check CREATEROLE CREATEDB")
        cursor.execute("GRANT app_rw, migrator TO setup_check WITH ADMIN OPTION")
        cursor.execute("SET ROLE setup_check")
        try:
            logins = [("app_a", first), ("migrator_b", first)]
            cursor.execute(ms.login_statements(logins))
            cursor.execute(ms.login_statements([("app_a", second)]))
        finally:
            cursor.execute("RESET ROLE")
        app_row = role_row(cursor, "app_a")
        migrator_row = role_row(cursor, "migrator_b")
        assert app_row[:5] == (True, False, False, False, True)
        assert migrator_row[:5] == (True, False, False, False, True)
        assert scram_holds(app_row[5], second)
        assert not scram_holds(app_row[5], first)
        assert scram_holds(migrator_row[5], first)
        assert groups_of(cursor, "app_a") == {"app_rw"}
        assert groups_of(cursor, "migrator_b") == {"migrator"}


@pytest.mark.django_db
@pytest.mark.parametrize(
    "extra",
    [
        "ALTER ROLE app_a CREATEDB",
        "ALTER ROLE app_a NOINHERIT",
        "GRANT migrator TO app_a",
    ],
)
def test_the_login_sql_stops_on_a_login_with_more_rights(no_login_roles, extra):
    with connection.cursor() as cursor:
        cursor.execute(ROLES_SQL.read_text())
        cursor.execute(ms.login_statements([("app_a", ms.new_password())]))
        cursor.execute(extra)
        with pytest.raises(DatabaseError), transaction.atomic():
            cursor.execute(ms.login_statements([("app_a", ms.new_password())]))


def test_the_login_sql_takes_only_the_fixed_logins():
    with pytest.raises(KeyError):
        ms.login_statements([("portfolio_owner", ms.new_password())])
    with pytest.raises(ms.Stop):
        ms.login_statements([("app_a", "plain password")])


# create


def test_create_fills_both_secrets(fake, answers, capsys):
    assert run("create", "staging") == 0
    assert set(fake.uploaded) == {"api-staging", "cleanup-staging"}
    api = fake.json("api-staging")
    cleanup = fake.json("cleanup-staging")
    assert set(api) == API_KEYS
    assert set(cleanup) == CLEANUP_KEYS
    for name, value in PASTED.items():
        assert api[name] == value
    assert api["AUDIT_CHAIN_KEY"] == cleanup["AUDIT_CHAIN_KEY"]
    assert api["DJANGO_SECRET_KEY"] != cleanup["DJANGO_SECRET_KEY"]
    for key in [api["AUDIT_CHAIN_KEY"], api["DJANGO_SECRET_KEY"]]:
        assert len(key) >= 50
    assert len(cleanup["DJANGO_SECRET_KEY"]) >= 50
    out = capsys.readouterr().out
    assert "api-staging: version 7" in out
    assert "cleanup-staging: version 8" in out
    assert "latest" in out


def test_create_builds_verify_full_addresses_for_the_a_logins(fake, answers):
    assert run("create", "staging") == 0
    api_url = fake.json("api-staging")["DATABASE_URL"]
    cleanup_url = fake.json("cleanup-staging")["CLEANUP_DATABASE_URL"]
    for url, login in [(api_url, "app_a"), (cleanup_url, "migrator_a")]:
        parts = urlsplit(url)
        assert parts.scheme == "postgresql"
        assert parts.username == login
        assert parts.hostname == HOST
        assert parts.path == "/portfolio"
        assert parts.query == "sslmode=verify-full"
        assert len(unquote(parts.password)) >= 40
    assert login_of(api_url)[1] != login_of(cleanup_url)[1]
    for url, name in [(api_url, "DATABASE_URL"), (cleanup_url, "CLEANUP_DATABASE_URL")]:
        options = api_settings.database_from_url(url, name, production=True)
        assert options["OPTIONS"]["sslmode"] == "verify-full"


def test_create_makes_the_logins_with_the_address_passwords_over_psql(fake, answers):
    assert run("create", "staging") == 0
    [call] = fake.psql
    env = call["env"]
    assert env["PGHOST"] == HOST
    assert env["PGDATABASE"] == "portfolio"
    assert env["PGUSER"] == "portfolio_owner"
    assert env["PGPASSWORD"] == OWNER_PASSWORD
    assert env["PGSSLMODE"] == "verify-full"
    assert env["PGSSLROOTCERT"] == "/etc/ssl/certs/ca-certificates.crt"
    psql_argv = [argv for argv, _ in fake.calls if argv[0].endswith("psql")]
    assert psql_argv == [PSQL_ARGV]
    text = call["input"]
    assert "GRANT app_rw TO app_a;" in text
    assert "GRANT migrator TO migrator_a;" in text
    api_login = login_of(fake.json("api-staging")["DATABASE_URL"])
    cleanup_login = login_of(fake.json("cleanup-staging")["CLEANUP_DATABASE_URL"])
    assert passwords_in(text) == dict([api_login, cleanup_login])
    assert api_login[0] == "app_a"
    assert cleanup_login[0] == "migrator_a"
    for _, password in [api_login, cleanup_login]:
        assert ms.PASSWORD.fullmatch(password)
    assert OWNER_PASSWORD not in text


def test_create_runs_the_steps_in_order(fake, answers):
    assert run("create", "staging") == 0
    steps = [(Path(argv[0]).name, *argv[1:4]) for argv, _ in fake.calls]
    assert steps == [
        ("gcloud", "secrets", "versions", "list"),
        ("gcloud", "secrets", "versions", "list"),
        ("psql", "-X", "-q", "-v"),
        ("gcloud", "secrets", "versions", "add"),
        ("gcloud", "secrets", "versions", "add"),
    ]
    lists = [argv for argv, _ in fake.calls if argv[3:4] == ["list"]]
    assert lists[0][4:] == [
        "api-staging",
        "--filter=state:enabled",
        "--format=value(name)",
    ]
    adds = [argv for argv, _ in fake.calls if argv[3:4] == ["add"]]
    assert [argv[4:6] for argv in adds] == [
        ["api-staging", "--data-file=-"],
        ["cleanup-staging", "--data-file=-"],
    ]


def test_create_for_the_live_site_uses_the_prod_secrets(fake, answers):
    assert run("create", "live") == 0
    assert set(fake.uploaded) == {"api-prod", "cleanup-prod"}


def test_create_takes_the_purge_token_when_given(fake, answers):
    answers["CLOUDFLARE_PURGE_TOKEN"] = PURGE
    assert run("create", "live") == 0
    assert fake.json("api-prod")["CLOUDFLARE_PURGE_TOKEN"] == PURGE
    assert "CLOUDFLARE_PURGE_TOKEN" not in fake.json("cleanup-prod")


def test_create_takes_another_setup_login_and_database(fake, answers):
    assert (
        run("create", "staging", "--owner", "neondb_owner", "--database", "neondb") == 0
    )
    assert fake.psql[0]["env"]["PGUSER"] == "neondb_owner"
    assert fake.psql[0]["env"]["PGDATABASE"] == "neondb"
    assert urlsplit(fake.json("api-staging")["DATABASE_URL"]).path == "/neondb"


def test_create_drops_inherited_postgres_settings_from_psql(fake, answers, monkeypatch):
    monkeypatch.setenv("PGSERVICE", "elsewhere")
    monkeypatch.setenv("PGPASSFILE", "/tmp/pass")  # noqa: S108 - a name only.
    assert run("create", "staging") == 0
    env = fake.psql[0]["env"]
    assert "PGSERVICE" not in env
    assert "PGPASSFILE" not in env


@pytest.mark.parametrize("secret_id", ["api-staging", "cleanup-staging"])
def test_create_refuses_when_a_secret_has_a_version(fake, answers, capsys, secret_id):
    fake.enabled[secret_id] = [f"projects/123/secrets/{secret_id}/versions/1"]
    assert run("create", "staging") != 0
    assert "psql" not in fake.programs()
    assert fake.uploaded == {}
    assert secret_id in capsys.readouterr().err


def every_secret(fake, answers):
    found = [OWNER_PASSWORD, PURGE, *PASTED.values()]
    for text in fake.uploaded.values():
        for name, value in json.loads(text).items():
            found.append(value)
            if name.endswith("DATABASE_URL"):
                found.append(login_of(value)[1])
    for call in fake.psql:
        found += passwords_in(call["input"]).values()
    return found


def test_no_secret_reaches_a_command_line_or_the_screen(fake, answers, capsys):
    answers["CLOUDFLARE_PURGE_TOKEN"] = PURGE
    assert run("create", "staging") == 0
    out, err = capsys.readouterr()
    found = every_secret(fake, answers)
    assert len(found) > 15
    for argv, kwargs in fake.calls:
        for value in found:
            assert all(value not in part for part in argv)
        if Path(argv[0]).name == "gcloud":
            assert kwargs.get("env") is None
    for value in found:
        assert value not in out
        assert value not in err
    for prompt in answers["asked"]:
        assert all(value not in prompt for value in found)


def test_psql_gets_the_setup_password_only_in_its_environment(fake, answers):
    assert run("create", "staging") == 0
    for argv, kwargs in fake.calls:
        env = kwargs.get("env") or {}
        if Path(argv[0]).name == "psql":
            assert env["PGPASSWORD"] == OWNER_PASSWORD
            assert OWNER_PASSWORD not in kwargs["input"]
        else:
            assert OWNER_PASSWORD not in (kwargs.get("input") or "")
        others = {key: value for key, value in env.items() if key != "PGPASSWORD"}
        assert OWNER_PASSWORD not in json.dumps(others)


def test_create_writes_no_file(fake, answers, monkeypatch):
    import builtins

    def refuse(*args, **kwargs):
        raise AssertionError("a file was opened")

    monkeypatch.setattr(builtins, "open", refuse)
    assert run("create", "staging") == 0


BAD = [
    ("Neon direct host", "postgresql://" + HOST),
    ("Neon direct host", HOST + "/portfolio"),
    ("Neon direct host", HOST.replace(".us-east-1", "-pooler.us-east-1")),
    ("Neon direct host", HOST + ":5432"),
    ("Neon direct host", "user@" + HOST),
    ("Neon direct host", ""),
    ("Password of the setup login", ""),
    ("Password of the setup login", "pass word"),
    ("REDIS_URL", "redis://default:Redis-pw-7q@pretty-fox.upstash.io:6379"),
    ("REDIS_URL", "rediss://"),
    ("REDIS_URL", "rediss://:Redis-pw-7q@"),
    ("REDIS_URL", "https://pretty-fox.upstash.io"),
    ("REDIS_URL", PASTED["REDIS_URL"] + "\t"),
    ("REDIS_URL", " " + PASTED["REDIS_URL"]),
    ("TURNSTILE_SECRET_KEY", "1x0000000000000000000000000000000AA"),
    ("TURNSTILE_SECRET_KEY", "2x0000000000000000000000000000000AA"),
    ("TURNSTILE_SECRET_KEY", "3x0000000000000000000000000000000AA"),
    ("TURNSTILE_SECRET_KEY", ""),
    ("RESEND_API_KEY", "rk_Resend9key"),
    ("RESEND_API_KEY", "re_"),
    ("RESEND_API_KEY", "re_Resend​key"),
    ("PAGES_DEPLOY_HOOK_URL", "https://example.com/deploy_hooks/abc"),
    ("PAGES_DEPLOY_HOOK_URL", PASTED["PAGES_DEPLOY_HOOK_URL"] + "/x"),
    ("PAGES_DEPLOY_HOOK_URL", "http" + PASTED["PAGES_DEPLOY_HOOK_URL"][5:]),
    ("CLOUDFLARE_PURGE_TOKEN", "Purge\x07token"),
    ("CLOUDFLARE_PURGE_TOKEN", "Purge token"),
]


@pytest.mark.parametrize(("prompt", "value"), BAD)
def test_each_bad_value_is_refused_before_anything_runs(
    fake, answers, capsys, prompt, value
):
    answers[prompt] = value
    assert run("create", "staging") != 0
    assert fake.calls == []
    out, err = capsys.readouterr()
    assert err
    if len(value) > 10:
        assert value.strip() not in out + err


@pytest.mark.parametrize(
    "flags",
    [
        ["--owner", "Portfolio-Owner"],
        ["--owner", "x; DROP ROLE app_rw"],
        ["--database", "portfolio?sslmode=disable"],
        ["--database", ""],
    ],
)
def test_bad_flags_are_refused_before_anything_runs(fake, answers, flags):
    assert run("create", "staging", *flags) != 0
    assert fake.calls == []


@pytest.mark.parametrize(
    "argv",
    [
        [],
        ["create"],
        ["create", "prod"],
        ["update", "staging"],
        ["update", "staging", "web", "REDIS_URL"],
    ],
)
def test_bad_commands_are_refused(fake, answers, argv):
    assert run(*argv) != 0
    assert fake.calls == []


def test_a_missing_program_is_named_before_anything_runs(
    fake, answers, monkeypatch, capsys
):
    monkeypatch.setattr(ms.shutil, "which", lambda name: None)
    assert run("create", "staging") != 0
    assert fake.calls == []
    assert answers["asked"] == []
    assert "gcloud" in capsys.readouterr().err


def test_a_failed_login_step_uploads_nothing(fake, answers, capsys):
    fake.fail = ("psql", "psql:<stdin>:7: ERROR:  42704\n")
    assert run("create", "staging") != 0
    assert fake.uploaded == {}
    err = capsys.readouterr().err
    assert "database logins" in err
    assert "roles.sql" in err


def test_a_neon_refusal_says_nothing_was_changed(fake, answers, capsys):
    fake.fail = ("psql", "psql:<stdin>:45: ERROR:  XX000\n")
    assert run("create", "staging") != 0
    assert fake.uploaded == {}
    err = capsys.readouterr().err
    assert "database logins" in err
    assert "Neon refused" in err
    assert "nothing was changed" in err


def test_a_failed_gcloud_call_names_the_step(fake, answers, capsys):
    fake.fail = ("gcloud", "ERROR: (gcloud.secrets.versions.list) PERMISSION_DENIED\n")
    assert run("create", "staging") != 0
    err = capsys.readouterr().err
    assert "api-staging" in err
    assert "PERMISSION_DENIED" in err


# update


def current_api(login="app_a"):
    return {
        "DJANGO_SECRET_KEY": "k" * 64,
        "AUDIT_CHAIN_KEY": "a" * 64,
        "DATABASE_URL": f"postgresql://{login}:Old-pw-1@{HOST}/portfolio?sslmode=verify-full",
        **PASTED,
    }


def current_cleanup(login="migrator_a"):
    return {
        "CLEANUP_DATABASE_URL": f"postgresql://{login}:Old-pw-2@{HOST}/portfolio?sslmode=verify-full",
        "AUDIT_CHAIN_KEY": "a" * 64,
        "DJANGO_SECRET_KEY": "c" * 64,
    }


@pytest.fixture
def stored(fake):
    fake.current["api-staging"] = json.dumps(current_api())
    fake.current["cleanup-staging"] = json.dumps(current_cleanup())
    fake.current["api-prod"] = json.dumps(current_api("app_b"))
    fake.current["cleanup-prod"] = json.dumps(current_cleanup("migrator_b"))
    return fake


def test_update_changes_only_the_named_value(stored, answers, capsys):
    answers["REDIS_URL"] = "rediss://default:New-pw@other.upstash.io:6379"
    assert run("update", "staging", "api", "REDIS_URL") == 0
    assert stored.json("api-staging") == {
        **current_api(),
        "REDIS_URL": "rediss://default:New-pw@other.upstash.io:6379",
    }
    assert stored.programs() == ["gcloud", "gcloud"]
    assert stored.calls[0][0][1:] == [
        "secrets",
        "versions",
        "access",
        "latest",
        "--secret=api-staging",
    ]
    out, err = capsys.readouterr()
    assert "api-staging: version 7" in out
    for value in current_api().values():
        assert value not in out + err
    assert "New-pw" not in out + err


def test_update_can_add_the_purge_token_later(stored, answers):
    answers["CLOUDFLARE_PURGE_TOKEN"] = PURGE
    assert run("update", "live", "api", "CLOUDFLARE_PURGE_TOKEN") == 0
    assert stored.json("api-prod") == {
        **current_api("app_b"),
        "CLOUDFLARE_PURGE_TOKEN": PURGE,
    }


def test_update_refuses_an_empty_purge_token(stored, answers):
    assert run("update", "live", "api", "CLOUDFLARE_PURGE_TOKEN") != 0
    assert stored.calls == []


def test_update_makes_a_new_django_key_without_asking(stored, answers):
    assert run("update", "staging", "cleanup", "DJANGO_SECRET_KEY") == 0
    new = stored.json("cleanup-staging")
    assert new["DJANGO_SECRET_KEY"] != current_cleanup()["DJANGO_SECRET_KEY"]
    assert len(new["DJANGO_SECRET_KEY"]) >= 50
    assert {**new, "DJANGO_SECRET_KEY": "c" * 64} == current_cleanup()
    assert answers["asked"] == []


@pytest.mark.parametrize("holder", ["api", "cleanup"])
def test_update_refuses_the_audit_key(stored, answers, capsys, holder):
    assert run("update", "staging", holder, "AUDIT_CHAIN_KEY") != 0
    assert stored.calls == []
    assert "AUDIT_CHAIN_KEY" in capsys.readouterr().err


@pytest.mark.parametrize(
    ("holder", "name"),
    [
        ("cleanup", "REDIS_URL"),
        ("cleanup", "DATABASE_URL"),
        ("api", "CLEANUP_DATABASE_URL"),
        ("api", "DJANGO_DEBUG"),
        ("api", "redis_url"),
    ],
)
def test_update_refuses_a_name_that_is_not_in_that_secret(
    stored, answers, holder, name
):
    assert run("update", "staging", holder, name) != 0
    assert stored.calls == []


def test_update_refuses_a_name_given_twice(stored, answers):
    assert run("update", "staging", "api", "REDIS_URL", "REDIS_URL") != 0
    assert stored.calls == []


@pytest.mark.parametrize(("prompt", "value"), [b for b in BAD if b[0] in PASTED])
def test_update_checks_pasted_values_before_anything_runs(
    stored, answers, prompt, value
):
    answers[prompt] = value
    assert run("update", "staging", "api", prompt) != 0
    assert stored.calls == []


def test_update_refuses_a_stored_secret_with_an_unknown_name(stored, answers):
    stored.current["api-staging"] = json.dumps({**current_api(), "DJANGO_DEBUG": "1"})
    assert run("update", "staging", "api", "REDIS_URL") != 0
    assert stored.uploaded == {}


@pytest.mark.parametrize(
    ("env", "old", "new"), [("staging", "app_a", "app_b"), ("live", "app_b", "app_a")]
)
def test_update_of_the_api_address_swaps_to_the_other_login(
    stored, answers, capsys, env, old, new
):
    secret_id = {"staging": "api-staging", "live": "api-prod"}[env]
    assert run("update", env, "api", "DATABASE_URL") == 0
    values = stored.json(secret_id)
    login, password = login_of(values["DATABASE_URL"])
    assert login == new
    assert urlsplit(values["DATABASE_URL"]).hostname == HOST
    assert values["DATABASE_URL"].endswith("/portfolio?sslmode=verify-full")
    assert {**values, "DATABASE_URL": None} == {
        **current_api(old),
        "DATABASE_URL": None,
    }
    [call] = stored.psql
    assert call["env"]["PGHOST"] == HOST
    assert call["env"]["PGPASSWORD"] == OWNER_PASSWORD
    assert passwords_in(call["input"]) == {new: password}
    assert ms.PASSWORD.fullmatch(password)
    assert f"GRANT app_rw TO {new};" in call["input"]
    out, err = capsys.readouterr()
    assert f"DROP ROLE {old};" in out
    assert password not in out + err
    asked = answers["asked"]
    assert len(asked) == 1
    assert asked[0].startswith("Password of the setup login portfolio_owner")


@pytest.mark.parametrize(
    ("env", "old", "new"),
    [("staging", "migrator_a", "migrator_b"), ("live", "migrator_b", "migrator_a")],
)
def test_update_of_the_cleanup_address_swaps_to_the_other_login(
    stored, answers, capsys, env, old, new
):
    secret_id = {"staging": "cleanup-staging", "live": "cleanup-prod"}[env]
    assert run("update", env, "cleanup", "CLEANUP_DATABASE_URL") == 0
    values = stored.json(secret_id)
    login, password = login_of(values["CLEANUP_DATABASE_URL"])
    assert login == new
    assert passwords_in(stored.psql[0]["input"]) == {new: password}
    assert values["AUDIT_CHAIN_KEY"] == current_cleanup()["AUDIT_CHAIN_KEY"]
    assert f"GRANT migrator TO {new};" in stored.psql[0]["input"]
    assert f"DROP ROLE {old};" in capsys.readouterr().out


def test_update_refuses_an_address_with_a_login_outside_the_pair(stored, answers):
    stored.current["api-staging"] = json.dumps(current_api("portfolio_owner"))
    assert run("update", "staging", "api", "DATABASE_URL") != 0
    assert stored.psql == []
    assert stored.uploaded == {}
