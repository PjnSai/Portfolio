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


def test_application_code_has_no_hand_written_sql():
    source = Path(__file__).resolve().parent.parent
    pattern = re.compile(r"\.(raw|extra|cursor)\(|RawSQL|\.execute\(")
    offenders = [
        f"{path.name}:{number}"
        for folder in ("core", "config")
        for path in (source / folder).rglob("*.py")
        if "migrations" not in path.parts
        for number, line in enumerate(path.read_text().splitlines(), 1)
        if pattern.search(line)
    ]

    assert offenders == []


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
