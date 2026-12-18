import ast
import json
import re
from pathlib import Path

import pytest

from core import audit, notify
from core.models import AdminCredential, AuditLog, PendingAction, Session

pytestmark = pytest.mark.django_db

PAYLOADS = [
    "' OR '1'='1",
    "' OR 1=1--",
    "'; DROP TABLE audit_log;--",
    "1; DELETE FROM sessions WHERE 1=1;--",
    "' UNION SELECT token_hash, null FROM sessions--",
    "admin'/*",
    "\\'; SELECT pg_sleep(5);--",
    "%27%20OR%201=1",
    "login' AND (SELECT COUNT(*) FROM admin_credentials) > 0 AND 'a'='a",
    "\x00",
]


@pytest.fixture
def seeded(signed_in):
    audit.record("publish", marker="kept")
    return signed_in


def assert_database_intact(sessions=1):
    assert AuditLog.objects.filter(event="publish").count() == 1
    assert Session.objects.filter(revoked_at=None).count() == sessions
    assert AdminCredential.objects.count() == 1
    assert audit.verify_chain().ok is True


@pytest.mark.parametrize("payload", PAYLOADS)
def test_audit_filter_treats_payload_as_plain_text(seeded, payload):
    response = seeded.get("/audit", {"event": payload})

    assert response.status_code in (200, 400)
    if response.status_code == 200:
        assert response.json()["entries"] == []
    assert_database_intact()


@pytest.mark.parametrize("payload", PAYLOADS)
@pytest.mark.parametrize("name", ["before", "limit"])
def test_audit_paging_rejects_payloads(seeded, payload, name):
    response = seeded.get("/audit", {name: payload})

    assert response.status_code == 400
    assert_database_intact()


@pytest.mark.parametrize("payload", PAYLOADS[:-1])
def test_session_cookie_payload_is_just_a_wrong_session(seeded, payload):
    seeded.set_cookie(payload)

    assert seeded.get("/session").status_code == 401
    assert_database_intact()


@pytest.mark.parametrize("payload", PAYLOADS)
def test_csrf_header_payload_is_refused(seeded, payload):
    response = seeded.post("/logout", headers={"X-CSRF-Token": payload})

    assert response.status_code in (400, 403)
    assert_database_intact()


@pytest.mark.parametrize("payload", PAYLOADS)
def test_vital_action_payloads_are_validated(seeded, passkey, payload):
    seeded.elevate(passkey)
    bodies = [
        {"kind": payload, "payload": {}},
        {"kind": "permanent_delete", "payload": {"entity": payload, "id": payload}},
        {"kind": "permanent_delete", "payload": {"entity": "project", "id": payload}},
    ]

    for body in bodies:
        assert seeded.post("/vital-actions/request", body).status_code == 400
    assert PendingAction.objects.count() == 0
    assert_database_intact()


@pytest.mark.parametrize("payload", PAYLOADS)
def test_action_id_in_the_path_must_be_a_uuid(seeded, payload):
    response = seeded.post(f"/vital-actions/{payload}/cancel")

    assert response.status_code in (400, 404)
    assert_database_intact()


@pytest.mark.parametrize("payload", PAYLOADS)
def test_sign_in_payloads_fail_like_any_other_sign_in(seeded, new_api, payload):
    credential = {
        "id": payload,
        "rawId": payload,
        "type": "public-key",
        "response": {
            "clientDataJSON": payload,
            "authenticatorData": payload,
            "signature": payload,
        },
    }

    response = new_api().post("/login/verify", {"credential": credential})

    assert response.status_code in (400, 401)
    assert_database_intact()


def test_stored_text_is_never_interpreted_as_sql(seeded):
    for payload in PAYLOADS[:-1]:
        audit.record("settings_change", note=payload)

    listed = seeded.get("/audit", {"event": "settings_change"}).json()["entries"]

    assert len(listed) == len(PAYLOADS) - 1
    assert_database_intact()


