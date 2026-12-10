"""Index the audit log by event and time, for the monthly build count
(core.deploy.counted_days). Only an index is added: the table, its rows and
the trigger that keeps it append-only are left as they are."""

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("core", "0027_more_palettes"),
    ]

    operations = [
        migrations.AddIndex(
            model_name="auditlog",
            index=models.Index(
                fields=["event", "created_at"], name="audit_event_created_idx"
            ),
        ),
    ]
