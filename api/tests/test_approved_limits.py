"""Every approved number, written out as a plain literal. Changing one in
config/limits.py fails here until this file is changed on purpose, with the
reason in the same commit."""

import pytest
from django.conf import settings

from config import limits
from core import (
    abuse,
    blocklist,
    contact_views,
    content,
    cv,
    privileged_cleanup,
    retention,
)

APPROVED = {
    # Request rates
    "ADMIN_REQUESTS_PER_MINUTE": 120,
    "PUBLIC_SITE_PER_MINUTE": 20,
    "PUBLIC_MEDIA_PER_MINUTE": 60,
    "CV_STATUS_PER_MINUTE": 10,
    "CV_FILE_PER_MINUTE": 20,
    "PUBLIC_POST_PER_MINUTE": 6,
    # Redis down
    "REDIS_BREAKER_SECONDS": 30,
    "PASSKEY_FALLBACK_CHALLENGE_SECONDS": 90,
    # Contact form and CV copy requests
    "CONTACT_PER_ADDRESS_PER_HOUR": 3,
    "CONTACT_PER_ADDRESS_PER_DAY": 6,
    "CONTACT_PER_EMAIL_PER_DAY": 2,
    "CONTACT_DAILY_CAP": 15,
    "CONTACT_SPAM_DAILY_CAP": 10,
    "CONTACT_MIN_SECONDS": 4,
    "CONTACT_MAX_LINKS": 2,
    "CONTACT_SPAM_THRESHOLD": 100,
    "CONTACT_MAX_BODY_BYTES": 20_000,
    # CV view links and copies
    "CV_VIEW_PER_ADDRESS_PER_HOUR": 5,
    "CV_VIEW_DAILY_CAP": 100,
    "CV_LINK_USES": 3,
    "CV_MAX_VERSIONS": 10,
    # What the owner can hold
    "ADMIN_MAX_PASSKEYS": 5,
    "MAX_SECTIONS": 40,
    "MAX_ITEMS": 200,
    "MAX_CUSTOM_PALETTES": 12,
    "BLOCKLIST_MAX_ENTRIES": 500,
    "BLOCKLIST_MONTHS": 12,
    "RETENTION_SPAM_DAYS": 14,
    "RETENTION_MESSAGE_DAYS": 90,
    # What the daily job removes
    "RETENTION_CV_VIEW_DAYS": 30,
    "RETENTION_ABUSE_DAYS": 90,
    "RETENTION_SESSION_DAYS": 7,
    "RETENTION_VITAL_ACTION_DAYS": 90,
    "REVISIONS_KEPT": 20,
    # What the privileged clean-up removes
    "RETENTION_CV_TOTAL_MONTHS": 12,
    "RETENTION_ALERT_SEEN_DAYS": 30,
    "RETENTION_ALERT_UNSEEN_DAYS": 90,
    "RETENTION_AUDIT_MONTHS": 12,
    # Request bodies and uploads
    "MAX_BODY_BYTES": 1_000_000,
    "MEDIA_MAX_BYTES": 8 * 1024 * 1024,
    "CV_MAX_BYTES": 2 * 1024 * 1024,
    "MEDIA_DAILY_UPLOADS": 20,
    "MEDIA_MAX_PIXELS": 24_000_000,
    "MEDIA_MAX_PIXELS_JPEG": 24_000_000,
    "JPEG_PIXELS_CEILING": 50_000_000,
    "LIBRARY_MAX_BYTES": 1_073_741_824,
    # Alerts and notices
    "ALERT_SIGN_IN_FAILURES": 5,
    "ALERT_SIGN_IN_WINDOW": 900,
    "ALERT_RATE_LIMITED": 100,
    "ALERT_RATE_LIMITED_WINDOW": 600,
    "ALERT_SERVER_ERRORS": 20,
    "ALERT_SERVER_ERRORS_WINDOW": 300,
    "ALERT_DAILY_CAP": 5,
    "NOTICE_EMAIL_DAILY_BUDGET": 20,
    "EMAIL_DAILY_HARD_CAP": 100,
    "EMAIL_DAILY_ALERT_AT": 50,
    # Site builds
    "BUILD_MONTHLY_CAP": 400,
    "BUILD_DAILY_CEILING": 30,
    "BUILD_MIN_GAP_SECONDS": 120,
    "BUILD_WEEKS_PER_MONTH": 4,
}

