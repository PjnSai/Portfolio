"""manage.py deploy_migrate, run as the deploy runs it: in its own process,
with only CLEANUP_DATABASE_URL, against a database of its own on the test
server, set up as on Neon (roles.sql, then grants-schema.sql by the database's
owner, a login that holds ADMIN on the roles and nothing more)."""

import os
import re
import secrets
import subprocess
import sys
from pathlib import Path

import psycopg
import pytest
from django.conf import settings
from django.db import connection
from psycopg import sql

API = Path(__file__).resolve().parent.parent
SQL = API / "db"
TAG = os.getpid()
OWNER = f"deploy_test_owner_{TAG}"
MEMBER = f"deploy_test_member_{TAG}"
OUTSIDER = f"deploy_test_outsider_{TAG}"
PASSWORD = secrets.token_urlsafe(18)
OUTPUT_LINE = re.compile(
    r"Applied [0-9]+ migrations\."
    r"|  [a-z_]+\.[0-9]{4}_[a-z0-9_]+"
    r"|Applied db/grants\.sql\."
)
OWNERS = """
    SELECT DISTINCT pg_get_userbyid(relowner)::text FROM pg_class
    WHERE relnamespace = 'public'::regnamespace
"""
APP_TABLE_RIGHTS = """
    SELECT grantee, table_name, privilege_type FROM information_schema.table_privileges
    WHERE table_schema = 'public' AND grantee IN ('app_rw', 'PUBLIC')
"""
APP_COLUMN_RIGHTS = """
    SELECT grantee, table_name, column_name, privilege_type
    FROM information_schema.column_privileges
    WHERE table_schema = 'public' AND grantee IN ('app_rw', 'PUBLIC')
"""


def server():
    return settings.DATABASES["default"]


def connect(dbname="postgres", user=None, password=None):
    db = server()
    return psycopg.connect(
        host=db["HOST"],
        port=db["PORT"] or None,
        user=user or db["USER"],
        password=password or db["PASSWORD"],
        dbname=dbname,
        autocommit=True,
    )


def url(login, password, dbname):
    db = server()
    return f"postgres://{login}:{password}@{db['HOST']}:{db['PORT']}/{dbname}"


def manage(*args, **env):
    clean = {
        key: value
        for key, value in os.environ.items()
        if key not in {"DATABASE_URL", "APP_SECRETS"}
        and not key.startswith(("K_", "CLEANUP_", "CLOUD_RUN_", "DJANGO_SETTINGS"))
    }
    clean.update({"DJANGO_SECRET_KEY": "x" * 50, "AUDIT_CHAIN_KEY": "y" * 32, **env})
    return subprocess.run(  # noqa: S603 - fixed interpreter and arguments.
        [sys.executable, "manage.py", *args],
        cwd=API,
        env=clean,
        capture_output=True,
        text=True,
        timeout=300,
    )


def deploy(login=MEMBER, password=PASSWORD, *, dbname):
    return manage("deploy_migrate", CLEANUP_DATABASE_URL=url(login, password, dbname))


def shows_nothing_secret(result, *secret_values):
    text = result.stdout + result.stderr
    for value in (PASSWORD, server()["PASSWORD"], server()["HOST"], *secret_values):
        assert value not in text
    assert "postgres://" not in text


def query(dbname, statement):
    with connect(dbname) as conn:
        return sorted(conn.execute(statement).fetchall())


@pytest.fixture(scope="module")
def logins():
    with connect() as admin:
        admin.execute((SQL / "roles.sql").read_text())
        for login in (OWNER, MEMBER, OUTSIDER):
            admin.execute(
                sql.SQL("CREATE ROLE {} LOGIN NOSUPERUSER PASSWORD {}").format(
                    sql.Identifier(login), sql.Literal(PASSWORD)
                )
            )
        admin.execute(
            sql.SQL(
                "GRANT migrator, app_rw TO {} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE"
            ).format(sql.Identifier(OWNER))
        )
        admin.execute(
            sql.SQL("GRANT migrator TO {} WITH INHERIT TRUE, SET TRUE").format(
                sql.Identifier(MEMBER)
            )
        )
    yield
    with connect() as admin:
        for login in (OWNER, MEMBER, OUTSIDER):
            admin.execute(
                sql.SQL("DROP ROLE IF EXISTS {}").format(sql.Identifier(login))
            )


def new_database(name):
    with connect() as admin:
        admin.execute(
            sql.SQL("CREATE DATABASE {} OWNER {}").format(
                sql.Identifier(name), sql.Identifier(OWNER)
            )
        )
    with connect(name, OWNER, PASSWORD) as owner:
        owner.execute((SQL / "grants-schema.sql").read_text())


def drop_database(name):
    with connect() as admin:
        admin.execute(
            sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(
                sql.Identifier(name)
            )
        )


@pytest.fixture
def empty(logins):
    name = f"deploy_test_empty_{TAG}"
    new_database(name)
    yield name
    drop_database(name)


@pytest.fixture(scope="module")
def migrated(logins):
    """A database the deploy has migrated once, and what that printed."""
    name = f"deploy_test_{TAG}"
    new_database(name)
    try:
        yield name, deploy(dbname=name)
    finally:
        drop_database(name)


