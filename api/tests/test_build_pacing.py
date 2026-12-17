"""The build allowance is arithmetic on the month's counts. No database here."""

import calendar
from datetime import UTC, datetime, timedelta, timezone

import pytest

from config import limits
from core import build_pacing


def room(year, month, day, counts=None, hour=12, minute=0, second=0, **over):
    now = datetime(year, month, day, hour, minute, second, tzinfo=UTC)
    return build_pacing.room(
        now,
        counts or {},
        over.get("cap", limits.BUILD_MONTHLY_CAP),
        over.get("ceiling", limits.BUILD_DAILY_CEILING),
        limits.BUILD_WEEKS_PER_MONTH,
    )


def spend_the_day(year, month, day, counts):
    """Build as much as the day allows; returns what that was."""
    counts[day] = room(year, month, day, counts).allowed_today
    return counts[day]


@pytest.mark.parametrize(
    ("days", "lengths"),
    [
        (28, [7, 7, 7, 7]),
        (29, [7, 7, 7, 8]),
        (30, [7, 7, 8, 8]),
        (31, [7, 8, 8, 8]),
    ],
)
def test_the_month_splits_into_four_weeks_with_the_extra_days_last(days, lengths):
    assert build_pacing.week_lengths(days, 4) == lengths


@pytest.mark.parametrize(
    ("year", "month"), [(2027, 2), (2028, 2), (2026, 4), (2026, 12)]
)
def test_using_every_allowance_takes_exactly_the_monthly_cap(year, month):
    counts = {}
    for day in range(1, calendar.monthrange(year, month)[1] + 1):
        spend_the_day(year, month, day, counts)
        assert sum(counts.values()) <= limits.BUILD_MONTHLY_CAP

    assert sum(counts.values()) == limits.BUILD_MONTHLY_CAP
    assert max(counts.values()) <= limits.BUILD_DAILY_CEILING


MONTHS = [(2027, 2), (2028, 2), (2026, 4), (2026, 12)]
# Staging's cap, and the smallest one an environment may set.
LOWERED_CAPS = [40, 1]


def every_day(year, month):
    return range(1, calendar.monthrange(year, month)[1] + 1)


def weeks_of(year, month):
    days = calendar.monthrange(year, month)[1]
    start = 1
    for length in build_pacing.week_lengths(days, limits.BUILD_WEEKS_PER_MONTH):
        yield range(start, start + length)
        start += length


@pytest.mark.parametrize(("year", "month"), MONTHS)
@pytest.mark.parametrize("cap", LOWERED_CAPS)
def test_a_lowered_cap_used_in_full_adds_up_to_exactly_that_cap(year, month, cap):
    counts = {}
    for day in every_day(year, month):
        today = room(year, month, day, counts, cap=cap)
        assert 0 <= today.left_today <= today.allowed_today <= cap
        assert 0 <= today.left_month <= cap
        counts[day] = today.allowed_today

    for week in weeks_of(year, month):
        assert 0 <= sum(counts[day] for day in week) <= cap
    assert sum(counts.values()) == cap


@pytest.mark.parametrize(("year", "month"), MONTHS)
@pytest.mark.parametrize("cap", LOWERED_CAPS)
@pytest.mark.parametrize(
    "use",
    [
        lambda day, allowed: allowed // 2,
        lambda day, allowed: allowed if day % 3 == 0 else 0,
        lambda day, allowed: allowed if day >= 20 else 0,
    ],
    ids=["half of each day", "every third day", "only from the 20th"],
)
def test_a_lowered_cap_stays_in_bounds_however_it_is_used(year, month, cap, use):
    counts = {}
    for day in every_day(year, month):
        today = room(year, month, day, counts, cap=cap)
        assert 0 <= today.left_today <= today.allowed_today <= cap
        assert 0 <= today.left_month <= cap
        counts[day] = use(day, today.allowed_today)

    for week in weeks_of(year, month):
        assert 0 <= sum(counts[day] for day in week) <= cap
    assert 0 <= sum(counts.values()) <= cap


def test_the_first_week_of_a_thirty_day_month_at_a_cap_of_40():
    counts = {}
    first_week = []
    for day in range(1, 8):
        counts[day] = room(2026, 4, day, counts, cap=40).allowed_today
        first_week.append(counts[day])

    assert first_week == [2, 2, 2, 1, 1, 1, 1]
    assert sum(first_week) == 10  # 40 over 4 weeks


def test_a_count_over_a_lowered_cap_never_gives_a_negative_allowance():
    over = room(2026, 4, 5, {1: 30, 2: 30}, cap=40)

    assert (over.left_month, over.allowed_today, over.left_today) == (0, 0, 0)