# Named differently in settings, or not in settings at all; the test after the
# next one covers where they are read.
WIRED_ELSEWHERE = {
    "CV_LINK_USES",
    "CV_MAX_VERSIONS",
    "MAX_SECTIONS",
    "MAX_ITEMS",
    "MAX_CUSTOM_PALETTES",
    "BLOCKLIST_MAX_ENTRIES",
    "CONTACT_MAX_BODY_BYTES",
    "JPEG_PIXELS_CEILING",
    "RETENTION_CV_VIEW_DAYS",
    "RETENTION_ABUSE_DAYS",
    "RETENTION_SESSION_DAYS",
    "RETENTION_VITAL_ACTION_DAYS",
    "REVISIONS_KEPT",
    "RETENTION_CV_TOTAL_MONTHS",
    "RETENTION_ALERT_SEEN_DAYS",
    "RETENTION_ALERT_UNSEEN_DAYS",
    "RETENTION_AUDIT_MONTHS",
}


def numbers_in_limits():
    return {
        name: value
        for name, value in vars(limits).items()
        if name.isupper() and not name.startswith("_")
    }


@pytest.mark.parametrize("name", sorted(APPROVED))
def test_each_approved_number_is_unchanged(name):
    assert getattr(limits, name) == APPROVED[name]


def test_limits_py_holds_no_number_that_is_not_pinned_here():
    assert set(numbers_in_limits()) == set(APPROVED)


def test_every_number_in_limits_py_is_a_whole_number():
    assert all(type(value) is int for value in numbers_in_limits().values())


@pytest.mark.parametrize("name", sorted(set(APPROVED) - WIRED_ELSEWHERE))
def test_settings_take_each_number_from_limits_py(name):
    assert getattr(settings, name) == getattr(limits, name)


def test_the_hard_coded_numbers_come_from_limits_py():
    assert cv.MAX_VERSIONS == limits.CV_MAX_VERSIONS
    assert cv.LINK_USES == limits.CV_LINK_USES
    assert content.MAX_SECTIONS == limits.MAX_SECTIONS
    assert content.MAX_ITEMS == limits.MAX_ITEMS
    assert content.MAX_CUSTOM_PALETTES == limits.MAX_CUSTOM_PALETTES
    assert blocklist.MAX_ENTRIES == limits.BLOCKLIST_MAX_ENTRIES
    assert contact_views.MAX_BODY_BYTES == limits.CONTACT_MAX_BODY_BYTES
    assert retention.CV_VIEW_DAYS == limits.RETENTION_CV_VIEW_DAYS
    assert abuse.KEEP_DAYS == limits.RETENTION_ABUSE_DAYS
    assert retention.SESSION_DAYS == limits.RETENTION_SESSION_DAYS
    assert retention.VITAL_ACTION_DAYS == limits.RETENTION_VITAL_ACTION_DAYS
    assert retention.REVISIONS_KEPT == limits.REVISIONS_KEPT
    assert privileged_cleanup.CV_TOTAL_MONTHS == limits.RETENTION_CV_TOTAL_MONTHS
    assert privileged_cleanup.ALERT_SEEN_DAYS == limits.RETENTION_ALERT_SEEN_DAYS
    assert privileged_cleanup.ALERT_UNSEEN_DAYS == limits.RETENTION_ALERT_UNSEEN_DAYS
    assert privileged_cleanup.AUDIT_MONTHS == limits.RETENTION_AUDIT_MONTHS
