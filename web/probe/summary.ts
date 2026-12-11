import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { OUT } from "./setup";

type Load = {
  index: number;
  path: string;
  width: number;
  js: boolean;
  ok: boolean;
  ms: number;
  firefox: string;
  readyState?: unknown;
  diagnostics?: { readyState: unknown };
  domContentLoadedOnSecondPage?: { ok: boolean; skipped?: boolean };
  lateEvents?: unknown[];
};

/** Writes summary.json beside the per-load lines and prints it. */
export default async function summary() {
  const loads: Load[] = readdirSync(OUT)
    .filter((name) => name.startsWith("loads-") && name.endsWith(".jsonl"))
    .flatMap((name) => readFileSync(resolve(OUT, name), "utf8").split("\n").filter(Boolean))
    .map((line) => JSON.parse(line) as Load)
    .sort((a, b) => a.index - b.index);
  const env = JSON.parse(readFileSync(resolve(OUT, "env.json"), "utf8")) as Record<string, unknown>;
  const failed = loads.filter((load) => !load.ok);
  const count = (list: Load[], key: (load: Load) => string) =>
    list.reduce<Record<string, number>>((all, load) => ({ ...all, [key(load)]: (all[key(load)] ?? 0) + 1 }), {});
  const times = loads.filter((load) => load.ok).map((load) => load.ms).sort((a, b) => a - b);
  const pct = (p: number) => times[Math.min(times.length - 1, Math.floor((p / 100) * times.length))] ?? null;
  const result = {
    ...env,
    firefox: loads[0]?.firefox ?? null,
    finished: new Date().toISOString(),
    loads: loads.length,
    timeouts: failed.length,
    okLoadMs: { p50: pct(50), p95: pct(95), p99: pct(99), max: times.at(-1) ?? null },
    timeoutsByPath: count(failed, (load) => load.path),
    timeoutsByWidth: count(failed, (load) => String(load.width)),
    timeoutsByJs: count(failed, (load) => (load.js ? "js" : "no-js")),
    readyStateAtTimeout: count(failed, (load) => JSON.stringify(load.diagnostics?.readyState ?? null)),
    domContentLoadedOnSecondPage: count(failed, (load) =>
      load.domContentLoadedOnSecondPage?.skipped
        ? "skipped"
        : load.domContentLoadedOnSecondPage?.ok
          ? "ok"
          : "failed",
    ),
    loadArrivedLate: failed.filter((load) => (load.lateEvents ?? []).length > 0).length,
    failedIndexes: failed.map((load) => load.index),
  };
  writeFileSync(resolve(OUT, "summary.json"), JSON.stringify(result, null, 2) + "\n");
  process.stdout.write(`\nFirefox probe summary (${OUT}):\n${JSON.stringify(result, null, 2)}\n`);
}
