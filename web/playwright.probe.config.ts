import { availableParallelism } from "node:os";
import { defineConfig, devices } from "@playwright/test";
import e2e from "./playwright.config";

// Diagnostic probe for Firefox's missing load event (`npm run` is not wired;
// run `npx playwright test --config playwright.probe.config.ts`).
// PROBE_MODE:
//   parallel (default)  PROBE_WORKERS workers (default 3), nothing else running
//   busy                one worker, as the matrix runs, with the 3D home page
//                       animating in a second tab and PROBE_BURNERS spinning
//                       Node processes (default: cores minus one)
//   single              one worker, nothing else running
// PROBE_LOADS is the total number of page loads (default 400).
// PROBE_SKIP_BUILD=1 serves the build already in out/.

export const MODE = (process.env.PROBE_MODE ?? "parallel") as "parallel" | "busy" | "single";
const workers = MODE === "parallel" ? Number(process.env.PROBE_WORKERS ?? 3) : 1;

const [api, site] = e2e.webServer as NonNullable<Extract<typeof e2e.webServer, unknown[]>>;
const skipBuild = process.env.PROBE_SKIP_BUILD === "1";

export default defineConfig({
  ...e2e,
  testDir: "probe",
  fullyParallel: true,
  retries: 0,
  workers,
  timeout: 0,
  // The probe's own log goes to test-results/firefox-probe (probe/setup.ts),
  // outside the folder Playwright empties at start.
  outputDir: "test-results/probe-output",
  reporter: [["list"]],
  globalSetup: "./probe/setup.ts",
  globalTeardown: "./probe/summary.ts",
  metadata: { mode: MODE, workers, cores: availableParallelism() },
  projects: [{ name: "firefox", use: { ...devices["Desktop Firefox"] } }],
  webServer: skipBuild ? [api, { ...site, command: "npm start", timeout: 30_000 }] : [api, site],
});
