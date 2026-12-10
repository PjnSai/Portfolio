"""One ceiling for images and CV versions together, trash included."""

import pytest

from config import limits
from core import library, media
from core.models import CvVersion, Media
from tests import pdfs, test_cv_upload, test_media

pytestmark = pytest.mark.django_db

MESSAGE = "The library is full. Empty the trash or delete something."


@pytest.fixture(autouse=True)
def stores(settings, tmp_path):
    settings.MEDIA_STORAGE = "local"
    settings.MEDIA_ROOT = tmp_path / "media"
    settings.CV_ROOT = tmp_path / "cv"
    settings.MEDIA_MAX_BYTES = 300_000
    settings.CV_MAX_BYTES = limits.CV_MAX_BYTES
    return tmp_path


def photo(colour=(200, 80, 20)):
    return test_media.picture(size=(900, 600), colour=colour)


def add_image(api, data=None):
    response = test_media.upload(api, data or photo())
    assert response.status_code == 201, response.content
    return response.json()


def size_of(data):
    return sum(len(body) for _, _, body in media.sizes(data))


def refusal(response):
    return response.json()["errors"]["file"][0]


def test_the_default_ceiling_is_one_gigabyte(settings):
    assert settings.LIBRARY_MAX_BYTES == limits.LIBRARY_MAX_BYTES == 1024**3


def test_the_library_adds_up_every_size_of_every_image(signed_in):
    item = add_image(signed_in)

    assert library.used_bytes() == sum(v["size"] for v in item["variants"])
    assert library.used_bytes() > item["size"]


def test_an_upload_at_the_ceiling_is_refused_and_nothing_is_stored(
    signed_in, settings, stores
):
    add_image(signed_in)
    settings.LIBRARY_MAX_BYTES = library.used_bytes()
    before = test_media.stored_files(stores / "media")

    response = test_media.upload(signed_in, photo((10, 90, 200)))

    assert response.status_code == 409
    assert refusal(response) == MESSAGE
    assert Media.objects.count() == 1
    assert test_media.stored_files(stores / "media") == before


def test_an_upload_that_just_fits_is_accepted(signed_in, settings):
    add_image(signed_in)
    second = photo((10, 90, 200))
    settings.LIBRARY_MAX_BYTES = library.used_bytes() + size_of(second)

    response = test_media.upload(signed_in, second)

    assert response.status_code == 201, response.content
    assert library.used_bytes() == settings.LIBRARY_MAX_BYTES


def test_an_upload_one_byte_over_is_refused(signed_in, settings):
    add_image(signed_in)
    second = photo((10, 90, 200))
    settings.LIBRARY_MAX_BYTES = library.used_bytes() + size_of(second) - 1

    response = test_media.upload(signed_in, second)

    assert response.status_code == 409
    assert Media.objects.count() == 1


def test_trash_counts_until_it_is_purged(signed_in, settings):
    item = add_image(signed_in)
    assert signed_in.post(f"/media/{item['id']}/trash").status_code == 200
    settings.LIBRARY_MAX_BYTES = library.used_bytes()
    assert library.used_bytes() > 0

    response = test_media.upload(signed_in, photo((10, 90, 200)))

    assert response.status_code == 409
    assert refusal(response) == MESSAGE
    assert Media.objects.count() == 1


def test_emptying_the_trash_makes_room_again(signed_in, settings):
    item = add_image(signed_in)
    signed_in.post(f"/media/{item['id']}/trash")
    second = photo((10, 90, 200))
    settings.LIBRARY_MAX_BYTES = library.used_bytes() + size_of(second) - 1
    assert test_media.upload(signed_in, second).status_code == 409
    Media.objects.all().delete()

    assert test_media.upload(signed_in, second).status_code == 201


def test_a_cv_version_counts_against_the_same_ceiling(elevated, settings):
    assert test_cv_upload.upload(elevated, pdfs.GOOD).status_code == 201
    settings.LIBRARY_MAX_BYTES = library.used_bytes()
    assert library.used_bytes() == len(pdfs.GOOD)

    response = test_media.upload(elevated, photo())

    assert response.status_code == 409
    assert refusal(response) == MESSAGE
    assert Media.objects.count() == 0


def test_a_cv_save_at_the_ceiling_is_refused_and_nothing_is_stored(
    elevated, settings, stores
):
    add_image(elevated)
    settings.LIBRARY_MAX_BYTES = library.used_bytes() + len(pdfs.GOOD) - 1

    response = test_cv_upload.upload(elevated, pdfs.GOOD)

    assert response.status_code == 409
    assert refusal(response) == MESSAGE
    assert CvVersion.objects.count() == 0
    assert test_cv_upload.stored_files(stores / "cv") == []


def test_a_cv_save_that_just_fits_is_accepted(elevated, settings):
    add_image(elevated)
    settings.LIBRARY_MAX_BYTES = library.used_bytes() + len(pdfs.GOOD)

    response = test_cv_upload.upload(elevated, pdfs.GOOD)

    assert response.status_code == 201, response.content
    assert library.used_bytes() == settings.LIBRARY_MAX_BYTES


def test_nothing_is_deleted_to_make_room(elevated, settings):
    add_image(elevated)
    test_cv_upload.upload(elevated, pdfs.GOOD)
    settings.LIBRARY_MAX_BYTES = 1

    test_media.upload(elevated, photo((10, 90, 200)))
    test_cv_upload.upload(elevated, pdfs.GOOD)

    assert Media.objects.count() == 1
    assert CvVersion.objects.count() == 1


def test_the_refusal_is_a_field_error_the_admin_already_shows(elevated, settings):
    settings.LIBRARY_MAX_BYTES = 1

    response = test_cv_upload.upload(elevated, pdfs.GOOD)

    assert response.json()["detail"] == "Some fields need changing."
