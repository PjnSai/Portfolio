// The limits every build checks, and the report it leaves for /desk.
// scripts/write-headers.ts measures the home page's initial JS and fails the
// build if it is over the allowed figure; writeRules fails it if a _headers
// line is too long. Only a build that passes both writes the report, so the
// report on the live site always describes the live build (Pages keeps the
// last good build when one fails).
// Relative imports only: the build scripts load this file with Node directly.

import { INITIAL_JS_BUDGET_KB } from "./js-budget.ts";
import { MAX_LINE, MAX_RULES, measureRules } from "./pages-headers.ts";
import { ADMIN_PATH } from "./security-headers.ts";

/** Under /desk: behind Cloudflare Access and never cached, like the admin pages. */
export const REPORT_FILE = `${ADMIN_PATH.slice(1)}/build-report.json`;

/**
 * The owner's override for the home page JS target, in kB of 1,000 bytes, set
 * in the Cloudflare Pages project's environment variables (Production and
 * Preview separately). Unset means the target itself.
 */
export const ALLOWED_ENV = "HOME_JS_ALLOWED_KB";
export const ALLOWED_MAX_KB = 200;

export type BuildReport = {
  version: 1;
  built_at: string;
  home_js_bytes: number;
  home_js_target_bytes: number;
  home_js_allowed_bytes: number;
  header_longest_line: number;
  header_line_limit: number;
  header_rules: number;
  header_rule_limit: number;
  project_cards: number;
};

const kb = (bytes: number) => (bytes / 1000).toFixed(1);

/** The allowed home page JS in bytes. A value that is not a plain figure fails the build. */
export function allowedBytes(env: Record<string, string | undefined>): number {
  const raw = env[ALLOWED_ENV]?.trim();
  if (!raw) return INITIAL_JS_BUDGET_KB * 1000;
  const value = /^\d{1,3}(\.\d)?$/.test(raw) ? Number(raw) : Number.NaN;
  if (!(value >= INITIAL_JS_BUDGET_KB && value <= ALLOWED_MAX_KB)) {
    throw new Error(
      `${ALLOWED_ENV} must be a number of kB from ${INITIAL_JS_BUDGET_KB} to ${ALLOWED_MAX_KB}, ` +
        `for example 152; it is "${raw}". Unset it to use the ${INITIAL_JS_BUDGET_KB} kB target.`,
    );
  }
  return Math.round(value * 1000);
}

/** Fails the build if the home page's initial JS is over the allowed figure. */
export function checkHomeJs(bytes: number, allowed: number): void {
  if (bytes <= allowed) return;
  throw new Error(
    `Home page initial JS is ${kb(bytes)} kB gzipped, over the ${kb(allowed)} kB allowed ` +
      `(target ${INITIAL_JS_BUDGET_KB} kB). The live site stays on the last good build. ` +
      `Make the content smaller, or set ${ALLOWED_ENV} in the Pages settings (at most ${ALLOWED_MAX_KB}).`,
  );
}

/** Project cards on the home page: one <li data-slot> each (components/public/Showcase.tsx). */
export function projectCards(html: string): number {
  return (html.match(/<li\b[^>]*\sdata-slot(?=[\s=>])/g) ?? []).length;
}

export function buildReport(input: {
  homeJs: number;
  allowed: number;
  headers: string;
  homeHtml: string;
  builtAt: Date;
}): BuildReport {
  const { rules, longest } = measureRules(input.headers);
  return {
    version: 1,
    built_at: input.builtAt.toISOString(),
    home_js_bytes: input.homeJs,
    home_js_target_bytes: INITIAL_JS_BUDGET_KB * 1000,
    home_js_allowed_bytes: input.allowed,
    header_longest_line: longest,
    header_line_limit: MAX_LINE,
    header_rules: rules,
    header_rule_limit: MAX_RULES,
    project_cards: projectCards(input.homeHtml),
  };
}
