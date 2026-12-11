import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, cpus } from "node:os";
import { resolve } from "node:path";

export const OUT = resolve(__dirname, "../test-results/firefox-probe");

export default async function setup() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const mode = process.env.PROBE_MODE ?? "parallel";
  const pkg = JSON.parse(
    readFileSync(resolve(__dirname, "../node_modules/@playwright/test/package.json"), "utf8"),
  ) as { version: string };
  const burners: ChildProcess[] = [];
  if (mode === "busy") {
    const count = Number(process.env.PROBE_BURNERS ?? Math.max(1, availableParallelism() - 1));
    for (let i = 0; i < count; i++) {
      burners.push(spawn(process.execPath, ["-e", "for(;;){}"], { stdio: "ignore" }));
    }
  }
  writeFileSync(
    resolve(OUT, "env.json"),
    JSON.stringify(
      {
        playwright: pkg.version,
        nproc: availableParallelism(),
        cpu: cpus()[0]?.model,
        platform: process.platform,
        node: process.version,
        mode,
        loads: Number(process.env.PROBE_LOADS ?? 400),
        burners: burners.length,
        pauseMs: Number(process.env.PROBE_PAUSE_MS || 0),
        freshBrowser: process.env.PROBE_FRESH_BROWSER === "1",
        warmupMs: Number(process.env.PROBE_WARMUP_MS || 0),
        waitMode: process.env.PROBE_WAIT_MODE === "commit-ready" ? "commit-ready" : "load",
        route: process.env.PROBE_ROUTE === "1",
        gotoTimeout: Number(process.env.PROBE_GOTO_TIMEOUT || 30_000),
        skipSecond: process.env.PROBE_SKIP_SECOND === "1",
        started: new Date().toISOString(),
      },
      null,
      2,
    ) + "\n",
  );
  return async () => {
    for (const burner of burners) burner.kill();
  };
}