SOURCE = Path(__file__).resolve().parent.parent
CLEANUP = "core/privileged_cleanup.py"
DEPLOY_MIGRATE = "core/management/commands/deploy_migrate.py"
TRIGGER_OFF = "ALTER TABLE audit_log DISABLE TRIGGER audit_log_append_only"
TRIGGER_ON = "ALTER TABLE audit_log ENABLE TRIGGER audit_log_append_only"

# Django cannot switch a trigger, so the privileged clean-up runs these two
# fixed statements through one helper. Each line is allowed once, there only.
HAND_WRITTEN_SQL_ALLOWED = {
    (CLEANUP, "with connections[using].cursor() as cursor:"): 1,
    (CLEANUP, "cursor.execute(statement)"): 1,
    # The migration step runs a fixed role query and the grants file shipped in
    # the image, through one helper.
    (DEPLOY_MIGRATE, "with connections[ALIAS].cursor() as cursor:"): 1,
    (DEPLOY_MIGRATE, "cursor.execute(statement)"): 1,
}


def application_sources():
    for folder in ("core", "config"):
        for path in sorted((SOURCE / folder).rglob("*.py")):
            if "migrations" not in path.parts:
                yield path.relative_to(SOURCE).as_posix(), path.read_text()


def test_application_code_has_no_hand_written_sql():
    pattern = re.compile(r"\.(raw|extra|cursor)\(|RawSQL|\.execute\(")
    offenders = []
    allowed = dict.fromkeys(HAND_WRITTEN_SQL_ALLOWED, 0)
    for name, text in application_sources():
        for number, line in enumerate(text.splitlines(), 1):
            if not pattern.search(line):
                continue
            key = (name, line.strip())
            if key in allowed:
                allowed[key] += 1
            else:
                offenders.append(f"{name}:{number}")

    assert offenders == []
    assert allowed == HAND_WRITTEN_SQL_ALLOWED


def test_the_trigger_statements_are_fixed_and_written_once():
    tree = ast.parse((SOURCE / CLEANUP).read_text())
    constants = {
        node.targets[0].id: node.value
        for node in tree.body
        if isinstance(node, ast.Assign)
        and isinstance(node.targets[0], ast.Name)
        and node.targets[0].id in ("TRIGGER_OFF", "TRIGGER_ON")
    }
    assert set(constants) == {"TRIGGER_OFF", "TRIGGER_ON"}
    assert isinstance(constants["TRIGGER_OFF"], ast.Constant)
    assert isinstance(constants["TRIGGER_ON"], ast.Constant)
    assert constants["TRIGGER_OFF"].value == TRIGGER_OFF
    assert constants["TRIGGER_ON"].value == TRIGGER_ON

    executes = [
        node
        for node in ast.walk(tree)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr == "execute"
    ]
    assert len(executes) == 1
    (call,) = executes
    assert call.keywords == []
    assert [type(arg) for arg in call.args] == [ast.Name]

    sources = [text for _, text in application_sources()]
    for statement in (TRIGGER_OFF, TRIGGER_ON):
        assert sum(text.count(statement) for text in sources) == 1
    for words in ("DISABLE TRIGGER", "ENABLE TRIGGER"):
        assert sum(text.upper().count(words) for text in sources) == 1


SQL_WORDS = re.compile(
    r"\b(SELECT|INSERT|UPDATE|DELETE|GRANT|REVOKE|ALTER|CREATE|DROP)\b", re.I
)


def same_code(node, code):
    return ast.unparse(node) == ast.unparse(ast.parse(code).body[0])


