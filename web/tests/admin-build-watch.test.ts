import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type BuildReport, buildState } from "@/lib/admin/build-report";
import { REREAD_MS, type Read, watchBuild } from "@/lib/admin/build-watch";

const T0 = "2026-12-04T12:00:00.000Z";
const OLD: BuildReport = {
  version: 1,
  built_at: "2026-12-04T11:00:00.000Z",
  home_js_bytes: 140_000,
  home_js_target_bytes: 150_000,
  home_js_allowed_bytes: 155_000,
  header_longest_line: 560,
  header_line_limit: 2000,
  header_rules: 34,
  header_rule_limit: 100,
  project_cards: 4,
};
const NEW: BuildReport = { ...OLD, built_at: "2026-12-04T12:01:30.000Z", home_js_bytes: 150_600 };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(T0));
});
afterEach(() => vi.useRealTimers());

function start(reports: (BuildReport | null)[], calledAt: string | null = T0) {
  let n = 0;
  const reads: Read[] = [];
  const fetchReport = vi.fn(async () => reports[Math.min(n++, reports.length - 1)]);
  const stop = watchBuild({ calledAt, fetchReport, onRead: (read) => reads.push(read) });
  return { reads, fetchReport, stop };
}
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("re-reading the build report after a publish", () => {
  it("reads at once, then every 20 seconds while the report is older than the publish", async () => {
    expect(REREAD_MS).toBe(20_000);
    const { fetchReport } = start([OLD]);
    await advance(0);
    expect(fetchReport).toHaveBeenCalledTimes(1);
    await advance(19_999);
    expect(fetchReport).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(fetchReport).toHaveBeenCalledTimes(2);
    await advance(20_000);
    expect(fetchReport).toHaveBeenCalledTimes(3);
  });

  it("stops once built_at is later than the publish time, and the last read shows the final figures", async () => {
    const { reads, fetchReport } = start([OLD, OLD, NEW]);
    await advance(40_000);
    expect(fetchReport).toHaveBeenCalledTimes(3);
    const last = reads[reads.length - 1];
    expect(last.report).toEqual(NEW);
    expect(buildState(last.report, T0, last.at).kind).toBe("live");
    await advance(5 * 60_000);
    expect(fetchReport).toHaveBeenCalledTimes(3);
  });

  it("stops after 10 minutes with the report still older: the last read is the has-not-gone-live state", async () => {
    const { reads, fetchReport } = start([OLD]);
    await advance(9 * 60_000 + 59_000);
    const before = fetchReport.mock.calls.length;
    expect(buildState(OLD, T0, reads[reads.length - 1].at).kind).toBe("building");
    await advance(1_000);
    const last = reads[reads.length - 1];
    expect(buildState(last.report, T0, last.at).kind).toBe("failed");
    const total = fetchReport.mock.calls.length;
    expect(total).toBe(before + 1);
    await advance(30 * 60_000);
    expect(fetchReport).toHaveBeenCalledTimes(total);
  });

  it("does not keep reading when there is no report, or no publish to wait for", async () => {
    const none = start([null]);
    await advance(5 * 60_000);
    expect(none.fetchReport).toHaveBeenCalledTimes(1);
    const idle = start([OLD], null);
    await advance(5 * 60_000);
    expect(idle.fetchReport).toHaveBeenCalledTimes(1);
  });

  it("a report that goes missing mid-watch ends the watch", async () => {
    const { fetchReport } = start([OLD, null]);
    await advance(60_000);
    expect(fetchReport).toHaveBeenCalledTimes(2);
  });

  it("stop() ends it, and a read that arrives after is dropped", async () => {
    let release: (report: BuildReport) => void = () => undefined;
    const reads: Read[] = [];
    const fetchReport = vi.fn(() => new Promise<BuildReport | null>((resolve) => (release = resolve)));
    const stop = watchBuild({ calledAt: T0, fetchReport, onRead: (read) => reads.push(read) });
    stop();
    release(OLD);
    await advance(60_000);
    expect(reads).toEqual([]);
    expect(fetchReport).toHaveBeenCalledTimes(1);

    const running = start([OLD]);
    await advance(20_000);
    running.stop();
    const calls = running.fetchReport.mock.calls.length;
    await advance(5 * 60_000);
    expect(running.fetchReport).toHaveBeenCalledTimes(calls);
  });
});
