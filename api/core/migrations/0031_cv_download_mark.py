from django.db import migrations, models


def mark_the_live_version(apps, schema_editor):
    """The live version was also the download until now, so it stays both."""
    CvVersion = apps.get_model("core", "CvVersion")
    CvVersion.objects.filter(is_live=True).update(is_download=True)


class Migration(migrations.Migration):
    dependencies = [
        ("core", "0030_auto_build"),
    ]

    operations = [
        migrations.AddField(
            model_name="cvversion",
            name="is_download",
            field=models.BooleanField(db_default=False, default=False),
        ),
        migrations.RunPython(mark_the_live_version, migrations.RunPython.noop),
        migrations.AddConstraint(
            model_name="cvversion",
            constraint=models.UniqueConstraint(
                condition=models.Q(("is_download", True)),
                fields=("is_download",),
                name="cv_versions_one_download",
            ),
        ),
    ]