def test_the_migration_step_runs_only_its_fixed_sql():
    tree = ast.parse((SOURCE / DEPLOY_MIGRATE).read_text())
    stores = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            stores[node.id] = stores.get(node.id, 0) + 1
    assert not any(isinstance(n, (ast.Global, ast.Nonlocal)) for n in ast.walk(tree))
    assert any(
        isinstance(node, ast.ImportFrom)
        and node.module == "django.conf"
        and [(a.name, a.asname) for a in node.names] == [("settings", None)]
        for node in tree.body
    )
    assert "settings" not in stores

    constants = {
        node.targets[0].id: node.value
        for node in tree.body
        if isinstance(node, ast.Assign)
        and len(node.targets) == 1
        and isinstance(node.targets[0], ast.Name)
    }
    assert stores["WHO"] == stores["GRANTS"] == stores["ALIAS"] == 1
    assert isinstance(constants["WHO"], ast.Constant)
    assert isinstance(constants["WHO"].value, str)
    assert isinstance(constants["ALIAS"], ast.Constant)
    assert same_code(constants["GRANTS"], 'settings.BASE_DIR / "db" / "grants.sql"')

    helpers = [
        node
        for node in tree.body
        if isinstance(node, ast.FunctionDef) and node.name == "_run_fixed"
    ]
    assert len(helpers) == 1
    (helper,) = helpers
    assert [a.arg for a in helper.args.args] == ["statement"]
    assert not (
        helper.args.posonlyargs
        or helper.args.kwonlyargs
        or helper.args.vararg
        or helper.args.kwarg
        or helper.args.defaults
    )
    assert not any(
        isinstance(n, ast.Name) and n.id == "statement" and isinstance(n.ctx, ast.Store)
        for n in ast.walk(helper)
    )

    calls = [node for node in ast.walk(tree) if isinstance(node, ast.Call)]
    executes = [
        c
        for c in calls
        if isinstance(c.func, ast.Attribute) and c.func.attr == "execute"
    ]
    cursors = [
        c
        for c in calls
        if isinstance(c.func, ast.Attribute) and c.func.attr == "cursor"
    ]
    assert len(executes) == len(cursors) == 1
    inside = set(ast.walk(helper))
    assert executes[0] in inside and cursors[0] in inside
    assert executes[0].keywords == []
    assert [ast.unparse(arg) for arg in executes[0].args] == ["statement"]

    uses = [
        n for n in ast.walk(tree) if isinstance(n, ast.Name) and n.id == "_run_fixed"
    ]
    sites = [
        c for c in calls if isinstance(c.func, ast.Name) and c.func.id == "_run_fixed"
    ]
    assert len(uses) == len(sites)
    assert all(c.keywords == [] and len(c.args) == 1 for c in sites)
    assert sorted(ast.unparse(c.args[0]) for c in sites) == ["WHO", "grants"]

    grants = [
        node
        for node in ast.walk(tree)
        if isinstance(node, ast.Assign)
        and any(isinstance(t, ast.Name) and t.id == "grants" for t in node.targets)
    ]
    assert stores["grants"] == len(grants) == 1
    assert same_code(grants[0], 'grants = GRANTS.read_text(encoding="utf-8")')

    for node in ast.walk(tree):
        assert not (isinstance(node, ast.BinOp) and isinstance(node.op, ast.Mod))
        assert not (isinstance(node, ast.Attribute) and node.attr == "format")
        if isinstance(node, ast.JoinedStr):
            assert not SQL_WORDS.search(ast.unparse(node))


def imports_the_cleanup(text):
    for node in ast.walk(ast.parse(text)):
        if isinstance(node, ast.Import):
            if any(a.name.startswith("core.privileged_cleanup") for a in node.names):
                return True
        elif isinstance(node, ast.ImportFrom):
            module = node.module or ""
            if module.startswith("core.privileged_cleanup"):
                return True
            names = {a.name for a in node.names}
            if module in ("core", "") and "privileged_cleanup" in names:
                return True
        elif isinstance(node, ast.Call) and node.args:
            func = node.func
            name = func.attr if isinstance(func, ast.Attribute) else ast.unparse(func)
            first = node.args[0]
            if (
                name in ("import_module", "__import__")
                and isinstance(first, ast.Constant)
                and str(first.value).startswith("core.privileged_cleanup")
            ):
                return True
    return False


