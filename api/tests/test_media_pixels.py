"""Pixel limits for images: JPEG has its own, PNG and WebP keep the standard
one, the size is read from the header before anything is decoded, and a large
JPEG is read at a reduced size so it never sits in memory at full size."""

import io
import os
import subprocess
import sys
from functools import cache
from pathlib import Path

import pytest
from PIL import Image

from config import limits
from core import media
from core.models import Media
from tests.test_media import camera_exif, stored_files, upload

pytestmark = pytest.mark.django_db

API_DIR = Path(__file__).resolve().parent.parent
WIDTH = 6000


@pytest.fixture(autouse=True)
def media_root(settings, tmp_path):
    settings.MEDIA_STORAGE = "local"
    settings.MEDIA_ROOT = tmp_path / "media"
    settings.MEDIA_MAX_BYTES = 2_000_000
    return settings.MEDIA_ROOT


@cache
def flat(kind, width, height, orientation=None):
    buffer = io.BytesIO()
    options = {"quality": 70} if kind == "JPEG" else {}
    if orientation is not None:
        options["exif"] = camera_exif(orientation)
    Image.new("RGB", (width, height), (200, 80, 20)).save(buffer, kind, **options)
    return buffer.getvalue()


def rows_for(pixels):
    """Image height that gives just this many pixels at WIDTH wide."""
    assert pixels % WIDTH == 0
    return pixels // WIDTH


def test_a_jpeg_just_over_the_jpeg_limit_is_refused(signed_in, media_root):
    height = rows_for(limits.MEDIA_MAX_PIXELS_JPEG) + 1

    response = upload(signed_in, flat("JPEG", WIDTH, height))

    assert response.status_code == 400
    assert "megapixels" in response.json()["errors"]["file"][0]
    assert Media.objects.count() == 0
    assert stored_files(media_root) == []


def test_a_jpeg_at_the_jpeg_limit_is_accepted(signed_in):
    height = rows_for(limits.MEDIA_MAX_PIXELS_JPEG)

    response = upload(signed_in, flat("JPEG", WIDTH, height))

    assert response.status_code == 201, response.content
    item = response.json()
    assert [v["width"] for v in item["variants"]] == [480, 960, 1600]
    assert (item["width"], item["height"]) == (1600, round(1600 * height / WIDTH))


def test_a_30_megapixel_jpeg_is_accepted_when_the_jpeg_limit_is_raised(
    signed_in, settings
):
    settings.MEDIA_MAX_PIXELS_JPEG = 40_000_000
    data = flat("JPEG", WIDTH, 5000)

    response = upload(signed_in, data)

    assert response.status_code == 201, response.content
    item = response.json()
    assert (item["width"], item["height"]) == (1600, 1333)
    assert [v["width"] for v in item["variants"]] == [480, 960, 1600]


def test_a_png_over_the_standard_limit_is_refused_even_when_the_jpeg_limit_is_raised(
    signed_in, settings, media_root
):
    settings.MEDIA_MAX_PIXELS_JPEG = 40_000_000
    height = rows_for(limits.MEDIA_MAX_PIXELS) + 1

    response = upload(signed_in, flat("PNG", WIDTH, height), name="photo.png")

    assert response.status_code == 400
    assert "megapixels" in response.json()["errors"]["file"][0]
    assert Media.objects.count() == 0
    assert stored_files(media_root) == []


def test_the_message_names_the_limit_that_applies(signed_in, settings):
    settings.MEDIA_MAX_PIXELS_JPEG = 8_000_000

    jpeg = upload(signed_in, flat("JPEG", WIDTH, 2000))
    png = upload(signed_in, flat("PNG", WIDTH, 4001), name="photo.png")

    assert "under 8 megapixels" in jpeg.json()["errors"]["file"][0]
    assert "under 24 megapixels" in png.json()["errors"]["file"][0]


def test_png_and_webp_always_use_the_standard_limit(settings):
    settings.MEDIA_MAX_PIXELS_JPEG = 40_000_000

    assert media.max_pixels("PNG") == settings.MEDIA_MAX_PIXELS
    assert media.max_pixels("WEBP") == settings.MEDIA_MAX_PIXELS
    assert media.max_pixels("JPEG") == 40_000_000


