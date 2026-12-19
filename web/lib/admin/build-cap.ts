// What the owner pages say when the day's or the month's site builds are used
// up (api/core/build_pacing.py). The API sends how many are left.

export type BuildRoom = { builds_left_today?: number; builds_left_month?: number };

/** The notice for a day or month with no build left, or null while there is one
 *  (or when the API sends no figures). */
export function buildCapNotice(room: BuildRoom): string | null {
  const { builds_left_today: today, builds_left_month: month } = room;
  if (typeof today !== "number" || typeof month !== "number" || today > 0) return null;
  if (month <= 0) return "Build limit for this month reached. It resets on the 1st (UTC).";
  return `Build limit for today reached. ${month} left this month.`;
}

/** How many builds are left, in words, for the banner in manual mode. */
export function buildsLeftLine(room: BuildRoom): string {
  const { builds_left_today: today, builds_left_month: month } = room;
  if (typeof today !== "number" || typeof month !== "number") return "";
  return `Builds left: ${today} today, ${month} this month.`;
}

/** What the page says after a publish. A change that was saved but not built
 *  says so, instead of blaming the cache. */
export function publishedText(
  done: string,
  result: { cache_purged: boolean; build_capped?: boolean },
): string {
  if (result.build_capped) {
    return `${done} The build limit is reached, so the live site stays on its last build: see the notice above.`;
  }
  return result.cache_purged ? done : `${done} The cache could not be cleared yet: see the notice above.`;
}