def test_only_the_command_and_its_tests_import_the_privileged_cleanup():
    importers = {
        path.relative_to(SOURCE).as_posix()
        for path in SOURCE.rglob("*.py")
        if not {".venv", "node_modules"} & set(path.parts)
        and imports_the_cleanup(path.read_text(encoding="utf-8"))
    }

    assert importers == {
        "core/management/commands/run_privileged_cleanup.py",
        "tests/test_privileged_cleanup.py",
        "tests/test_approved_limits.py",
    }


# The public forms and the owner's content: what visitors and the owner type

DATABASE_ERRORS = (
    "syntax error",
    "psycopg",
    "programmingerror",
    "dataerror",
    "integrityerror",
    "operationalerror",
    "traceback",
    "sqlstate",
)
SCRIPTS = [
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    '"><svg onload=alert(1)>',
    "<b>bold</b><iframe src=//example.test></iframe>",
]
HEADERS = [
    "Sam\r\nBcc: someone@example.org",
    "Sam\nSubject: Hello",
    "Sam\rX-Injected: yes",
    "Sam Bcc: someone@example.org",
    "Sam\u0085Cc: someone@example.org",
    "Sam%0d%0aBcc:someone@example.org",
]
ODD = [
    "‮evil‬",
    "Zoë Ångström 名前",
    "é́́́́́",
    "​﻿⁠",
    "x" * 5000,
    "﷐\U0010ffff",
]
FORM_PAYLOADS = PAYLOADS + SCRIPTS + HEADERS + ODD
EMAIL_PAYLOADS = [
    "x'+OR+1=1--@example.com",
    "o'brien@example.com",
    "sam@example.com\r\nBcc: someone@example.org",
    "sam@example.com\nBcc: someone@example.org",
    "sam@example.com%0d%0aBcc:someone@example.org",
    "sam@example.com,someone@example.org",
    "<script>@example.com",
    "‮sam@example.com",
    "x" * 300 + "@example.com",
]
_sent = iter(range(1, 10**6))


def assert_no_database_error(response):
    assert response.status_code < 500, response.content
    said = response.content.decode().lower()
    for words in DATABASE_ERRORS:
        assert words not in said


def assert_one_line(value):
    for mark in ("\r", "\n", "\u0085", " ", " "):
        assert mark not in value


def post_public(url, body):
    from django.test import Client

    from tests.conftest import ORIGIN

    return Client(enforce_csrf_checks=True).post(
        url,
        json.dumps(body),
        content_type="application/json",
        secure=True,
        headers={
            "Origin": ORIGIN,
            "Sec-Fetch-Site": "same-site",
            "Cf-Connecting-Ip": "203.0.113.9",
        },
    )


def contact_form(**fields):
    from tests.turnstile import PASSES

    n = next(_sent)
    body = {
        "name": "Sam Recruiter",
        "email": f"sam{n}@example.com",
        "body": f"Hello, I would like to talk about a role. Reference {n}.",
        "website": "",
        "elapsed": 30_000,
        "turnstile": f"{PASSES}#inject{n}",
    }
    body.update(fields)
    return post_public("/api/v1/contact", body)


def cv_request(**fields):
    from tests.turnstile import PASSES

    n = next(_sent)
    body = {
        "name": "Sam Recruiter",
        "email": f"sam{n}@example.com",
        "note": f"For the graduate role, reference {n}.",
        "website": "",
        "elapsed": 30_000,
        "turnstile": f"{PASSES}#inject{n}",
    }
    body.update(fields)
    return post_public("/api/v1/cv/request", body)


def stored_or_refused(response, field, payload):
    """A payload is either refused with a field error that does not echo it,
    or stored as one message whose single-line fields hold no line break."""
    from core.models import ContactMessage

    assert_no_database_error(response)
    assert response.status_code in (201, 400), response.content
    if response.status_code == 400:
        assert set(response.json()["errors"]) == {field}
        assert payload not in response.content.decode()
        assert ContactMessage.objects.count() == 0
        return None
    (message,) = ContactMessage.objects.all()
    assert_one_line(message.name)
    assert_one_line(message.email)
    return message


def owner_reads_it_back(api, message):
    read = api.get(f"/messages/{message.id}")

    assert read.status_code == 200
    assert read["Content-Type"] == "application/json"
    data = read.json()
    assert (data["name"], data["body"]) == (message.name, message.body)