def test_the_jpeg_setting_can_never_pass_the_ceiling(signed_in, settings, monkeypatch):
    settings.MEDIA_MAX_PIXELS_JPEG = 10**9
    monkeypatch.setattr(limits, "JPEG_PIXELS_CEILING", 1000)

    assert media.max_pixels("JPEG") == 1000
    assert upload(signed_in, flat("JPEG", 40, 30)).status_code == 400
    assert upload(signed_in, flat("JPEG", 40, 25)).status_code == 201


def test_the_ceiling_is_fifty_megapixels_whatever_the_setting(settings):
    settings.MEDIA_MAX_PIXELS_JPEG = 10**9

    assert media.max_pixels("JPEG") == limits.JPEG_PIXELS_CEILING == 50_000_000


def test_the_size_is_checked_before_anything_is_decoded(signed_in, monkeypatch):
    def never(self, *args, **kwargs):
        raise AssertionError("decoded before the size check")

    monkeypatch.setattr(Image.Image, "load", never)
    monkeypatch.setattr(Image.Image, "draft", never)
    height = rows_for(limits.MEDIA_MAX_PIXELS_JPEG) + 1

    response = upload(signed_in, flat("JPEG", WIDTH, height))

    assert response.status_code == 400


def test_a_rotated_photo_keeps_the_full_stored_width(signed_in):
    data = flat("JPEG", WIDTH, 4000, 6)

    item = upload(signed_in, data).json()

    assert (item["width"], item["height"]) == (1600, 2400)


# Peak memory of the decode, measured in a fresh process: Pillow keeps pixels
# outside the Python allocator, so tracemalloc cannot see them.

MEASURE = """
import os, sys
os.environ["DJANGO_SETTINGS_MODULE"] = "tests.settings"
import django
django.setup()
from django.conf import settings
from core import media

def peak():
    if sys.platform == "win32":
        import ctypes, ctypes.wintypes as wt
        class Counters(ctypes.Structure):
            _fields_ = [("cb", wt.DWORD), ("faults", wt.DWORD),
                        ("peak", ctypes.c_size_t), ("now", ctypes.c_size_t),
                        ("rest", ctypes.c_size_t * 6)]
        kernel, psapi = ctypes.WinDLL("kernel32"), ctypes.WinDLL("psapi")
        kernel.GetCurrentProcess.restype = ctypes.c_void_p
        psapi.GetProcessMemoryInfo.argtypes = [
            ctypes.c_void_p, ctypes.POINTER(Counters), wt.DWORD]
        c = Counters()
        c.cb = ctypes.sizeof(c)
        psapi.GetProcessMemoryInfo(kernel.GetCurrentProcess(), ctypes.byref(c), c.cb)
        return c.peak
    import resource
    used = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return used if sys.platform == "darwin" else used * 1024

data = open(sys.argv[1], "rb").read()
settings.MEDIA_MAX_BYTES = 10**9
settings.MEDIA_MAX_PIXELS_JPEG = 40_000_000
before = peak()
image = media._decode(data)
print(peak() - before, image.width, image.height)
"""

# Measured on a 6000 x 5000 JPEG: about 143 MB more at the peak with the
# reduced read, about 572 MB without it. The bound sits between the two.
MEMORY_BOUND = 300 * 1024 * 1024


def test_decoding_a_30_megapixel_jpeg_stays_small(tmp_path):
    path = tmp_path / "big.jpg"
    path.write_bytes(flat("JPEG", WIDTH, 5000))

    result = subprocess.run(  # noqa: S603 - our own interpreter and script.
        [sys.executable, "-c", MEASURE, str(path)],
        cwd=API_DIR,
        env={**os.environ, "PYTHONPATH": str(API_DIR)},
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )

    assert result.returncode == 0, result.stderr[-800:]
    grown, width, height = (int(v) for v in result.stdout.split()[-3:])
    print(f"peak memory growth of the decode: {grown / 1024 / 1024:.0f} MB")
    assert width >= 1600 and height >= 1333
    assert width < WIDTH
    assert grown < MEMORY_BOUND