def test_the_worked_example_for_a_thirty_day_month():
    counts = {}
    first_week = [spend_the_day(2026, 4, day, counts) for day in range(1, 8)]

    assert first_week == [15, 15, 14, 14, 14, 14, 14]
    assert sum(first_week) == 100


def test_the_first_day_of_a_month_has_a_full_share():
    start = room(2026, 4, 1)

    assert (start.left_month, start.allowed_today, start.left_today) == (400, 15, 15)


def test_builds_already_made_today_come_off_what_is_left_today():
    now = room(2026, 4, 1, {1: 4})

    assert (now.left_month, now.allowed_today, now.left_today) == (396, 15, 11)


def test_the_allowance_does_not_change_during_the_day():
    assert room(2026, 4, 3, {1: 15, 2: 15}).allowed_today == 14
    assert room(2026, 4, 3, {1: 15, 2: 15, 3: 6}).allowed_today == 14


def test_a_spent_day_has_nothing_left_but_the_month_still_has_some():
    spent = room(2026, 4, 1, {1: 15})

    assert (spent.left_month, spent.allowed_today, spent.left_today) == (385, 15, 0)


def test_builds_not_used_carry_into_the_rest_of_the_week():
    saved = room(2026, 4, 2, {})

    assert saved.allowed_today == 17  # 100 left over 6 days, rounded up


def test_a_quiet_week_is_spread_over_the_weeks_left():
    # Nothing built in week 1 of a 30-day month: week 2 may use 400 / 3 = 134,
    # over its 7 days.
    second_week = room(2026, 4, 8)

    assert second_week.left_month == 400
    assert second_week.allowed_today == 20


def test_the_shorter_first_week_of_a_long_month_has_its_own_share():
    # In a 31-day month the first week has 7 days and the rest 8.
    first = room(2026, 12, 1)
    second = room(2026, 12, 8, {1: 100})

    assert first.allowed_today == 15  # 100 over 7 days
    assert second.allowed_today == 13  # 100 over 8 days


def test_the_last_week_takes_what_is_left_and_no_more():
    # 7 builds left when the last week of a 28-day month starts.
    counts = {1: 393}
    first_day = room(2027, 2, 22, counts)
    assert (first_day.left_month, first_day.allowed_today) == (7, 1)

    counts.update({day: 1 for day in range(22, 28)})
    last_day = room(2027, 2, 28, counts)
    assert (last_day.left_month, last_day.allowed_today) == (1, 1)


def test_the_last_day_of_a_week_can_take_what_is_left_of_the_week():
    counts = {1: 15, 2: 15, 3: 14, 4: 14, 5: 14, 6: 14}
    seventh = room(2026, 4, 7, counts)

    assert seventh.allowed_today == 14
    assert seventh.left_today == 14


def test_the_daily_ceiling_holds_whatever_is_left():
    big = room(2026, 4, 1, cap=10_000)

    assert big.allowed_today == limits.BUILD_DAILY_CEILING
    assert big.left_today == limits.BUILD_DAILY_CEILING


def test_a_quiet_month_still_cannot_pass_the_ceiling_on_its_last_day():
    last = room(2026, 4, 30)

    assert last.left_month == 400
    assert last.allowed_today == limits.BUILD_DAILY_CEILING


def test_nothing_is_left_when_the_month_is_used_up():
    used = room(2026, 4, 20, {1: 400})

    assert (used.left_month, used.allowed_today, used.left_today) == (0, 0, 0)


def test_a_count_over_the_cap_never_gives_a_negative_allowance():
    over = room(2026, 4, 5, {1: 300, 2: 300})

    assert (over.left_month, over.allowed_today, over.left_today) == (0, 0, 0)


def test_the_month_starts_again_at_midnight_utc_on_the_first():
    january = {day: 12 for day in range(1, 32)}
    last_second = room(2027, 1, 31, january, hour=23, minute=59, second=59)
    assert last_second.left_month == 28
    assert last_second.left_today == 18

    february = room(2027, 2, 1, {}, hour=0, minute=0, second=0)
    assert (february.left_month, february.allowed_today) == (400, 15)


def test_a_time_in_another_zone_is_read_as_utc():
    plus_two = timezone(timedelta(hours=2))
    now = datetime(2026, 5, 1, 1, 30, tzinfo=plus_two)  # 23:30 UTC on 30 April

    result = build_pacing.room(now, {30: 5}, 400, 30, 4)

    assert result.left_month == 395
    assert result.left_today == 25


def test_a_month_that_does_not_split_is_refused():
    with pytest.raises(ValueError, match="weeks"):
        build_pacing.week_lengths(40, 4)
