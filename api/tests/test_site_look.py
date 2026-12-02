"""The look-and-feel options of the public site: closed lists, strict switches,
defaults equal to today's look, and the same write path as the other settings."""

import pytest
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import Client

from core import content, site_options
from core import serializers as s
from core.models import AuditLog

pytestmark = pytest.mark.django_db

TODAY = {
    "font_pair": "default",
    "heading_weight": "default",
    "text_size": "default",
    "border_weight": "default",
    "section_label": "numbered",
    "hero_text": "default",
    "show_stat_tiles": True,
    "show_skills_ticker": True,
    "show_side_tabs": True,
}
LISTS = {
    "font_pair": ["default", "fraunces-geist", "schibsted-jetbrains", "hanken-plex"],
    "heading_weight": ["default", "medium", "light"],
    "text_size": ["default", "large"],
    "border_weight": ["default", "fine", "bold"],
    "section_label": ["numbered", "plain", "none"],
    "hero_text": ["default", "compact", "large"],
}
SWITCHES = ["show_stat_tiles", "show_skills_ticker", "show_side_tabs"]
CHOICES = [(name, value) for name, values in LISTS.items() for value in values]


def draft():
    return content.site_settings().draft


def changes():
    return AuditLog.objects.filter(event="settings_changed").count()


def public():
    return Client().get("/api/v1/site", secure=True).json()


# Defaults


def test_the_defaults_are_todays_look(signed_in):
    body = signed_in.get("/settings").json()["draft"]

    assert {name: body[name] for name in TODAY} == TODAY
    assert site_options.DEFAULTS == TODAY
    assert {name: content.DEFAULT_SETTINGS[name] for name in TODAY} == TODAY


def test_the_lists_are_defined_once_and_the_serializer_uses_them():
    fields = s.Settings().fields

    assert {k: list(v) for k, v in site_options.CHOICES.items()} == LISTS
    assert list(site_options.FLAGS) == SWITCHES
    for name, values in LISTS.items():
        assert list(fields[name].choices) == values
        assert fields[name].required


# Lists


@pytest.mark.parametrize(("name", "value"), CHOICES)
def test_each_listed_value_is_accepted_and_audited(signed_in, name, value):
    before = changes()

    response = signed_in.patch("/settings", {name: value})

    assert response.status_code == 200, response.content
    assert response.json()["draft"][name] == value
    assert draft()[name] == value
    assert changes() == before + 1


@pytest.mark.parametrize("name", LISTS)
@pytest.mark.parametrize(
    "value",
    ["other", "", " ", "DEFAULT", "Default", " default", "default ", "default\n", None]
    + [3, True, ["default"], {"a": 1}],
)
def test_an_unlisted_value_is_refused_and_changes_nothing(signed_in, name, value):
    before, count = dict(draft()), changes()

    response = signed_in.patch("/settings", {name: value})

    assert response.status_code == 400
    assert name in response.json()["errors"]
    assert draft() == before
    assert changes() == count


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("font_pair", "Fraunces-Geist"),
        ("font_pair", " fraunces-geist"),
        ("font_pair", "fraunces_geist"),
        ("section_label", "Plain"),
        ("section_label", "NONE"),
        ("heading_weight", "Medium "),
        ("border_weight", "BOLD"),
        ("hero_text", "Compact"),
        ("text_size", "Large"),
    ],
)
def test_case_and_space_variants_are_not_tidied_up(signed_in, name, value):
    response = signed_in.patch("/settings", {name: value})

    assert response.status_code == 400
    assert draft()[name] == TODAY[name]


# Switches


@pytest.mark.parametrize("name", SWITCHES)
@pytest.mark.parametrize("value", [True, False])
def test_a_switch_takes_a_real_boolean(signed_in, name, value):
    response = signed_in.patch("/settings", {name: value})

    assert response.status_code == 200, response.content
    assert draft()[name] is value


@pytest.mark.parametrize("name", SWITCHES)
@pytest.mark.parametrize(
    "value", ["true", "false", "True", "False", "yes", "", 0, 1, None, [], [True]]
)
def test_a_switch_refuses_anything_else(signed_in, name, value):
    before, count = dict(draft()), changes()

    response = signed_in.patch("/settings", {name: value})

    assert response.status_code == 400
    assert name in response.json()["errors"]
    assert draft() == before
    assert changes() == count


# Partial updates


def test_a_partial_update_keeps_the_other_options(signed_in):
    signed_in.patch(
        "/settings",
        {"font_pair": "hanken-plex", "show_side_tabs": False, "hero_text": "large"},
    )

    signed_in.patch("/settings", {"section_label": "plain"})
    signed_in.patch("/settings", {"title": "Another title"})

    found = draft()
    assert found["font_pair"] == "hanken-plex"
    assert found["show_side_tabs"] is False
    assert found["hero_text"] == "large"
    assert found["section_label"] == "plain"
    assert found["title"] == "Another title"
    assert found["heading_weight"] == "default"
    assert found["show_stat_tiles"] is True


