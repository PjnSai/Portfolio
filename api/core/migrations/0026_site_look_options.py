"""Add the look-and-feel options to the stored site settings.

Every value is today's look, so an existing site changes in no way. The values
are written out here rather than imported, so later code changes cannot change
what this migration did. A copy that is still empty (never published) stays
empty."""

from django.db import migrations

DEFAULTS = {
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


def forwards(apps, schema_editor):
    SiteSettings = apps.get_model("core", "SiteSettings")
    for row in SiteSettings.objects.all():
        if row.draft:
            row.draft = {**DEFAULTS, **row.draft}
        if row.published:
            row.published = {**DEFAULTS, **row.published}
        row.save(update_fields=["draft", "published"])


def backwards(apps, schema_editor):
    SiteSettings = apps.get_model("core", "SiteSettings")
    for row in SiteSettings.objects.all():
        row.draft = {k: v for k, v in row.draft.items() if k not in DEFAULTS}
        row.published = {k: v for k, v in row.published.items() if k not in DEFAULTS}
        row.save(update_fields=["draft", "published"])


class Migration(migrations.Migration):
    dependencies = [("core", "0025_alerts")]

    operations = [migrations.RunPython(forwards, backwards)]
