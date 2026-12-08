// Re-reads the build report after a publish until the build has gone live or
// the 10-minute window has passed. No React here, so tests drive it with fake
// timers.

import { type BuildReport, buildState } from "./build-report";

/** How often the report is read again while a build is in progress. */
export const REREAD_MS = 20_000;

export type Read = { report: BuildReport | null; at: Date };

/**
 * Reads the report now and, while the build requested at `calledAt` is still
 * in progress, again every `intervalMs`. It stops on the first read that is
 * live, missing or past the 10 minutes. Returns a function that stops it for
 * good; a read that arrives after that is dropped.
 */
export function watchBuild(options: {
  calledAt: string | null;
  fetchReport: () => Promise<BuildReport | null>;
  onRead: (read: Read) => void;
  intervalMs?: number;
  now?: () => Date;
}): () => void {
  const { calledAt, fetchReport, onRead, intervalMs = REREAD_MS, now = () => new Date() } = options;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function read() {
    const report = await fetchReport();
    if (stopped) return;
    const at = now();
    onRead({ report, at });
    if (buildState(report, calledAt, at).kind === "building") {
      timer = setTimeout(() => void read(), intervalMs);
    }
  }

  void read();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
