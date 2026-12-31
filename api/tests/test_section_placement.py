"""Where a section shows: on the home page or on a page of its own."""

import pytest

from core.models import Section

pytestmark = pytest.mark.django_db

PLACED = ("about", "experience", "education", "skills", "text", "gallery")
FIXED = ("hero", "projects", "contact", "links")
VALUES = ("home", "page", "page_link")


def add(api, kind="experience"):
    response = api.post("/sections", {"type": kind, "title": "Work"})
    assert response.status_code == 201, response.content
    return f"/sections/{response.json()['id']}"


def publish(api, path):
    response = api.post(f"{path}/publish")
    assert response.status_code == 200, response.content


def published(client):
    return client.get("/api/v1/site").json()["sections"]


@pytest.mark.parametrize("value", VALUES)
@pytest.mark.parametrize("kind", PLACED)
def test_each_value_is_kept_for_the_types_that_have_the_choice(signed_in, kind, value):
    path = add(signed_in, kind)

    response = signed_in.patch(path, {"placement": value})

    assert response.status_code == 200, response.content
    assert response.json()["draft"]["placement"] == value


@pytest.mark.parametrize("value", VALUES)
@pytest.mark.parametrize("kind", FIXED)
def test_the_other_types_refuse_it(signed_in, kind, value):
    path = add(signed_in, kind)

    response = signed_in.patch(path, {"placement": value})

    assert response.status_code == 400
    assert "placement" in response.json()["errors"]
    assert "placement" not in Section.objects.get().draft


@pytest.mark.parametrize(
    "value",
    ["", "Page", " page", "menu", "page-link", None, True, 1, ["page"], {"page": 1}],
)
def test_anything_else_is_refused(signed_in, value):
    path = add(signed_in)

    response = signed_in.patch(path, {"placement": value})

    assert response.status_code == 400
    assert "placement" in response.json()["errors"]
    assert "placement" not in Section.objects.get().draft


@pytest.mark.parametrize("kind", PLACED)
def test_a_section_without_it_stays_as_it_was(signed_in, client, kind):
    path = add(signed_in, kind)
    publish(signed_in, path)
    before = Section.objects.get()
    site = client.get("/api/v1/site").content

    response = signed_in.patch(path, {"title": "Work", "body": ""})

    after = Section.objects.get()
    assert response.json()["unpublished_changes"] is False
    assert after.draft == before.draft == {"title": "Work", "body": ""}
    assert after.published == before.published
    assert "placement" not in after.published
    assert client.get("/api/v1/site").content == site


def test_it_reaches_the_public_site_only_on_publish(signed_in, client):
    path = add(signed_in)
    publish(signed_in, path)

    changed = signed_in.patch(path, {"placement": "page_link"}).json()

    assert changed["unpublished_changes"] is True
    assert changed["placement"] is None
    assert "placement" not in published(client)[0]

    publish(signed_in, path)

    assert published(client)[0]["placement"] == "page_link"
    assert signed_in.get("/sections").json()["results"][0]["placement"] == "page_link"


def test_an_earlier_version_brings_its_choice_back(signed_in):
    path = add(signed_in)
    signed_in.patch(path, {"placement": "page"})
    publish(signed_in, path)
    signed_in.patch(path, {"placement": "home"})
    publish(signed_in, path)

    restored = signed_in.post(f"{path}/revisions/1/restore")

    assert restored.json()["draft"]["placement"] == "page"


@pytest.mark.parametrize("value", VALUES)
def test_a_hidden_section_stays_out_whatever_it_says(signed_in, client, value):
    path = add(signed_in)
    signed_in.patch(path, {"placement": value})
    publish(signed_in, path)
    assert len(published(client)) == 1

    signed_in.post(f"{path}/visibility", {"visible": False})

    assert published(client) == []
