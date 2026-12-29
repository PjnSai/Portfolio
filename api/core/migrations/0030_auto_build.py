"""Add the private setting that turns automatic site builds on or off. Existing
rows keep building automatically."""

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("core", "0029_retention_defaults"),
    ]

    operations = [
        migrations.AddField(
            model_name="sitesettings",
            name="auto_build",
            field=models.BooleanField(default=True, db_default=True),
        ),
    ]
