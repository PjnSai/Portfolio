from contextlib import contextmanager
from pathlib import Path

import pytest
from django.apps import apps
from django.db import ProgrammingError, connection, transaction

from core import audit
from core.models import AuditLog, ContactMessage, ContactNote, Owner

SQL = Path(__file__).resolve().parent.parent / "db"

pytestmark = pytest.mark.django_db


@pytest.fixture
def roles():
    with connection.cursor() as cursor:
        for name in ("roles.sql", "grants-schema.sql", "grants.sql"):
            cursor.execute((SQL / name).read_text())


@contextmanager
def as_role(statement):
    with connection.cursor() as cursor:
        cursor.execute(statement)
        try:
            yield cursor
        finally:
            cursor.execute("RESET ROLE")


def as_app():
    return as_role("SET ROLE app_rw")


def as_migrator():
    return as_role("SET ROLE migrator")


def denied(cursor, sql):
    with pytest.raises(ProgrammingError), transaction.atomic():
        cursor.execute(sql)


def test_app_role_can_read_every_table(roles):
    with as_app():
        for model in apps.get_app_config("core").get_models():
            assert model.objects.count() >= 0


def test_app_role_can_only_append_to_the_audit_log(roles):
    with as_app() as cursor:
        audit.record("login")
        assert AuditLog.objects.count() == 1
        denied(cursor, "UPDATE audit_log SET event = 'changed'")
        denied(cursor, "DELETE FROM audit_log")
        denied(cursor, "TRUNCATE audit_log")


def test_app_role_can_count_the_builds_from_the_audit_log(roles):
    from core import deploy

    with as_app():
        audit.record(deploy.BUILD_EVENT, reason="test", result="ok")
        audit.record(deploy.BUILD_EVENT, reason="test", result="capped")
        today = deploy.timezone.now()
        assert deploy.counted_days(today) == {today.day: 1}
        assert deploy.room(today).left_month == 399


def test_app_role_cannot_change_the_schema(roles):
    with as_app() as cursor:
        denied(cursor, "CREATE TABLE scratch (id int)")
        denied(cursor, "DROP TABLE audit_log")
        denied(cursor, "ALTER TABLE projects ADD COLUMN extra text")
        denied(cursor, "ALTER TABLE audit_log DISABLE TRIGGER USER")
        denied(cursor, "SELECT * FROM django_migrations")


def test_app_role_can_add_contact_notes_but_not_change_them(roles):
    with as_app() as cursor:
        message = ContactMessage.objects.create(
            name="A",
            email="a@example.com",
            body="Hello there.",
            expires_at="2030-01-01T00:00:00Z",
        )
        message.status = ContactMessage.Status.READ
        message.save()
        ContactNote.objects.create(message=message, text="Seen")
        denied(cursor, "UPDATE contact_notes SET text = 'changed'")
        denied(cursor, "TRUNCATE contact_notes")

        message.delete()

        assert ContactNote.objects.count() == 0


def test_app_role_can_run_the_retention_job_but_not_change_the_audit_log(roles):
    from datetime import timedelta

    from django.core.management import call_command
    from django.utils import timezone

    past = timezone.now() - timedelta(days=1)
    with as_app() as cursor:
        gone = ContactMessage.objects.create(
            name="A", email="a@example.com", body="Hello there.", expires_at=past
        )
        noted = ContactMessage.objects.create(
            name="B", email="b@example.com", body="Hello again.", expires_at=past
        )
        ContactNote.objects.create(message=noted, text="Keep")

        call_command("run_retention")

        assert set(ContactMessage.objects.values_list("id", flat=True)) == {noted.id}
        assert AuditLog.objects.filter(event="retention_run").count() == 1
        denied(cursor, "UPDATE audit_log SET detail = '{}'")
        denied(cursor, "DELETE FROM audit_log WHERE event = 'retention_run'")
    assert gone.id not in set(ContactMessage.objects.values_list("id", flat=True))


def test_app_role_cannot_add_remove_or_rekey_the_owner(roles):
    with as_app() as cursor:
        denied(cursor, "INSERT INTO admin_owner (id) VALUES (gen_random_uuid())")
        denied(cursor, "DELETE FROM admin_owner")
        denied(cursor, "TRUNCATE admin_owner")
        denied(cursor, "UPDATE admin_owner SET singleton = false")
        denied(cursor, "UPDATE admin_owner SET id = gen_random_uuid()")
        cursor.execute("UPDATE admin_owner SET recovery_key_hash = ''")

    assert Owner.objects.count() == 1