@pytest.mark.parametrize("payload", FORM_PAYLOADS)
@pytest.mark.parametrize("field", ["name", "body"])
def test_contact_form_text_fields_take_payloads_as_plain_text(seeded, field, payload):
    response = contact_form(**{field: payload})

    message = stored_or_refused(response, field, payload)
    if message is not None:
        owner_reads_it_back(seeded, message)
    assert_database_intact()


@pytest.mark.parametrize("payload", EMAIL_PAYLOADS + PAYLOADS + HEADERS)
def test_contact_form_email_takes_payloads_as_plain_text(seeded, payload):
    response = contact_form(email=payload)

    message = stored_or_refused(response, "email", payload)
    if message is not None:
        assert message.email == payload.replace(chr(0x202E), "")
        owner_reads_it_back(seeded, message)
    assert_database_intact()


@pytest.mark.parametrize("payload", FORM_PAYLOADS)
@pytest.mark.parametrize("field", ["name", "note"])
def test_cv_request_text_fields_take_payloads_as_plain_text(seeded, field, payload):
    response = cv_request(**{field: payload})

    message = stored_or_refused(response, field, payload)
    if message is not None:
        owner_reads_it_back(seeded, message)
    assert_database_intact()


@pytest.mark.parametrize("payload", EMAIL_PAYLOADS + HEADERS)
def test_cv_request_email_takes_payloads_as_plain_text(seeded, payload):
    response = cv_request(email=payload)

    message = stored_or_refused(response, "email", payload)
    if message is not None:
        assert message.email == payload.replace(chr(0x202E), "")
    assert_database_intact()


# A lone surrogate is valid JSON but cannot be stored; the forms refuse it with
# a field error.
SURROGATES = [chr(0xD800), "Sam " + chr(0xDFFF)]
NULS = [chr(0), "Sam" + chr(0) + "Bcc"]


def unstorable(fields):
    """(field, payload) for every field."""
    return [(field, payload) for field in fields for payload in SURROGATES + NULS]


@pytest.mark.parametrize(("field", "payload"), unstorable(["name", "email", "body"]))
def test_contact_form_survives_text_the_database_cannot_hold(seeded, field, payload):
    if field == "body":
        payload = f"A message long enough to keep: {payload}"

    response = contact_form(**{field: payload})

    stored_or_refused(response, field, payload)
    assert_database_intact()


@pytest.mark.parametrize(("field", "payload"), unstorable(["name", "email", "note"]))
def test_cv_request_survives_text_the_database_cannot_hold(seeded, field, payload):
    response = cv_request(**{field: payload})

    stored_or_refused(response, field, payload)
    assert_database_intact()


def test_the_inbox_full_notice_carries_none_of_the_form_text(seeded, monkeypatch):
    from core import limits as contact_limits
    from tests.notifiers import Recorder

    capped = {**contact_limits.effective(), "human_daily_cap": 2}
    monkeypatch.setattr(contact_limits, "effective", lambda: capped)
    typed = [
        "Sam\r\nBcc: someone@example.org",
        "'; DROP TABLE audit_log;--",
        "<script>alert(1)</script>",
    ]

    for payload in typed[1:]:
        assert (
            contact_form(name=payload, body=f"{typed[0]} {payload}").status_code < 500
        )
        assert contact_form(body=f"Hello again, {payload}").status_code < 500

    notices = [(event, context) for event, context in Recorder.sent]
    assert ("inbox_full", {"count": 2}) in notices
    for event, context in notices:
        text = notify.email_text(event, context)
        if text is None:
            continue
        subject, body = text
        assert_one_line(subject)
        for payload in typed:
            assert payload not in subject + body
        for line in body.splitlines()[1:]:
            assert ":" not in line or line.split(":")[0] in ("Event", "Time")


