"""Migration 0027 adds the presets "Cool and teal" and "Ink and brass" without
touching the five that were there, the default, the enabled list or the mode."""

import copy
import importlib

import pytest
from django.db import connection
from django.db.migrations.executor import MigrationExecutor

from core import theme
from core.models import Palette

pytestmark = pytest.mark.django_db

BEFORE = [("core", "0026_site_look_options")]
AFTER = [("core", "0027_more_palettes")]

INK_AND_SIGNAL_RED = "0c63ed98-cf1f-4c4d-945f-8725c81ab5b4"
FOREST_GREEN_AND_INK = "bf7b0ec6-833c-4f4c-be66-03ce086e298a"
OXBLOOD_AND_STONE = "f99b8d9e-fcd4-48cd-8a28-6d9379eae11d"
GRAPHITE_AND_SIGNAL_GREEN = "278c9728-1a8b-4f09-bec6-dbae84b35ed6"
COOL_AND_TEAL = "1576303e-c62b-427e-b1eb-9e1cf59d2176"
INK_AND_BRASS = "3edfef96-655e-497a-ba4c-8ea5f5ef09af"
ORIGINAL = "b399fb8f-5de4-462d-98f5-a81bf8046a6f"

ORDER = [
    INK_AND_SIGNAL_RED,
    FOREST_GREEN_AND_INK,
    OXBLOOD_AND_STONE,
    GRAPHITE_AND_SIGNAL_GREEN,
    COOL_AND_TEAL,
    INK_AND_BRASS,
    ORIGINAL,
]
OLD_FIVE = [i for i in ORDER if i not in (COOL_AND_TEAL, INK_AND_BRASS)]
NEW_TWO = [COOL_AND_TEAL, INK_AND_BRASS]

FIELDS = (
    "id",
    "name",
    "kind",
    "light",
    "dark",
    "created_at",
    "updated_at",
    "trashed_at",
)


def migrate(target):
    executor = MigrationExecutor(connection)
    executor.loader.build_graph()
    executor.migrate(target)
    return executor.loader.project_state(target).apps


@pytest.fixture
def at_before():
    apps = migrate(BEFORE)
    yield apps
    migrate(MigrationExecutor(connection).loader.graph.leaf_nodes())


def snapshot(model, ids):
    return {
        str(row["id"]): row for row in model.objects.filter(id__in=ids).values(*FIELDS)
    }


def listed():
    return [str(p.id) for p in Palette.objects.filter(kind="preset")]


def test_the_two_presets_exist_with_thirteen_slots_in_each_mode():
    for palette_id, name in (
        (COOL_AND_TEAL, "Cool and teal"),
        (INK_AND_BRASS, "Ink and brass"),
    ):
        found = Palette.objects.get(id=palette_id)

        assert found.name == name
        assert found.kind == "preset"
        assert found.trashed_at is None
        for mode in theme.MODES:
            colours = getattr(found, mode)
            assert len(colours) == 13
            assert set(colours) == set(theme.SLOTS)
            for value in colours.values():
                assert len(value) == 7
                assert value.startswith("#")
                assert value == value.upper()


@pytest.mark.parametrize("palette_id", NEW_TWO)
@pytest.mark.parametrize("mode", theme.MODES)
def test_the_two_presets_pass_the_contrast_checker(palette_id, mode):
    colours = getattr(Palette.objects.get(id=palette_id), mode)

    assert theme.failures(mode, colours) == []
    assert theme.contrast(colours["ink"], colours["bg"]) >= 3


def test_cool_and_teal_light_uses_the_sampled_values():
    light = Palette.objects.get(id=COOL_AND_TEAL).light

    assert light["bg"] == "#F2F4F5"
    assert light["surface"] == "#FAFBFB"
    assert light["ink"] == "#0E1A24"
    assert light["primary"] == "#0B6E8A"
    assert [light[f"accent_{n}"] for n in theme.ACCENTS] == [
        "#0B6E8A",
        "#B5552E",
        "#4C6A3D",
        "#5A5F8C",
    ]


def test_ink_and_brass_dark_uses_the_sampled_values():
    dark = Palette.objects.get(id=INK_AND_BRASS).dark

    assert dark["bg"] == "#101214"
    assert dark["surface"] == "#171A1C"
    assert dark["ink"] == "#ECEDEA"
    assert dark["primary"] == "#D9A441"
    assert dark["on_primary"] == dark["bg"]


def test_all_seven_presets_are_listed_in_the_agreed_order():
    assert listed() == ORDER


def test_the_admin_list_returns_the_same_order(signed_in):
    answer = signed_in.get("/palettes").json()

    assert [p["id"] for p in answer["palettes"]] == ORDER
    assert answer["default_palette_id"] == INK_AND_SIGNAL_RED
    assert answer["enabled_palette_ids"] == [INK_AND_SIGNAL_RED]
    assert answer["palette_mode"] == "fixed"


def test_the_migration_adds_nothing_to_the_settings_and_leaves_the_old_five(at_before):
    Palette_ = at_before.get_model("core", "Palette")
    Settings = at_before.get_model("core", "SiteSettings")
    Settings.objects.all().delete()
    draft = {
        "title": "T",
        "palette_mode": "rotate",
        "default_palette_id": INK_AND_SIGNAL_RED,
        "enabled_palette_ids": [INK_AND_SIGNAL_RED, ORIGINAL],
    }
    published = {
        **draft,
        "palettes": [{"id": ORIGINAL, "name": "Original", "light": {}, "dark": {}}],
    }
    Settings.objects.create(
        draft=copy.deepcopy(draft), published=copy.deepcopy(published)
    )
    old_rows = snapshot(Palette_, OLD_FIVE)
    assert sorted(old_rows) == sorted(OLD_FIVE)
    assert not Palette_.objects.filter(id__in=NEW_TWO).exists()

    apps = migrate(AFTER)

    row = apps.get_model("core", "SiteSettings").objects.get()
    assert row.draft == draft
    assert row.published == published
    new_model = apps.get_model("core", "Palette")
    assert snapshot(new_model, OLD_FIVE) == old_rows
    assert new_model.objects.count() == 7


def test_the_migration_reverses_and_only_removes_its_two(at_before):
    old_rows = snapshot(at_before.get_model("core", "Palette"), OLD_FIVE)
    migrate(AFTER)
    assert Palette.objects.filter(id__in=NEW_TWO).count() == 2

    apps = migrate(BEFORE)

    model = apps.get_model("core", "Palette")
    assert not model.objects.filter(id__in=NEW_TWO).exists()
    assert snapshot(model, OLD_FIVE) == old_rows
    assert model.objects.count() == 5

    migrate(AFTER)
    assert listed() == ORDER


def test_the_first_five_presets_keep_their_colours():
    migration = importlib.import_module("core.migrations.0010_palette_data")
    expected = {
        palette_id: (name, light, dark)
        for palette_id, name, light, dark in migration.PRESETS
    }
    # 0011 put the Original light primary back to the original orange.
    name, light, dark = expected[ORIGINAL]
    expected[ORIGINAL] = (name, {**light, "primary": "#FF5A1F"}, dark)

    for palette_id in OLD_FIVE:
        found = Palette.objects.get(id=palette_id)
        assert (found.name, found.light, found.dark) == expected[palette_id]
        assert found.kind == "preset"
