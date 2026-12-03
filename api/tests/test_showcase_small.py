"""The showcase choice for small screens: a carousel (today's look, the default)
or a grid. Optional, so a site saved before it existed needs no migration."""

import pytest
from django.core.management import call_command

from core import content
from core import serializers as s
from core.models import SiteSettings

pytestmark = pytest.mark.django_db


def draft():
    return SiteSettings.objects.get().draft


def test_the_choices_are_the_carousel_then_the_grid():
    assert s.SMALL_SCREENS == ("carousel", "grid")
    assert s.Settings().fields["showcase_small"].required is False


def test_new_settings_start_on_the_carousel(signed_in):
    body = signed_in.get("/settings").json()["draft"]

    assert body["showcase_small"] == "carousel"
    assert content.DEFAULT_SETTINGS["showcase_small"] == "carousel"
    assert body["showcase_layout"] == "ring"
    assert body["layout_switcher"] is False


@pytest.mark.parametrize("value", ["carousel", "grid"])
def test_each_choice_is_accepted(signed_in, value):
    response = signed_in.patch("/settings", {"showcase_small": value})

    assert response.status_code == 200, response.content
    assert response.json()["draft"]["showcase_small"] == value
    assert draft()["showcase_small"] == value


@pytest.mark.parametrize(
    "value",
    [
        "Grid",
        "GRID",
        " grid",
        "grid ",
        "grid\n",
        "grids",
        "small",
        "",
        None,
        3,
        ["grid"],
    ],
)
def test_only_the_exact_names_are_accepted(signed_in, value):
    response = signed_in.patch("/settings", {"showcase_small": value})

    assert response.status_code == 400
    assert "showcase_small" in response.json()["errors"]
    assert draft()["showcase_small"] == "carousel"


def test_a_near_name_for_the_key_is_refused(signed_in):
    response = signed_in.patch("/settings", {"showcase_small_screens": "grid"})

    assert response.status_code == 400
    assert "showcase_small_screens" in response.json()["errors"]


def test_the_choice_is_a_draft_until_published(signed_in, client):
    signed_in.patch("/settings", {"showcase_small": "grid"})

    assert draft()["showcase_small"] == "grid"
    assert "showcase_small" not in client.get("/api/v1/site").json()["settings"]

    signed_in.post("/settings/publish")

    assert client.get("/api/v1/site").json()["settings"]["showcase_small"] == "grid"


def test_publishing_new_settings_gives_visitors_the_carousel(signed_in, client):
    signed_in.post("/settings/publish")

    assert client.get("/api/v1/site").json()["settings"]["showcase_small"] == "carousel"


def test_the_choice_leaves_the_layout_and_the_visitor_switch_alone(signed_in):
    signed_in.patch("/settings", {"showcase_layout": "stack", "layout_switcher": True})
    signed_in.patch("/settings", {"showcase_small": "grid"})

    assert draft()["showcase_layout"] == "stack"
    assert draft()["layout_switcher"] is True
    assert draft()["showcase_small"] == "grid"


def test_a_site_saved_before_the_choice_existed_still_saves(signed_in, client):
    signed_in.get("/settings")
    row = SiteSettings.objects.get()
    del row.draft["showcase_small"]
    row.save(update_fields=["draft"])

    response = signed_in.patch("/settings", {"title": "Another title"})

    assert response.status_code == 200, response.content
    assert "showcase_small" not in draft()
    assert signed_in.post("/settings/publish").status_code == 200
    assert "showcase_small" not in client.get("/api/v1/site").json()["settings"]


def test_the_choice_needs_no_migration():
    call_command("makemigrations", "--check", "--dry-run", verbosity=0)
