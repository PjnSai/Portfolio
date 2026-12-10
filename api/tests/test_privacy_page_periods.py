"""The privacy page states the retention periods in words. This reads its
source and fails when a period there differs from config/limits.py, so the
page and the job cannot drift apart unnoticed."""

import re
from collections import Counter
from pathlib import Path

from config import limits

PAGE = Path(__file__).resolve().parents[2] / "web/components/public/FooterPages.tsx"


def privacy_text():
    source = PAGE.read_text(encoding="utf-8")
    start = source.index("export function PrivacyPage")
    end = source.index("export function", start + 1)
    return re.sub(r"\s+", " ", source[start:end])


def test_each_period_on_the_page_is_the_one_in_limits_py():
    text = privacy_text()

    for phrase in (
        f"kept for {limits.RETENTION_MESSAGE_DAYS} days by default",
        f"held back by the checks (see below) are kept for "
        f"{limits.RETENTION_SPAM_DAYS} days",
        f"deleted after {limits.RETENTION_SPAM_DAYS} days unless it is moved",
        f"After {limits.RETENTION_CV_VIEW_DAYS} days these rows are counted",
        f"removed automatically after {limits.BLOCKLIST_MONTHS} months by default",
    ):
        assert phrase in text


def test_the_page_states_no_other_period():
    stated = Counter(re.findall(r"\b(\d+) (days?|months?|years?)\b", privacy_text()))

    assert stated == Counter(
        [
            (str(limits.RETENTION_MESSAGE_DAYS), "days"),
            (str(limits.RETENTION_SPAM_DAYS), "days"),
            (str(limits.RETENTION_SPAM_DAYS), "days"),
            (str(limits.RETENTION_CV_VIEW_DAYS), "days"),
            (str(limits.BLOCKLIST_MONTHS), "months"),
        ]
    )


def test_each_limit_on_the_page_is_the_one_in_limits_py():
    expected = (
        f"The current defaults are {limits.CONTACT_PER_ADDRESS_PER_HOUR} messages "
        f"an hour and {limits.CONTACT_PER_ADDRESS_PER_DAY} a day from each "
        f"address, {limits.CONTACT_PER_EMAIL_PER_DAY} a day from each email "
        f"address, and, for the whole form, {limits.CONTACT_DAILY_CAP} real "
        f"messages and {limits.CONTACT_SPAM_DAILY_CAP} held-back messages a day"
    )

    assert expected in privacy_text()
