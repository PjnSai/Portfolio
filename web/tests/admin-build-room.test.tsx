import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BuildLimitsView } from "@/components/admin/BuildLimits";
import {
  type BuildReport,
  buildState,
  describeLimits,
  NEAR_SHARE,
  SCRIPT_HASH_CHARS,
} from "@/lib/admin/build-report";
import { policyFor } from "@/lib/pages-headers";

const REPORT: BuildReport = {
  version: 1,
  built_at: "2026-12-07T12:00:00.000Z",
  home_js_bytes: 130_000,
  home_js_target_bytes: 150_000,
  home_js_allowed_bytes: 150_000,
  header_longest_line: 560,
  header_line_limit: 2000,
  header_rules: 38,
  header_rule_limit: 100,
  project_cards: 8,
};

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/&#x27;/g, "'");
const panel = (report: BuildReport) =>
  renderToStaticMarkup(<BuildLimitsView report={report} state={buildState(report, null, new Date())} />);
const warning = (html: string, id: string) =>
  new RegExp(`<p class="[^"]*bg-notice[^"]*" data-testid="${id}">`).test(html);

describe("room left", () => {
  it("home JS: against the target and against the allowed figure", () => {
    expect(describeLimits({ ...REPORT, home_js_bytes: 140_000, home_js_allowed_bytes: 160_000 }).jsRoom).toBe(
      "Room left: 10.0 kB under the 150.0 kB target, 20.0 kB under the 160.0 kB allowed.",
    );
  });

  it("home JS over the target: says how far over, and the room to the allowed figure", () => {
    expect(describeLimits({ ...REPORT, home_js_bytes: 151_200, home_js_allowed_bytes: 152_000 }).jsRoom).toBe(
      "Room left: 1.2 kB over the 150.0 kB target, 0.8 kB under the 152.0 kB allowed.",
    );
  });

  it.each([
    [560, "Room left: 1440 characters, about 26 more inline scripts at 54 characters each."],
    [1946, "Room left: 54 characters, about 1 more inline script at 54 characters each."],
    [1947, "Room left: 53 characters, about 0 more inline scripts at 54 characters each."],
    [2000, "Room left: 0 characters, about 0 more inline scripts at 54 characters each."],
  ])("header line %i: characters left and the scripts that fit, rounded down", (line, words) => {
    expect(describeLimits({ ...REPORT, header_longest_line: line }).lineRoom).toBe(words);
  });

  it("one more inline script adds the characters the panel divides by", () => {
    const one = policyFor({ route: "/x", html: "<script>a()</script>" }, "");
    const two = policyFor({ route: "/x", html: "<script>a()</script><script>b()</script>" }, "");
    expect(two.length - one.length).toBe(SCRIPT_HASH_CHARS);
    expect(SCRIPT_HASH_CHARS).toBe(54);
  });

  it("is always shown, even when all is well", () => {
    const html = panel(REPORT);
    expect(html).toContain('data-testid="limit-js-room"');
    expect(html).toContain('data-testid="limit-line-room"');
    expect(text(html)).toContain("Room left: 20.0 kB under the 150.0 kB target, 20.0 kB under the 150.0 kB allowed.");
    expect(text(html)).toContain("Room left: 1440 characters, about 26 more inline scripts at 54 characters each.");
    expect(html).not.toContain("bg-notice");
  });
});

describe("warning earlier", () => {
  it("warns from 90% of a limit, not before", () => {
    expect(NEAR_SHARE).toBe(0.9);
    expect(describeLimits({ ...REPORT, home_js_bytes: 135_000 }).jsNear).toBe(
      "Close to the limit: 15.0 kB left before a build fails.",
    );
    expect(describeLimits({ ...REPORT, home_js_bytes: 134_999 }).jsNear).toBeNull();
    expect(describeLimits({ ...REPORT, header_longest_line: 1800 }).lineNear).toBe(
      "Close to the limit: 200 characters left before a build fails.",
    );
    expect(describeLimits({ ...REPORT, header_longest_line: 1799 }).lineNear).toBeNull();
  });

  it("close to the 150 kB target while the owner allows more: a warning of its own", () => {
    const limits = describeLimits({ ...REPORT, home_js_bytes: 140_000, home_js_allowed_bytes: 160_000 });
    expect(limits.jsTargetNear).toBe(
      "Close to the 150.0 kB target: 10.0 kB left. Past it, a build passes only up to the 160.0 kB you allowed.",
    );
    expect(limits.jsNear).toBeNull();
    expect(limits.allowedByOwner).toBeNull();
    expect(warning(panel({ ...REPORT, home_js_bytes: 140_000, home_js_allowed_bytes: 160_000 }), "limit-js-target")).toBe(
      true,
    );
  });

  it("at the target exactly it still warns; under 90% of it, it does not", () => {
    const at = describeLimits({ ...REPORT, home_js_bytes: 150_000, home_js_allowed_bytes: 160_000 });
    expect(at.jsTargetNear).toBe(
      "Close to the 150.0 kB target: 0.0 kB left. Past it, a build passes only up to the 160.0 kB you allowed.",
    );
    expect(describeLimits({ ...REPORT, home_js_bytes: 134_999, home_js_allowed_bytes: 160_000 }).jsTargetNear).toBeNull();
  });

  it("with no override the target warning is not repeated: the limit warning says it", () => {
    const limits = describeLimits({ ...REPORT, home_js_bytes: 140_000 });
    expect(limits.jsTargetNear).toBeNull();
    expect(limits.jsNear).toBe("Close to the limit: 10.0 kB left before a build fails.");
  });

  it("over the target with the owner's figure: the existing message, now shown as a warning", () => {
    const report = { ...REPORT, home_js_bytes: 151_200, home_js_allowed_bytes: 200_000 };
    const limits = describeLimits(report);
    expect(limits.allowedByOwner).toBe("Over target by 1.2 kB, allowed by you (up to 200.0 kB).");
    expect(limits.jsTargetNear).toBeNull();
    expect(limits.jsNear).toBeNull();
    const html = panel(report);
    expect(warning(html, "limit-js-allowed")).toBe(true);
    expect(html).not.toContain('data-testid="limit-js-target"');
  });

  it("the help says what one inline script costs", () => {
    expect(text(panel(REPORT))).toContain("each inline script on a page adds 54 characters to that page's line");
  });
});
