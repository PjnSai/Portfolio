"""manage.py deploy_migrate: the deploy's migration step, run as a one-off job
before the service is updated.

It uses only the clean-up connection (CLEANUP_DATABASE_URL), which acts as
migrator (settings), so every table the migrations make belongs to migrator.
After the migrations it applies db/grants.sql on the same connection, in one
transaction. Output and errors name migrations, counts and error classes only:
never an address, login or other value from the environment. Any failure exits
non-zero, so the deploy stops before the service changes.
"""

from django.conf import settings
from django.core.management import call_command
from django.core.management.base import BaseCommand, CommandError
from django.db import DatabaseError, connections, transaction
from django.db.migrations.recorder import MigrationRecorder

ALIAS = "cleanup"
ROLE = "migrator"
GRANTS = settings.BASE_DIR / "db" / "grants.sql"
WHO = "SELECT current_user, r.rolsuper FROM pg_roles r WHERE r.rolname = session_user"


def failure(step, error):
    code = getattr(error.__cause__, "sqlstate", None)
    found = type(error).__name__ + (f" {code}" if code else "")
    return CommandError(f"{step} failed ({found}). The service was not updated.")


def _run_fixed(statement):
    if statement not in (WHO, GRANTS.read_text(encoding="utf-8")):
        raise ValueError("not a fixed statement")
    with connections[ALIAS].cursor() as cursor:
        cursor.execute(statement)
        return cursor.fetchone() if cursor.description else None


def applied(connection):
    return {
        f"{app}.{name}"
        for app, name in MigrationRecorder(connection).applied_migrations()
    }


class Command(BaseCommand):
    help = (
        "Apply migrations as migrator through CLEANUP_DATABASE_URL, then "
        "db/grants.sql. Run by the deploy before the service is updated."
    )

    def handle(self, *args, **options):
        if ALIAS not in settings.DATABASES:
            raise CommandError("CLEANUP_DATABASE_URL is not set. Nothing was migrated.")
        grants = GRANTS.read_text(encoding="utf-8")
        connection = connections[ALIAS]
        try:
            row = _run_fixed(WHO)
            before = applied(connection)
        except DatabaseError as error:
            raise failure(f"Connecting as {ROLE}", error) from None
        if row is None or row[0] != ROLE:
            raise CommandError(f"The connection does not act as {ROLE}. Refused.")
        if row[1]:
            raise CommandError("The connection is a superuser login. Refused.")

        try:
            call_command("migrate", database=ALIAS, interactive=False, verbosity=0)
        except DatabaseError as error:
            self.report(sorted(applied_since(connection, before)))
            raise failure("Migrating", error) from None
        names = sorted(applied(connection) - before)
        self.report(names)

        try:
            with transaction.atomic(using=ALIAS):
                _run_fixed(grants)
        except DatabaseError as error:
            raise failure("Applying db/grants.sql", error) from None
        self.stdout.write("Applied db/grants.sql.")

    def report(self, names):
        self.stdout.write(f"Applied {len(names)} migrations.")
        for name in names:
            self.stdout.write(f"  {name}")


def applied_since(connection, before):
    """What did apply before a failure, if the database still answers."""
    try:
        return applied(connection) - before
    except DatabaseError:
        return set()
