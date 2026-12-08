import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LastBuildView } from "@/components/admin/BuildLimits";
import { type BuildReport, buildState } from "@/lib/admin/build-report";

const REPORT: BuildReport = {
  version: 1,
  built_at: "2026-12-04T12:00:00.000Z",
  home_js_bytes: 150_600,
  home_js_target_bytes: 150_000,
  home_js_allowed_bytes: 155_000,
  header_longest_line: 560,
  header_line_limit: 2000,
  header_rules: 34,
  header_rule_limit: 100,
  project_cards: 4,
};
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const view = (report: BuildReport | null, calledAt: string | null, now: string) =>
  renderToStaticMarkup(<LastBuildView report={report} state={buildState(report, calledAt, new Date(now))} />);

describe("the last build notice", () => {
  it("live: the figures, the over-target warning and the scope sentence", () => {
    const html = view(REPORT, "2026-12-04T11:59:00.000Z", "2026-12-04T13:00:00.000Z");
    expect(html).toContain('data-testid="last-build"');
    expect(text(html)).toContain(
      "Last build: 150.6 of 155 kB allowed (target 150). About 4 kB left. Header line 560 of 2000.",
    );
    expect(html).toContain('data-testid="last-build-warning"');
    expect(html).not.toContain("last-build-progress");
    expect(text(html)).toContain("This describes the last build, not the content you are publishing now.");
  });

  it("in progress: Build in progress, no warning", () => {
    const html = view({ ...REPORT, home_js_bytes: 140_000 }, "2026-12-04T12:58:00.000Z", "2026-12-04T13:00:00.000Z");
    expect(html).toContain('data-state="building"');
    expect(text(html)).toContain("Build in progress");
    expect(html).not.toContain("last-build-warning");
  });

  it("past 10 minutes and not live: the has-not-gone-live warning", () => {
    const html = view(REPORT, "2026-12-04T12:30:00.000Z", "2026-12-04T12:45:00.000Z");
    expect(html).toContain('data-state="failed"');
    expect(text(html)).toContain("The latest publish has not gone live");
    expect(html).not.toContain("last-build-progress");
  });

  it("no report: a warning and no figures", () => {
    const html = view(null, null, "2026-12-04T13:00:00.000Z");
    expect(html).toContain('data-state="missing"');
    expect(text(html)).toContain("No build report found yet");
    expect(html).not.toContain("last-build-figures");
  });
});
