"""One ceiling for everything the owner uploads: every size of every image and
every CV version, trash included until it is purged. Nothing is deleted to
make room; an upload that would pass the ceiling is refused."""

from django.conf import settings
from django.db.models import Sum

from core.models import CvVersion, Media

FULL = "The library is full. Empty the trash or delete something."


class Full(Exception):
    pass


def used_bytes():
    images = sum(
        entry.get("size", 0)
        for variants in Media.objects.values_list("variants", flat=True)
        for entry in variants
    )
    cvs = CvVersion.objects.aggregate(total=Sum("size"))["total"] or 0
    return images + cvs


def check(extra):
    """Raise Full unless `extra` more bytes still fit under the ceiling."""
    if used_bytes() + extra > settings.LIBRARY_MAX_BYTES:
        raise Full
