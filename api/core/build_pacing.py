"""How many site builds are allowed today, from what is left of the month.

Pure arithmetic: no database, no clock. The caller gives the time and the
number of builds counted on each UTC day of the month so far.

The month is split into weeks of 7 or 8 days, the extra days going to the last
weeks: 28 days is 7,7,7,7; 29 is 7,7,7,8; 30 is 7,7,8,8; 31 is 7,8,8,8.

- A week may use the builds left at its start divided by the weeks left,
  counting that one, rounded up.
- A day may use the builds left in its week at the start of the day divided by
  the days left in the week, counting that one, rounded up, and never more than
  what is left in the week or the month, or the daily ceiling.

Everything is worked out again from what is left, so a build not used one day
or one week is spread over the rest automatically. The month starts again at
00:00 UTC on the 1st, and the total can never pass the monthly cap.
"""

import calendar
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime

DAYS_IN_SHORT_WEEK = 7


@dataclass(frozen=True)
class Room:
    left_month: int
    allowed_today: int
    left_today: int


def week_lengths(days_in_month, weeks):
    extra = days_in_month - DAYS_IN_SHORT_WEEK * weeks
    if not 0 <= extra <= weeks:
        raise ValueError("the month does not split into weeks of 7 or 8 days")
    return [DAYS_IN_SHORT_WEEK] * (weeks - extra) + [DAYS_IN_SHORT_WEEK + 1] * extra


def _ceil_div(number, by):
    return -(-number // by)


def room(
    now: datetime,
    counts: Mapping[int, int],
    monthly_cap: int,
    daily_ceiling: int,
    weeks: int,
) -> Room:
    """counts maps the day of the month (1 to 31) to the builds counted that
    UTC day; a missing day is none."""
    now = now.astimezone(UTC)
    days = calendar.monthrange(now.year, now.month)[1]
    today = now.day

    def used(first, after_last):
        return sum(counts.get(day, 0) for day in range(first, after_last))

    lengths = week_lengths(days, weeks)
    start, index = 1, 0
    while today >= start + lengths[index]:
        start += lengths[index]
        index += 1
    end = start + lengths[index]

    month_left_at_week_start = max(0, monthly_cap - used(1, start))
    week_allowance = min(
        _ceil_div(month_left_at_week_start, weeks - index), month_left_at_week_start
    )
    week_left_at_day_start = max(0, week_allowance - used(start, today))
    month_left_at_day_start = max(0, monthly_cap - used(1, today))

    allowed = min(
        _ceil_div(week_left_at_day_start, end - today),
        week_left_at_day_start,
        month_left_at_day_start,
        daily_ceiling,
    )
    left_month = max(0, monthly_cap - used(1, days + 1))
    left_today = min(max(0, allowed - counts.get(today, 0)), left_month)
    return Room(left_month, allowed, left_today)