@pytest.mark.parametrize("payload", PAYLOADS[:-1] + SCRIPTS + HEADERS + ODD)
@pytest.mark.parametrize("event", sorted(notify.EMAIL_TEXT))
def test_notice_emails_never_carry_a_typed_value_or_a_new_header(event, payload):
    context = {
        key: payload
        for key in ("name", "kind", "via", "scope", "count", "minutes", "note")
    }

    subject, body = notify.email_text(event, context)

    assert_one_line(subject)
    assert subject.startswith("Portfolio: ")
    assert payload not in subject + body
    assert [line.split(":")[0] for line in body.splitlines() if ": " in line[:12]] == [
        "Event",
        "Time",
    ]


def stored_as_typed_or_refused(response):
    assert_no_database_error(response)
    assert response.status_code in (200, 201, 400), response.content
    assert response["Content-Type"] == "application/json"
    if response.status_code == 400:
        assert "errors" in response.json()
        return False
    return True


OWNER_PAYLOADS = PAYLOADS[:-1] + SCRIPTS + HEADERS + ODD + ["\x00", "\ud800"]


def filler(payload):
    """Each text field gets as much of the payload as it takes, except the
    very long one, which must be refused whole."""
    if len(payload) > 1000:
        return lambda field: payload
    return lambda field: payload[: field.max_length].rstrip()


@pytest.mark.parametrize("payload", OWNER_PAYLOADS)
def test_section_text_takes_payloads_as_plain_text(seeded, payload):
    from core import serializers as s
    from core.models import Section
    from tests.shapes import sample

    section = seeded.post("/sections", {"type": "about", "title": "T"}).json()
    body = sample(s.SECTION_SHAPES["about"], filler(payload))

    saved = seeded.patch(f"/sections/{section['id']}", body)

    if stored_as_typed_or_refused(saved):
        assert seeded.get(f"/sections/{section['id']}").json()["draft"] == body
        assert Section.objects.get(id=section["id"]).draft == body
    else:
        assert Section.objects.get(id=section["id"]).draft["title"] == "T"
    assert_database_intact()


@pytest.mark.parametrize("payload", OWNER_PAYLOADS)
def test_item_text_takes_payloads_as_plain_text(seeded, payload):
    from core import serializers as s
    from core.models import SectionItem
    from tests.shapes import sample

    section = seeded.post("/sections", {"type": "projects", "title": "P"}).json()
    data = sample(s.ITEM_TYPES["projects"], filler(payload))

    added = seeded.post(f"/sections/{section['id']}/items", {"data": data})

    if stored_as_typed_or_refused(added):
        assert SectionItem.objects.get(id=added.json()["id"]).draft == data
        assert seeded.get(f"/items/{added.json()['id']}").json()["data"] == data
    else:
        assert SectionItem.objects.count() == 0
    assert_database_intact()


@pytest.mark.parametrize("payload", OWNER_PAYLOADS)
def test_settings_text_takes_payloads_as_plain_text(seeded, payload):
    from core import serializers as s
    from core.models import SiteSettings
    from tests.shapes import sample

    before = seeded.get("/settings").json()["draft"]
    body = sample(s.Settings, filler(payload))

    saved = seeded.patch("/settings", body)

    if stored_as_typed_or_refused(saved):
        assert seeded.get("/settings").json()["draft"] == body
    else:
        assert seeded.get("/settings").json()["draft"] == before
    assert SiteSettings.objects.count() == 1
    assert_database_intact()


@pytest.mark.parametrize("payload", OWNER_PAYLOADS)
@pytest.mark.parametrize("field", ["organisation", "notes"])
def test_contact_record_fields_take_payloads_as_plain_text(seeded, field, payload):
    from core.models import Contact
    from tests.conftest import new_message

    message = new_message(name="Rowan Ashdown", email="rowan@example.org")

    made = seeded.post("/contacts", {"message": str(message.id), field: payload})

    if stored_as_typed_or_refused(made):
        assert getattr(Contact.objects.get(), field) == payload
        read = seeded.get(f"/contacts/{made.json()['id']}").json()
        assert read[field] == payload
    else:
        assert Contact.objects.count() == 0
    assert_database_intact()