def test_migrator_can_change_the_schema(roles):
    with as_migrator() as cursor:
        cursor.execute("CREATE TABLE scratch (id int)")
        cursor.execute("DROP TABLE scratch")


def test_app_role_can_manage_sections_and_items(roles):
    from core.models import Section, SectionItem

    with as_app():
        section = Section.objects.create(type="projects", draft={"title": "P"})
        item = SectionItem.objects.create(section=section, draft={"title": "I"})
        item.visible = False
        item.save()
        section.delete()

        assert SectionItem.objects.count() == 0


def test_app_role_can_block_renew_and_unblock_but_never_rewrite_a_hash(roles):
    from datetime import timedelta

    from django.utils import timezone

    from core import blocklist, retention
    from core.models import BlockedSender

    with as_app() as cursor:
        message = ContactMessage.objects.create(
            name="A",
            email="a@example.com",
            body="Hello there.",
            expires_at=timezone.now() + timedelta(days=1),
        )
        entry, message = blocklist.block_message(message.id, "note")
        assert message.status == ContactMessage.Status.SPAM
        blocklist.renew(entry.id)
        assert blocklist.is_blocked("a@example.com")
        denied(cursor, "UPDATE blocked_senders SET email_hash = 'other'")
        denied(cursor, "UPDATE blocked_senders SET created_at = now()")
        denied(cursor, "TRUNCATE blocked_senders")
        assert blocklist.remove(entry.id)

        BlockedSender.objects.create(
            email_hash="f" * 64, expires_at=timezone.now() - timedelta(days=1)
        )
        assert retention.run()["blocklist_deleted"] == 1
        assert BlockedSender.objects.count() == 0


def test_app_role_can_delete_everything_about_an_email_and_nothing_more(roles):
    from datetime import timedelta

    from django.utils import timezone

    from core import blocklist, contact, erase

    later = timezone.now() + timedelta(days=1)
    with as_app() as cursor:
        theirs = ContactMessage.objects.create(
            name="A", email="a@example.com", body="Hello there.", expires_at=later
        )
        ContactNote.objects.create(message=theirs, text="Noted")
        other = ContactMessage.objects.create(
            name="B", email="b@example.com", body="Hello again.", expires_at=later
        )
        blocklist.block_email("a@example.com")

        result = erase.run(
            {"email_hash": contact.email_hash("a@example.com"), "also_block": False}
        )

        assert result == {
            "messages": 1,
            "notes": 1,
            "contacts": 0,
            "unblocked": 1,
            "blocked": False,
        }
        assert list(ContactMessage.objects.values_list("id", flat=True)) == [other.id]
        denied(cursor, "TRUNCATE contact_messages")
        denied(cursor, "TRUNCATE contact_notes")
        denied(cursor, "DELETE FROM audit_log")


def test_app_role_can_keep_contacts_and_nothing_more(roles):
    from datetime import timedelta

    from django.utils import timezone

    from core import retention
    from core.models import Contact

    past = timezone.now() - timedelta(days=1)
    with as_app() as cursor:
        person = Contact.objects.create(name="A", email="a@example.com")
        message = ContactMessage.objects.create(
            name="A",
            email="a@example.com",
            body="Hello there.",
            expires_at=past,
            contact=person,
        )
        person.notes = "Met at the careers fair."
        person.save()

        assert retention.run()["deleted"] == 0
        person.delete()
        assert ContactMessage.objects.get(id=message.id).contact_id is None
        denied(cursor, "TRUNCATE contacts")
        denied(cursor, "ALTER TABLE contacts ADD COLUMN extra text")
        denied(cursor, "ALTER TABLE contact_messages DROP COLUMN contact_id")


