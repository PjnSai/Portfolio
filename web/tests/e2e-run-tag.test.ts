import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runTag } from "../e2e/fixtures/run-tag";

const E2E = fileURLToPath(new URL("../e2e/", import.meta.url));

// The modules of the admin suite share one process and one database, and
// search the inbox for their own tag. Two tags taken from the clock in the same
// millisecond were equal, so one module's search found the other's messages.
describe("e2e run tags", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("differ, and neither holds the other, when made in the same millisecond", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T10:00:00.000Z"));
    const cv = runTag("cvadmin");
    const inbox = runTag("inbox");
    expect(cv).toMatch(/^cvadmin[0-9a-f]{12}$/);
    expect(inbox).toMatch(/^inbox[0-9a-f]{12}$/);
    expect(cv.includes(inbox)).toBe(false);
    expect(inbox.includes(cv)).toBe(false);
    expect(runTag("inbox")).not.toBe(inbox);
  });

  it("refuses a prefix that could make one tag part of another", () => {
    expect(() => runTag("")).toThrow();
    expect(() => runTag("cv1")).toThrow();
    expect(() => runTag("Inbox")).toThrow();
  });

  it("no admin-suite module takes its module-level tag from the clock", () => {
    const modules = readdirSync(E2E).filter((name) => /^[a-z0-9-]+-tests\.ts$/.test(name));
    expect(modules.length).toBeGreaterThan(0);
    const clockTag = /^const [A-Za-z_]+ = Date\.now\(\)/;
    const found = modules.flatMap((name) =>
      readFileSync(join(E2E, name), "utf8")
        .split(/\r?\n/)
        .map((line, index) => ({ line, at: `${name}:${index + 1}` }))
        .filter(({ line }) => clockTag.test(line))
        .map(({ at }) => at),
    );
    expect(found).toEqual([]);
  });
});
