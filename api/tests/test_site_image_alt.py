"""Every image slot in the published site document carries alt text."""

import pytest

from tests import test_media

pytestmark = pytest.mark.django_db

SITE = "/api/v1/site"


@pytest.fixture(autouse=True)
def media_root(settings, tmp_path):
    settings.MEDIA_STORAGE = "local"
    settings.MEDIA_ROOT = tmp_path / "media"
    settings.MEDIA_MAX_BYTES = 300_000


def slots(value, found):
    """Every image slot (a dict with media and alt) anywhere in the document."""
    if isinstance(value, dict):
        if {"media", "alt"} <= set(value):
            found.append(value)
        for child in value.values():
            slots(child, found)
    elif isinstance(value, list):
        for child in value:
            slots(child, found)
    return found


def test_every_published_image_slot_has_alt_text(signed_in, client):
    image = test_media.upload(signed_in, test_media.picture(), alt="A desk").json()
    about = signed_in.post("/sections", {"type": "about", "title": "About"}).json()
    signed_in.patch(
        f"/sections/{about['id']}",
        {"photo": {"media": image["id"], "alt": "Portrait at a desk"}},
    )
    projects = signed_in.post(
        "/sections", {"type": "projects", "title": "Projects"}
    ).json()
    signed_in.post(
        f"/sections/{projects['id']}/items",
        {
            "data": {
                "title": "Ledger",
                "summary": "A small accounting tool.",
                "images": [
                    {"media": image["id"], "alt": "The ledger screen", "caption": ""}
                ],
            }
        },
    )
    gallery = signed_in.post(
        "/sections", {"type": "gallery", "title": "Gallery"}
    ).json()
    signed_in.post(
        f"/sections/{gallery['id']}/items",
        {"data": {"media": image["id"], "alt": "Work in progress", "caption": ""}},
    )
    for section in (about, projects, gallery):
        assert signed_in.post(f"/sections/{section['id']}/publish").status_code == 200

    document = client.get(SITE).json()
    found = slots(document["sections"], [])

    assert len(found) >= 3
    assert all(slot["media"] in document["media"] for slot in found)
    assert all(isinstance(slot["alt"], str) and slot["alt"].strip() for slot in found)