def test_app_role_counts_hits_but_never_rewrites_an_address(roles):
    from datetime import timedelta

    from django.utils import timezone

    from core import blocklist, contact, erase
    from core.models import BlockedSender

    with as_app() as cursor:
        entry, _ = blocklist.block_email("a@example.com", keep_address=True)
        assert blocklist.hit("a@example.com")
        entry.refresh_from_db()
        assert (entry.email, entry.hit_count) == ("a@example.com", 1)
        denied(cursor, "UPDATE blocked_senders SET email = 'b@example.com'")
        denied(cursor, "UPDATE blocked_senders SET email = NULL")
        denied(cursor, "UPDATE blocked_senders SET email_hash = 'other'")
        cursor.execute("UPDATE blocked_senders SET note = 'n', last_hit_at = now()")

        erase.run(
            {"email_hash": contact.email_hash("a@example.com"), "also_block": True}
        )

        entry = BlockedSender.objects.get()
        assert (entry.email, entry.hit_count) == (None, 1)
        assert entry.expires_at > timezone.now() + timedelta(days=1)


def test_app_role_can_add_and_switch_cv_versions_but_never_rewrite_one(roles):
    from core.models import CvVersion

    with as_app() as cursor:
        first = CvVersion.objects.create(
            storage_key="cv/" + "a" * 32 + ".pdf", size=10, sha256="a" * 64
        )
        second = CvVersion.objects.create(
            storage_key="cv/" + "b" * 32 + ".pdf", size=20, sha256="b" * 64
        )
        CvVersion.objects.filter(id=first.id).update(is_live=True)
        CvVersion.objects.filter(id=first.id).update(is_live=False)
        CvVersion.objects.filter(id=second.id).update(is_live=True)
        denied(cursor, "UPDATE cv_versions SET storage_key = 'cv/x.pdf'")
        denied(cursor, "UPDATE cv_versions SET sha256 = 'other'")
        denied(cursor, "UPDATE cv_versions SET size = 1")
        denied(cursor, "UPDATE cv_versions SET created_at = now()")
        denied(cursor, "TRUNCATE cv_versions")
        first.delete()

        assert list(CvVersion.objects.values_list("id", flat=True)) == [second.id]


def test_app_role_can_append_to_the_cv_view_log_but_never_change_it(roles):
    from core.models import CvDayCount, CvView

    with as_app() as cursor:
        CvView.objects.create(
            version="00000000-0000-4000-8000-000000000000", country="GB"
        )
        denied(cursor, "UPDATE cv_views SET country = 'FR'")
        denied(cursor, "UPDATE cv_views SET at = now()")
        denied(cursor, "TRUNCATE cv_views")
        CvView.objects.all().delete()

        CvDayCount.objects.create(day="2026-01-01", count=1)
        cursor.execute("UPDATE cv_day_counts SET count = count + 1")
        denied(cursor, "UPDATE cv_day_counts SET day = '2026-01-02'")
        denied(cursor, "DELETE FROM cv_day_counts")
        denied(cursor, "TRUNCATE cv_day_counts")

        assert CvDayCount.objects.get().count == 2


def test_app_role_can_store_a_cv_request_and_change_the_switches(roles):
    with as_app() as cursor:
        ContactMessage.objects.create(
            name="",
            email="a@example.com",
            body="A request for the CV.",
            kind=ContactMessage.Kind.CV_REQUEST,
            expires_at="2030-01-01T00:00:00Z",
        )
        cursor.execute("UPDATE site_settings SET cv_view_enabled = false")
        denied(cursor, "ALTER TABLE contact_messages DROP COLUMN kind")

    assert ContactMessage.objects.get().kind == "cv_request"


def test_app_role_can_update_the_two_cv_marks_and_no_other_column(roles):
    from core.models import CvVersion

    with as_app() as cursor:
        CvVersion.objects.create(
            storage_key="cv/" + "a" * 32 + ".pdf", size=10, sha256="a" * 64
        )
        CvVersion.objects.update(is_live=True)
        CvVersion.objects.update(is_download=True)
        CvVersion.objects.update(is_live=False, is_download=False)
        denied(cursor, "UPDATE cv_versions SET id = id")
        denied(cursor, "UPDATE cv_versions SET storage_key = storage_key")
        denied(cursor, "UPDATE cv_versions SET size = size")
        denied(cursor, "UPDATE cv_versions SET sha256 = sha256")
        denied(cursor, "UPDATE cv_versions SET created_at = created_at")

    # A column added later must be tried above too.
    assert {field.column for field in CvVersion._meta.fields} == {
        "id",
        "storage_key",
        "size",
        "sha256",
        "created_at",
        "is_live",
        "is_download",
    }