def test_the_first_deploy_applies_every_migration_and_prints_names_only(migrated):
    name, result = migrated

    assert result.returncode == 0, result.stderr
    lines = result.stdout.splitlines()
    assert all(OUTPUT_LINE.fullmatch(line) for line in lines), lines
    count = len(list((API / "core" / "migrations").glob("[0-9]*.py")))
    assert lines[0] == f"Applied {count} migrations."
    assert lines[1] == "  core.0001_initial"
    assert lines[-1] == "Applied db/grants.sql."
    shows_nothing_secret(result, MEMBER, name)


def test_every_table_and_sequence_belongs_to_migrator(migrated):
    name, _ = migrated

    assert query(name, OWNERS) == [("migrator",)]


@pytest.mark.django_db
def test_the_app_role_gets_exactly_the_rights_in_grants_sql(migrated):
    name, _ = migrated
    with connection.cursor() as cursor:
        for file in ("roles.sql", "grants-schema.sql", "grants.sql"):
            cursor.execute((SQL / file).read_text())
        cursor.execute(APP_TABLE_RIGHTS)
        tables = sorted(cursor.fetchall())
        cursor.execute(APP_COLUMN_RIGHTS)
        columns = sorted(cursor.fetchall())

    assert ("app_rw", "audit_log", "INSERT") in tables
    assert query(name, APP_TABLE_RIGHTS) == tables
    assert query(name, APP_COLUMN_RIGHTS) == columns


def test_a_second_deploy_changes_nothing(migrated):
    name, _ = migrated
    rights = query(name, APP_TABLE_RIGHTS), query(name, APP_COLUMN_RIGHTS)

    result = deploy(dbname=name)

    assert result.returncode == 0, result.stderr
    assert result.stdout.splitlines() == [
        "Applied 0 migrations.",
        "Applied db/grants.sql.",
    ]
    assert query(name, OWNERS) == [("migrator",)]
    assert (query(name, APP_TABLE_RIGHTS), query(name, APP_COLUMN_RIGHTS)) == rights


def test_the_privileged_cleanup_starts_with_only_its_own_connection(migrated):
    name, _ = migrated

    result = manage(
        "run_privileged_cleanup",
        "--dry-run",
        "--prune-audit",
        CLEANUP_DATABASE_URL=url(MEMBER, PASSWORD, name),
    )

    assert result.returncode == 0, result.stderr
    assert "Would delete 0 old alerts." in result.stdout
    assert "Would delete 0 audit log entries" in result.stdout
    assert "Skipped" not in result.stdout.replace("Skipped orphan files", "")
    shows_nothing_secret(result, MEMBER, name)


def no_tables(name):
    return query(name, OWNERS) == []


def test_a_superuser_login_is_refused_before_anything_runs(empty):
    db = server()

    result = deploy(db["USER"], db["PASSWORD"], dbname=empty)

    assert result.returncode != 0
    assert "superuser login. Refused." in result.stderr
    assert no_tables(empty)
    shows_nothing_secret(result, empty)


def test_a_login_outside_migrator_is_refused_before_anything_runs(empty):
    result = deploy(OUTSIDER, dbname=empty)

    assert result.returncode != 0
    assert "Connecting as migrator failed" in result.stderr
    assert "The service was not updated." in result.stderr
    assert no_tables(empty)
    shows_nothing_secret(result, OUTSIDER, empty)


def test_without_the_cleanup_connection_nothing_runs():
    result = manage("deploy_migrate")

    assert result.returncode != 0
    assert "CLEANUP_DATABASE_URL is not set" in result.stderr


def test_a_job_with_only_the_cleanup_connection_gets_a_dummy_default():
    script = (
        "import config.settings as s; "
        "print(s.DATABASES['default']['ENGINE'], s.DATABASE_ROUTERS, "
        "s.DATABASES['cleanup']['OPTIONS']['assume_role'])"
    )
    clean = {
        key: value
        for key, value in os.environ.items()
        if key not in {"DATABASE_URL", "APP_SECRETS"}
        and not key.startswith(("K_", "CLEANUP_", "DJANGO_SETTINGS"))
    }
    clean.update(
        {
            "DJANGO_SECRET_KEY": "x" * 50,
            "AUDIT_CHAIN_KEY": "y" * 32,
            "CLOUD_RUN_JOB": "migrate-staging",
            "CLEANUP_DATABASE_URL": (
                "postgres://cleaner:not-a-secret@db.example/p?sslmode=verify-full"
            ),
        }
    )
    result = subprocess.run(  # noqa: S603 - fixed interpreter and arguments.
        [sys.executable, "-c", script],
        cwd=API,
        env=clean,
        capture_output=True,
        text=True,
        timeout=60,
        check=True,
    )

    assert result.stdout.split() == [
        "django.db.backends.dummy",
        "['config.routers.CleanupOnly']",
        "migrator",
    ]


def test_the_web_process_with_its_own_connection_has_no_router():
    from config import settings as loaded

    assert loaded.DATABASES["default"]["ENGINE"] == "config.database"
    assert "cleanup" not in loaded.DATABASES
    assert not getattr(loaded, "DATABASE_ROUTERS", [])
