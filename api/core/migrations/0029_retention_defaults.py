"""The default retention periods for a new settings row follow config.limits:
14 days for spam and 90 for other messages. The numbers are written out here,
so later changes to the limits cannot change what this migration did. Stored
rows keep the periods they hold."""

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("core", "0028_audit_event_created_index"),
    ]

    operations = [
        migrations.AlterField(
            model_name="sitesettings",
            name="retention_spam_days",
            field=models.PositiveIntegerField(default=14),
        ),
        migrations.AlterField(
            model_name="sitesettings",
            name="retention_message_days",
            field=models.PositiveIntegerField(default=90),
        ),
    ]