def test_app_role_can_change_instant_download_and_log_a_download(roles):
    from core.models import CvView

    with as_app() as cursor:
        cursor.execute("UPDATE site_settings SET cv_instant_download_enabled = false")
        CvView.objects.create(
            version="00000000-0000-4000-8000-000000000000", kind="download"
        )
        denied(cursor, "UPDATE cv_views SET kind = 'view'")

    assert CvView.objects.get().kind == "download"


def test_app_role_can_count_and_remove_old_cv_views(roles):
    from datetime import timedelta

    from django.utils import timezone

    from core import retention
    from core.models import CvDayCount, CvView

    old = timezone.now() - timedelta(days=120)
    with as_app() as cursor:
        CvView.objects.create(version="00000000-0000-4000-8000-000000000000", at=old)
        CvView.objects.create(version="00000000-0000-4000-8000-000000000000")

        assert retention.run()["cv_views_deleted"] == 1
        assert CvView.objects.count() == 1
        assert CvDayCount.objects.get().count == 1
        denied(cursor, "DELETE FROM cv_day_counts")


def test_app_role_can_count_abuse_but_never_rewrite_a_day(roles):
    from datetime import timedelta

    from core import abuse, retention
    from core.models import AbuseCount

    with as_app() as cursor:
        abuse.count(abuse.SPAM)
        abuse.count(abuse.SPAM)
        abuse.flush()
        assert AbuseCount.objects.get(day=abuse.today(), kind="spam").count == 2
        denied(cursor, "UPDATE abuse_counts SET kind = 'other'")
        denied(cursor, "UPDATE abuse_counts SET day = '2020-01-01'")
        denied(cursor, "TRUNCATE abuse_counts")

        old = abuse.today() - timedelta(days=abuse.KEEP_DAYS + 1)
        AbuseCount.objects.create(day=old, kind="spam", count=1)
        assert retention.run()["abuse_counts_deleted"] == 1


def test_app_role_can_record_and_mark_alerts_but_never_rewrite_one(roles):
    from core import notify
    from core.models import Alert

    with as_app() as cursor:
        notify.send("vital_action_requested", kind="add_passkey")
        alert = Alert.objects.get()
        Alert.objects.filter(id=alert.id).update(seen_at="2026-01-01T00:00:00Z")
        denied(cursor, "UPDATE alerts SET summary = 'changed'")
        denied(cursor, "UPDATE alerts SET kind = 'other'")
        denied(cursor, "DELETE FROM alerts")
        denied(cursor, "TRUNCATE alerts")


# Who runs the grants. grants-schema.sql is run once by the schema owner, which
# on Neon is the setup login: it may grant migrator and app_rw but cannot act
# as either. grants.sql is run after each migration by a login that is only a
# member of migrator, which owns the tables.

TABLE_PRIVILEGES = """
    SELECT grantor, grantee, table_name, privilege_type, is_grantable
    FROM information_schema.table_privileges WHERE table_schema = 'public'
"""
COLUMN_PRIVILEGES = """
    SELECT grantor, grantee, table_name, column_name, privilege_type, is_grantable
    FROM information_schema.column_privileges WHERE table_schema = 'public'
"""
SCHEMA_PRIVILEGES = """
    SELECT acl.grantor::regrole::text,
           coalesce(nullif(acl.grantee, 0)::regrole::text, 'PUBLIC'),
           acl.privilege_type, acl.is_grantable
    FROM pg_namespace, aclexplode(nspacl) AS acl WHERE nspname = 'public'
"""
OWNER_LOGIN = "grants_test_owner"
MIGRATOR_LOGIN = "grants_test_migrator"


def rights():
    found = {}
    with connection.cursor() as cursor:
        for name, query in (
            ("tables", TABLE_PRIVILEGES),
            ("columns", COLUMN_PRIVILEGES),
            ("schema", SCHEMA_PRIVILEGES),
        ):
            cursor.execute(query)
            found[name] = sorted(cursor.fetchall())
    return found


def run_as(login, *names):
    """Runs the files with the rights of the login alone: session and current
    user both become it. A failure aborts the test's transaction, which also
    undoes the switch."""
    with connection.cursor() as cursor:
        cursor.execute(f"SET SESSION AUTHORIZATION {login}")
        cursor.execute(
            "SELECT session_user, current_user, rolsuper FROM pg_roles "
            "WHERE rolname = session_user"
        )
        assert cursor.fetchone() == (login, login, False)
        for name in names:
            cursor.execute((SQL / name).read_text())
        cursor.execute("RESET SESSION AUTHORIZATION")


