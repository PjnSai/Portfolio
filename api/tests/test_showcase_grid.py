"""The Grid showcase layout: a normal choice beside the others, never a default."""

import pytest
from django.core.management import call_command

from core import serializers as s
from core.models import SiteSettings

pytestmark = pytest.mark.django_db


def test_the_layouts_are_the_four_old_ones_then_grid():
    assert s.LAYOUTS == ("ring", "vertical", "stack", "train", "grid")


def test_new_settings_still_start_on_the_ring_with_the_visitor_switch_off(signed_in):
    draft = signed_in.get("/settings").json()["draft"]

    assert draft["showcase_layout"] == "ring"
    assert draft["layout_switcher"] is False


def test_grid_is_a_draft_until_published(signed_in, client):
    signed_in.patch("/settings", {"showcase_layout": "grid"})

    assert SiteSettings.objects.get().draft["showcase_layout"] == "grid"
    assert "showcase_layout" not in client.get("/api/v1/site").json()["settings"]

    signed_in.post("/settings/publish")

    assert client.get("/api/v1/site").json()["settings"]["showcase_layout"] == "grid"


def test_grid_can_be_chosen_and_left_again(signed_in, client):
    signed_in.patch("/settings", {"showcase_layout": "grid"})
    signed_in.patch("/settings", {"showcase_layout": "stack"})
    signed_in.post("/settings/publish")

    assert client.get("/api/v1/site").json()["settings"]["showcase_layout"] == "stack"


def test_choosing_grid_leaves_the_visitor_switch_alone(signed_in):
    signed_in.patch("/settings", {"layout_switcher": True})
    signed_in.patch("/settings", {"showcase_layout": "grid"})

    draft = SiteSettings.objects.get().draft

    assert draft["layout_switcher"] is True
    assert draft["showcase_layout"] == "grid"


@pytest.mark.parametrize(
    "value", ["Grid", "GRID", " grid", "grid ", "grid\n", "grids", "gri"]
)
def test_only_the_exact_name_is_accepted(signed_in, value):
    response = signed_in.patch("/settings", {"showcase_layout": value})

    assert response.status_code == 400
    assert "showcase_layout" in response.json()["errors"]
    assert SiteSettings.objects.get().draft["showcase_layout"] == "ring"


def test_the_layout_names_need_no_migration():
    call_command("makemigrations", "--check", "--dry-run", verbosity=0)
