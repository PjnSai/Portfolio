import { describe, expect, it, vi } from "vitest";
import {
  BUILD_REPORT_PATH,
  type BuildReport,
  buildState,
  describeLimits,
  fetchBuildReport,
} from "@/lib/admin/build-report";

const REPORT: BuildReport = {
  version: 1,
  built_at: "2026-12-04T12:00:00.000Z",
  home_js_bytes: 140_000,
  home_js_target_bytes: 150_000,
  home_js_allowed_bytes: 150_000,
  header_longest_line: 1640,
  header_line_limit: 2000,
  header_rules: 34,
  header_rule_limit: 100,
  project_cards: 4,
};

const at = (time: string) => new Date(`2026-12-04T${time}:00.000Z`);
const iso = (time: string) => at(time).toISOString();

describe("reading the report", () => {
  it("asks the site's own origin, never a cache", async () => {
    const fetcher = vi.fn(async () => Response.json(REPORT));
    expect(await fetchBuildReport(fetcher)).toEqual(REPORT);
    expect(fetcher).toHaveBeenCalledWith(BUILD_REPORT_PATH, expect.objectContaining({ cache: "no-store" }));
    expect(BUILD_REPORT_PATH).toBe("/desk/build-report.json");
  });

  it.each([
    ["the 404 page", () => new Response("<!DOCTYPE html><p>Not found</p>", { status: 404 })],
    ["a page with status 200", () => new Response("<!DOCTYPE html><p>Hi</p>", { status: 200 })],
    ["another shape", () => Response.json({ ...REPORT, home_js_bytes: "140" })],
    ["another version", () => Response.json({ ...REPORT, version: 2 })],
    ["a missing field", () => Response.json({ ...REPORT, built_at: undefined })],
    ["a time that is not one", () => Response.json({ ...REPORT, built_at: "soon" })],
    ["a network failure", () => { throw new TypeError("Failed to fetch"); }],
  ])("gives null, not a guess, for %s", async (_, answer) => {
    expect(await fetchBuildReport(vi.fn(async () => answer()))).toBeNull();
  });
});

describe("whether the last request went live", () => {
  it("no readable report: missing, never live", () => {
    expect(buildState(null, iso("12:00"), at("12:30"))).toEqual({ kind: "missing" });
    expect(buildState(null, null, at("12:30"))).toEqual({ kind: "missing" });
  });

  it("built after the last request: live", () => {
    expect(buildState(REPORT, iso("11:58"), at("13:00"))).toEqual({ kind: "live", builtAt: REPORT.built_at });
  });

  it("no build requested yet: live", () => {
    expect(buildState(REPORT, null, at("13:00")).kind).toBe("live");
  });

  it("requested after the build, under 10 minutes ago: in progress", () => {
    // The old rule warned at once here: the last build was hours before the request.
    const report = { ...REPORT, built_at: iso("08:00") };
    expect(buildState(report, iso("12:00"), at("12:09"))).toEqual({
      kind: "building",
      builtAt: iso("08:00"),
      calledAt: iso("12:00"),
    });
  });

  it("requested after the build, over 10 minutes ago: failed or still running", () => {
    expect(buildState(REPORT, iso("12:30"), at("12:41"))).toEqual({
      kind: "failed",
      builtAt: REPORT.built_at,
      calledAt: iso("12:30"),
    });
  });

  it("a failed build 5 minutes after a good one is caught (the old rule missed it)", () => {
    // Good build at 12:00; a Publish at 12:05 whose build fails; looked at 12:16.
    expect(buildState(REPORT, iso("12:05"), at("12:16")).kind).toBe("failed");
    expect(buildState(REPORT, iso("12:05"), at("12:14")).kind).toBe("building");
  });

  it("a request at the very time of the build is not taken as live", () => {
    expect(buildState(REPORT, REPORT.built_at, at("12:20")).kind).toBe("failed");
  });
});

describe("the limits in words", () => {
  it("well inside both limits: no warning", () => {
    expect(describeLimits({ ...REPORT, home_js_bytes: 130_000 })).toEqual({
      js: "Home page JS: 130.0 of 150.0 kB",
      jsRoom: "Room left: 20.0 kB under the 150.0 kB target, 20.0 kB under the 150.0 kB allowed.",
      allowedByOwner: null,
      jsNear: null,
      jsTargetNear: null,
      line: "Header line: 1640 of 2000 characters",
      lineRoom: "Room left: 360 characters, about 6 more inline scripts at 54 characters each.",
      lineNear: null,
      cards: "Project cards on the home page: 4",
    });
  });

  it("within 10% of either limit: a warning for each", () => {
    const limits = describeLimits({ ...REPORT, home_js_bytes: 147_917, header_longest_line: 1800 });
    expect(limits.jsNear).toBe("Close to the limit: 2.1 kB left before a build fails.");
    expect(limits.lineNear).toBe("Close to the limit: 200 characters left before a build fails.");
    expect(describeLimits({ ...REPORT, home_js_bytes: 134_999, header_longest_line: 1799 })).toMatchObject({
      jsNear: null,
      lineNear: null,
    });
  });

  it("over the target with the owner's figure: says so, and measures nearness against that figure", () => {
    const limits = describeLimits({ ...REPORT, home_js_bytes: 151_200, home_js_allowed_bytes: 152_000 });
    expect(limits.js).toBe("Home page JS: 151.2 of 150.0 kB");
    expect(limits.allowedByOwner).toBe("Over target by 1.2 kB, allowed by you (up to 152.0 kB).");
    expect(limits.jsNear).toBe("Close to the limit: 0.8 kB left before a build fails.");
  });

  it("an allowed figure with the page under the target: nothing about the override", () => {
    const limits = describeLimits({ ...REPORT, home_js_allowed_bytes: 160_000 });
    expect(limits.allowedByOwner).toBeNull();
    expect(limits.jsNear).toBeNull();
  });
});