def test_a_change_to_another_part_of_the_settings_does_not_reset_an_option(signed_in):
    signed_in.patch("/settings", {"text_size": "large", "show_skills_ticker": False})

    signed_in.patch("/settings", {"showcase_layout": "train"})
    signed_in.post("/palettes/use", _palette_choice(draft()))

    found = draft()
    assert found["text_size"] == "large"
    assert found["show_skills_ticker"] is False


def _palette_choice(found):
    return {
        key: found[key]
        for key in ("palette_mode", "default_palette_id", "enabled_palette_ids")
    }


def test_an_unknown_option_name_is_refused(signed_in):
    response = signed_in.patch("/settings", {"font": "hanken-plex"})

    assert response.status_code == 400
    assert "font" not in draft()


# Who may write


def test_a_write_without_a_session_is_refused(api, passkey):
    response = api.patch("/settings", {"font_pair": "hanken-plex"})

    assert response.status_code == 401
    assert draft()["font_pair"] == "default"
    assert changes() == 0


def test_a_write_without_the_access_token_is_refused(signed_in):
    response = signed_in.patch(
        "/settings",
        {"font_pair": "hanken-plex"},
        headers={"Cf-Access-Jwt-Assertion": None},
    )

    assert response.status_code == 403
    assert draft()["font_pair"] == "default"
    assert changes() == 0


def test_a_write_without_the_csrf_token_is_refused(signed_in):
    response = signed_in.patch(
        "/settings", {"font_pair": "hanken-plex"}, headers={"X-CSRF-Token": None}
    )

    assert response.status_code in (400, 403)
    assert draft()["font_pair"] == "default"
    assert changes() == 0


def test_the_write_is_counted_against_the_admin_request_cap(signed_in, settings):
    settings.ADMIN_REQUESTS_PER_MINUTE = 3

    statuses = [
        signed_in.patch("/settings", {"hero_text": "compact"}).status_code
        for _ in range(4)
    ]

    assert 429 in statuses
    assert changes() == statuses.count(200)
    assert changes() < 4


def test_a_write_is_audited_once_with_the_settings_event(signed_in):
    signed_in.patch("/settings", {"font_pair": "hanken-plex"})

    entry = AuditLog.objects.order_by("-seq").first()
    assert entry.event == "settings_changed"
    assert changes() == 1


# The public site


def test_the_public_payload_carries_every_option(signed_in):
    values = {
        "font_pair": "schibsted-jetbrains",
        "heading_weight": "light",
        "text_size": "large",
        "border_weight": "bold",
        "section_label": "none",
        "hero_text": "compact",
        "show_stat_tiles": False,
        "show_skills_ticker": False,
        "show_side_tabs": False,
    }
    signed_in.patch("/settings", values)
    assert not set(values) & set(public()["settings"])

    published = signed_in.post("/settings/publish", {"confirm": True})

    assert published.status_code == 200, published.content
    live = public()["settings"]
    assert {name: live[name] for name in values} == values


def test_a_site_published_without_changes_carries_todays_look(signed_in):
    signed_in.post("/settings/publish", {"confirm": True})

    live = public()["settings"]

    assert {name: live[name] for name in TODAY} == TODAY


def test_options_wait_for_publish(signed_in):
    signed_in.post("/settings/publish", {"confirm": True})
    signed_in.patch("/settings", {"font_pair": "hanken-plex"})

    assert public()["settings"]["font_pair"] == "default"


# Migration 0026

BEFORE = [("core", "0025_alerts")]
AFTER = [("core", "0026_site_look_options")]


def migrate(target):
    executor = MigrationExecutor(connection)
    executor.loader.build_graph()
    executor.migrate(target)
    return executor.loader.project_state(target).apps


@pytest.fixture
def old_row():
    apps = migrate(BEFORE)
    model = apps.get_model("core", "SiteSettings")
    model.objects.all().delete()
    yield model
    migrate(AFTER)


def test_the_migration_adds_todays_look_and_keeps_everything_else(old_row):
    old_row.objects.create(
        draft={"title": "Draft", "contact_form": False},
        published={"title": "Live", "palettes": []},
    )

    row = migrate(AFTER).get_model("core", "SiteSettings").objects.get()

    assert row.draft == {"title": "Draft", "contact_form": False, **TODAY}
    assert row.published == {"title": "Live", "palettes": [], **TODAY}


def test_the_migration_leaves_an_empty_copy_empty(old_row):
    old_row.objects.create(draft={"title": "Draft"}, published={})

    row = migrate(AFTER).get_model("core", "SiteSettings").objects.get()

    assert row.published == {}
    assert row.draft["font_pair"] == "default"


def test_the_migration_does_not_overwrite_a_value_already_there(old_row):
    old_row.objects.create(draft={"font_pair": "hanken-plex"}, published={})

    row = migrate(AFTER).get_model("core", "SiteSettings").objects.get()

    assert row.draft["font_pair"] == "hanken-plex"


def test_the_migration_can_be_undone(old_row):
    old_row.objects.create(draft={"title": "Draft"}, published={"title": "Live"})
    migrate(AFTER)

    row = migrate(BEFORE).get_model("core", "SiteSettings").objects.get()

    assert row.draft == {"title": "Draft"}
    assert row.published == {"title": "Live"}