def run_as_superuser(*names):
    with connection.cursor() as cursor:
        cursor.execute("SELECT rolsuper FROM pg_roles WHERE rolname = current_user")
        assert cursor.fetchone() == (True,)
        for name in names:
            cursor.execute((SQL / name).read_text())


@pytest.fixture
def as_in_production():
    """Roles and logins as on Neon, all undone with the test's transaction.

    The test database and its tables were made by the superuser. Here the
    database is owned by a login that holds ADMIN on both roles and nothing
    more, so it owns the schema through pg_database_owner; and every table,
    view and sequence is owned by migrator, as the migrations would leave them.
    The tables are locked first, so an autovacuum waits or is cancelled instead
    of deadlocking with the change of owner (see test_privileged_cleanup)."""
    with connection.cursor() as cursor:
        cursor.execute((SQL / "roles.sql").read_text())
        cursor.execute(f"CREATE ROLE {OWNER_LOGIN} LOGIN NOSUPERUSER")
        cursor.execute(
            f"GRANT migrator, app_rw TO {OWNER_LOGIN} "
            "WITH ADMIN TRUE, INHERIT FALSE, SET FALSE"
        )
        cursor.execute(f"CREATE ROLE {MIGRATOR_LOGIN} LOGIN NOSUPERUSER")
        cursor.execute(
            f"GRANT migrator TO {MIGRATOR_LOGIN} WITH INHERIT TRUE, SET TRUE"
        )
        cursor.execute(
            "SELECT format('ALTER DATABASE %I OWNER TO ', current_database())"
        )
        cursor.execute(cursor.fetchone()[0] + OWNER_LOGIN)
        cursor.execute(
            "SELECT relkind, format('%I', relname) FROM pg_class "
            "WHERE relnamespace = 'public'::regnamespace "
            "AND relkind IN ('r', 'p', 'v', 'm', 'S') ORDER BY relname"
        )
        relations = cursor.fetchall()
        tables = [name for kind, name in relations if kind in ("r", "p")]
        cursor.execute(f"LOCK TABLE {', '.join(tables)} IN ACCESS EXCLUSIVE MODE")
        for kind, name in relations:
            what = {"S": "SEQUENCE", "v": "VIEW", "m": "MATERIALIZED VIEW"}
            cursor.execute(f"ALTER {what.get(kind, 'TABLE')} {name} OWNER TO migrator")


def superuser_rights(*names):
    """The rights a superuser gets from the files, then undone."""
    point = transaction.savepoint()
    run_as_superuser(*names)
    found = rights()
    transaction.savepoint_rollback(point)
    return found


def test_grants_sql_run_by_a_member_of_migrator_gives_the_same_rights(
    as_in_production,
):
    run_as_superuser("grants-schema.sql")
    expected = superuser_rights("grants.sql")
    assert ("migrator", "app_rw", "audit_log", "INSERT", "NO") in expected["tables"]
    assert ("migrator", "app_rw", "audit_log", "DELETE", "NO") not in expected["tables"]

    run_as(MIGRATOR_LOGIN, "grants.sql")

    assert rights() == expected


def test_the_two_files_by_their_own_logins_give_the_same_rights_as_one_run(
    as_in_production,
):
    before = rights()
    expected = superuser_rights("grants-schema.sql", "grants.sql")
    assert expected != before
    assert expected["schema"] == sorted(
        [
            ("pg_database_owner", "pg_database_owner", "USAGE", False),
            ("pg_database_owner", "pg_database_owner", "CREATE", False),
            ("pg_database_owner", "migrator", "USAGE", False),
            ("pg_database_owner", "migrator", "CREATE", False),
            ("pg_database_owner", "app_rw", "USAGE", False),
        ]
    )

    run_as(OWNER_LOGIN, "grants-schema.sql")
    run_as(MIGRATOR_LOGIN, "grants.sql")

    assert rights() == expected


def test_grants_sql_holds_no_schema_statement_and_grants_schema_sql_no_table():
    def statements(name):
        code = "\n".join(
            line
            for line in (SQL / name).read_text().splitlines()
            if not line.lstrip().startswith("--")
        )
        return [" ".join(part.split()) for part in code.split(";") if part.strip()]

    assert not any(" ON SCHEMA " in s for s in statements("grants.sql"))
    assert all(" ON SCHEMA public " in s for s in statements("grants-schema.sql"))
