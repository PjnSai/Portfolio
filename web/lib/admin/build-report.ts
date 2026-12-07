// The report the last good site build left at /desk/build-report.json
// (lib/build-report.ts). It is read from the site's own origin, which the admin
// policy already allows (connect-src 'self'), and never from a cache. A build
// that fails cannot replace it, so it always describes the live site.

import { z } from "zod";

export const BUILD_REPORT_PATH = "/desk/build-report.json";

/** How long after a build request the build counts as still running. */
export const BUILD_GRACE_MS = 10 * 60_000;

/** A figure at or over this share of its limit is "close to the limit". */
export const NEAR_SHARE = 0.9;

/** Characters one more inline script adds to its page's header line: `'sha256-<44>' `. */
export const SCRIPT_HASH_CHARS = 54;

const count = z.number().int().min(0);

const reportSchema = z.object({
  version: z.literal(1),
  built_at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
  home_js_bytes: count,
  home_js_target_bytes: count.min(1),
  home_js_allowed_bytes: count.min(1),
  header_longest_line: count,
  header_line_limit: count.min(1),
  header_rules: count,
  header_rule_limit: count.min(1),
  project_cards: count,
});

export type BuildReport = z.infer<typeof reportSchema>;

/** The live build's report, or null if there is none or it cannot be read: never a guess. */
export async function fetchBuildReport(
  fetcher: typeof fetch = (input, init) => fetch(input, init),
): Promise<BuildReport | null> {
  try {
    const response = await fetcher(BUILD_REPORT_PATH, {
      cache: "no-store",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return null;
    const parsed = reportSchema.safeParse(await response.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export type BuildState =
  | { kind: "missing" }
  | { kind: "live"; builtAt: string }
  | { kind: "building"; builtAt: string; calledAt: string }
  | { kind: "failed"; builtAt: string; calledAt: string };

/**
 * Whether the last build request has gone live. The report's time comes from
 * the build machine and `calledAt` from the API; the 10-minute comparison uses
 * the API's time and this browser's clock, and small differences are accepted.
 */
export function buildState(report: BuildReport | null, calledAt: string | null, now: Date): BuildState {
  if (!report) return { kind: "missing" };
  const builtAt = report.built_at;
  const called = calledAt ? Date.parse(calledAt) : Number.NaN;
  if (!calledAt || !Number.isFinite(called) || Date.parse(builtAt) > called) {
    return { kind: "live", builtAt };
  }
  return now.getTime() - called < BUILD_GRACE_MS
    ? { kind: "building", builtAt, calledAt }
    : { kind: "failed", builtAt, calledAt };
}

const kb = (bytes: number) => (bytes / 1000).toFixed(1);

export type Limits = {
  js: string;
  /** Room to the target and to the allowed figure. */
  jsRoom: string;
  /** Over the 150 kB target, within the figure the owner allowed. */
  allowedByOwner: string | null;
  jsNear: string | null;
  /** Close to the target while the owner allows more. */
  jsTargetNear: string | null;
  line: string;
  /** Characters left, and about how many more inline scripts fit. */
  lineRoom: string;
  lineNear: string | null;
  cards: string;
};

const roomTo = (js: number, limit: number, name: string) =>
  js <= limit
    ? `${kb(limit - js)} kB under the ${kb(limit)} kB ${name}`
    : `${kb(js - limit)} kB over the ${kb(limit)} kB ${name}`;

/** The figures of a report in plain words. */
export function describeLimits(report: BuildReport): Limits {
  const js = report.home_js_bytes;
  const target = report.home_js_target_bytes;
  const allowed = report.home_js_allowed_bytes;
  const line = report.header_longest_line;
  const lineLimit = report.header_line_limit;
  const limit = Math.max(target, allowed);
  const lineLeft = Math.max(0, lineLimit - line);
  const scripts = Math.floor(lineLeft / SCRIPT_HASH_CHARS);
  return {
    js: `Home page JS: ${kb(js)} of ${kb(target)} kB`,
    jsRoom: `Room left: ${roomTo(js, target, "target")}, ${roomTo(js, allowed, "allowed")}.`,
    allowedByOwner:
      js > target
        ? `Over target by ${kb(js - target)} kB, allowed by you (up to ${kb(allowed)} kB).`
        : null,
    jsNear:
      js >= NEAR_SHARE * limit
        ? `Close to the limit: ${kb(limit - js)} kB left before a build fails.`
        : null,
    jsTargetNear:
      allowed > target && js <= target && js >= NEAR_SHARE * target
        ? `Close to the ${kb(target)} kB target: ${kb(target - js)} kB left. Past it, a build passes only up to the ${kb(allowed)} kB you allowed.`
        : null,
    line: `Header line: ${line} of ${lineLimit} characters`,
    lineRoom: `Room left: ${lineLeft} characters, about ${scripts} more inline ${scripts === 1 ? "script" : "scripts"} at ${SCRIPT_HASH_CHARS} characters each.`,
    lineNear:
      line >= NEAR_SHARE * lineLimit
        ? `Close to the limit: ${lineLimit - line} characters left before a build fails.`
        : null,
    cards: `Project cards on the home page: ${report.project_cards}`,
  };
}
