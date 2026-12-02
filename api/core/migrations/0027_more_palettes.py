"""Add the presets "Cool and teal" and "Ink and brass".

They are listed between Graphite and signal green and Original, are not enabled
and are not the default: the owner switches them on in the admin. The data is
written out here, as in 0010, so later code changes cannot change it."""

from datetime import timedelta

from django.db import migrations
from django.utils import timezone

WHITE = "#FFFFFF"
GRAPHITE = "278c9728-1a8b-4f09-bec6-dbae84b35ed6"
ORIGINAL = "b399fb8f-5de4-462d-98f5-a81bf8046a6f"
COOL_AND_TEAL = "1576303e-c62b-427e-b1eb-9e1cf59d2176"
INK_AND_BRASS = "3edfef96-655e-497a-ba4c-8ea5f5ef09af"


def slots(bg, ink, surface, primary, on_primary, *accents):
    found = {
        "bg": bg,
        "ink": ink,
        "surface": surface,
        "primary": primary,
        "on_primary": on_primary,
    }
    for n in range(4):
        found[f"accent_{n + 1}"] = accents[2 * n]
        found[f"on_accent_{n + 1}"] = accents[2 * n + 1]
    return found


# fmt: off
PRESETS = (
    (COOL_AND_TEAL, "Cool and teal",
     slots("#F2F4F5", "#0E1A24", "#FAFBFB", "#0B6E8A", WHITE,
           "#0B6E8A", WHITE, "#B5552E", WHITE,
           "#4C6A3D", WHITE, "#5A5F8C", WHITE),
     slots("#0E161D", "#E8EEF1", "#16212A", "#3FB0CF", "#0E161D",
           "#3FB0CF", "#0E161D", "#E08B63", "#0E161D",
           "#93BD80", "#0E161D", "#A3A8DB", "#0E161D")),
    (INK_AND_BRASS, "Ink and brass",
     slots("#F6F3EC", "#14120E", "#FDFBF6", "#AE7F1C", "#14120E",
           "#14120E", "#F6F3EC", "#C9A24A", "#14120E",
           "#5F625C", WHITE, "#3F6078", WHITE),
     slots("#101214", "#ECEDEA", "#171A1C", "#D9A441", "#101214",
           "#ECEDEA", "#101214", "#EBCB8B", "#101214",
           "#8C8F8A", "#101214", "#7FA0B5", "#101214")),
)
# fmt: on


def forwards(apps, schema_editor):
    Palette = apps.get_model("core", "Palette")
    graphite = Palette.objects.filter(id=GRAPHITE).first()
    original = Palette.objects.filter(id=ORIGINAL).first()
    # Palettes list by created_at, so the new rows take the gap between the two
    # presets they sit between, in thirds.
    if graphite is not None and original is not None:
        step = (original.created_at - graphite.created_at) / (len(PRESETS) + 1)
        start = graphite.created_at
    else:
        step = timedelta(milliseconds=250)
        start = timezone.now()
    for place, (palette_id, name, light, dark) in enumerate(PRESETS, start=1):
        Palette.objects.create(
            id=palette_id,
            name=name,
            kind="preset",
            light=light,
            dark=dark,
            created_at=start + step * place,
        )


def backwards(apps, schema_editor):
    Palette = apps.get_model("core", "Palette")
    Palette.objects.filter(id__in=[p[0] for p in PRESETS]).delete()


class Migration(migrations.Migration):
    dependencies = [("core", "0026_site_look_options")]

    operations = [migrations.RunPython(forwards, backwards)]
