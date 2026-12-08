import { describe, expect, it } from "vitest";
import {
  type BuildReport,
  buildState,
  describeLastBuild,
  LAST_BUILD_SCOPE,
  LOW_ROOM_BYTES,
} from "@/lib/admin/build-report";

const REPORT: BuildReport = {
  version: 1,
  built_at: "2026-12-04T12:00:00.000Z",
  home_js_bytes: 140_000,
  home_js_target_bytes: 150_000,
  home_js_allowed_bytes: 155_000,
  header_longest_line: 560,
  header_line_limit: 2000,
  header_rules: 34,
  header_rule_limit: 100,
  project_cards: 4,
};
const AFTER = new Date("2026-12-04T13:00:00.000Z");

const note = (changes: Partial<BuildReport> = {}, calledAt: string | null = null, now = AFTER) => {
  const report = { ...REPORT, ...changes };
  return describeLastBuild(report, buildState(report, calledAt, now));
};
const low = (n: ReturnType<typeof note>) => n.warnings.filter((w) => w.startsWith("Under 1 kB left"));

describe("the last build note in the Publish step", () => {
  it("says the figures in plain words, as in the owner's example", () => {
    const n = note({ home_js_bytes: 150_600 });
    expect(n.figures).toBe(
      "Last build: 150.6 of 155 kB allowed (target 150). About 4 kB left. Header line 560 of 2000.",
    );
    expect(n.kind).toBe("live");
    expect(n.progress).toBeNull();
  });

  it("always says it describes the last build, not the content being published now", () => {
    expect(LAST_BUILD_SCOPE).toBe("This describes the last build, not the content you are publishing now.");
    const states = [
      note(),
      note({}, "2026-12-04T12:30:00.000Z", new Date("2026-12-04T12:35:00.000Z")),
      note({}, "2026-12-04T12:30:00.000Z", new Date("2026-12-04T12:50:00.000Z")),
      describeLastBuild(null, { kind: "missing" }),
    ];
    for (const n of states) expect(n.scope).toBe(LAST_BUILD_SCOPE);
  });

  it("fine: no warning when there is room and the build is within target", () => {
    const n = note({ home_js_bytes: 120_000 });
    expect(n.warnings).toEqual([]);
    expect(n.figures).toContain("About 35 kB left.");
  });

  describe("under 1 kB left is measured against the allowed figure, not the 150 kB target", () => {
    it("the boundary: 1000 bytes left is fine, 999 warns", () => {
      expect(LOW_ROOM_BYTES).toBe(1000);
      expect(low(note({ home_js_bytes: 154_000 }))).toEqual([]);
      expect(low(note({ home_js_bytes: 154_001 }))).toHaveLength(1);
    });

    it("close to the target but far from the allowed figure: no low-room warning", () => {
      const n = note({ home_js_bytes: 149_900, home_js_allowed_bytes: 155_000 });
      expect(low(n)).toEqual([]);
      expect(n.figures).toContain("About 5 kB left.");
    });

    it("over the target but 4 kB from the allowed figure: only the over-target warning", () => {
      const n = note({ home_js_bytes: 151_000, home_js_allowed_bytes: 155_000 });
      expect(low(n)).toEqual([]);
      expect(n.warnings).toEqual([
        "Over the 150 kB target by 1.0 kB. It passes only because you allowed up to 155 kB.",
      ]);
    });

    it("with no allowed figure set (it equals the target), the target is the limit", () => {
      const n = note({ home_js_bytes: 149_500, home_js_allowed_bytes: 150_000 });
      expect(low(n)).toHaveLength(1);
      expect(n.figures).toContain("Under 1 kB left.");
    });

    it("under 1 kB left of the allowed figure, and over the target: both warnings", () => {
      const n = note({ home_js_bytes: 154_500 });
      expect(n.warnings).toEqual([
        "Under 1 kB left of the 155 kB allowed. The next publish with more content could fail the build.",
        "Over the 150 kB target by 4.5 kB. It passes only because you allowed up to 155 kB.",
      ]);
    });

    it("a report over the allowed figure says so", () => {
      expect(note({ home_js_bytes: 155_500 }).warnings[0]).toBe(
        "The last build was 0.5 kB over the 155 kB allowed.",
      );
    });
  });

  it("no report: a warning, no figures", () => {
    const n = describeLastBuild(null, { kind: "missing" });
    expect(n.kind).toBe("missing");
    expect(n.figures).toBeNull();
    expect(n.warnings).toHaveLength(1);
    expect(n.warnings[0]).toContain("No build report found yet");
  });

  it("a build in progress: a plain message that is not a warning, with the previous figures", () => {
    const n = note({}, "2026-12-04T12:58:00.000Z");
    expect(n.kind).toBe("building");
    expect(n.progress).toMatch(/^Build in progress \(requested /);
    expect(n.progress).toContain("every 20 seconds");
    expect(n.progress).toContain("from the build before it");
    expect(n.warnings).toEqual([]);
    expect(n.figures).toContain("Last build: 140.0 of 155 kB allowed");
  });

  it("a build 10 minutes after the publish and still not live: the has-not-gone-live warning", () => {
    const n = note({}, "2026-12-04T12:49:00.000Z");
    expect(n.kind).toBe("failed");
    expect(n.progress).toBeNull();
    expect(n.warnings[0]).toContain("The latest publish has not gone live: the build failed or is still running.");
    expect(n.figures).toContain("Last build: 140.0 of 155 kB allowed");
  });

  it("a build that went live after the publish: the final figures, no progress", () => {
    const n = note({}, "2026-12-04T11:59:00.000Z");
    expect(n.kind).toBe("live");
    expect(n.progress).toBeNull();
    expect(n.warnings).toEqual([]);
  });
});
