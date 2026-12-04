import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { allowedBytes, buildReport, projectCards, REPORT_FILE } from "@/lib/build-report";
import { buildRules, headersFor, MAX_LINE, parseRules, writeRules } from "@/lib/pages-headers";

const SCRIPT = fileURLToPath(new URL("../scripts/write-headers.ts", import.meta.url));
const CHUNK = "/_next/static/chunks/home.js";
const CARD = '<li class="showcase__slot" data-slot="true"><article>Card</article></li>';

let dir = "";
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

/** Runs write-headers.ts on an export whose home page loads `jsBytes` of incompressible JS. */
function build(jsBytes: number, env: Record<string, string> = {}, extraHome = "") {
  dir = mkdtempSync(join(tmpdir(), "build-report-"));
  const files: Record<string, string | Buffer> = {
    "out/index.html": `<html><head><script src="${CHUNK}"></script></head><body><ul>${CARD.repeat(3)}</ul>${extraHome}</body></html>`,
    "out/404.html": "<html><body>Not found</body></html>",
    "out/projects.html": "<html><body>Projects</body></html>",
    [`out${CHUNK}`]: randomBytes(jsBytes),
  };
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  const run = spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", SCRIPT], {
    cwd: dir,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", ...env },
  });
  const reportPath = join(dir, "out", REPORT_FILE);
  return {
    run,
    report: existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, "utf8")) : null,
    headers: existsSync(join(dir, "out/_headers")),
  };
}

describe("HOME_JS_ALLOWED_KB", () => {
  it.each([
    [undefined, 150_000],
    ["", 150_000],
    ["  ", 150_000],
    ["150", 150_000],
    ["152", 152_000],
    ["151.5", 151_500],
    [" 152 ", 152_000],
    ["200", 200_000],
  ])("%j allows %i bytes", (value, bytes) => {
    expect(allowedBytes({ HOME_JS_ALLOWED_KB: value })).toBe(bytes);
  });

  it.each(["149", "149.9", "200.1", "201", "1520", "abc", "152kB", "152 kB", "-152", "1e2", "152.25", "0x98", "Infinity"])(
    "%j fails the build with a clear message",
    (value) => {
      expect(() => allowedBytes({ HOME_JS_ALLOWED_KB: value })).toThrow(
        /HOME_JS_ALLOWED_KB must be a number of kB from 150 to 200, for example 152/,
      );
    },
  );
});

describe("project cards in the home page", () => {
  it("counts each card slot once, and not the page data that names the attribute", () => {
    expect(projectCards(CARD.repeat(8))).toBe(8);
    expect(projectCards('<li data-slot="true"></li><li class="x" data-slot>')).toBe(2);
    expect(projectCards('<script>self.__next_f.push([1,"{\\"data-slot\\":true}"])</script>')).toBe(0);
    expect(projectCards('<li data-slots="1"></li><div data-slot="true"></div>')).toBe(0);
  });
});

describe("the report file", () => {
  it("sits under /desk, so it is private and never cached", () => {
    expect(REPORT_FILE).toBe("desk/build-report.json");
    const page = { route: "/", html: "<p>Home</p>" };
    const rules = parseRules(writeRules(buildRules([page], { route: "", html: "" }, "")));
    const headers = headersFor(rules, `/${REPORT_FILE}`);
    expect(headers.get("cache-control")).toBe("no-store");
    expect(headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });

  it("holds the measured figures and limits, and nothing else", () => {
    const report = buildReport({
      homeJs: 149_639,
      allowed: 152_000,
      headers: "/*\n  X-A: b\n/x\n  X-Long: c\n",
      homeHtml: CARD.repeat(8),
      builtAt: new Date("2026-12-04T14:02:11.000Z"),
    });
    expect(report).toEqual({
      version: 1,
      built_at: "2026-12-04T14:02:11.000Z",
      home_js_bytes: 149_639,
      home_js_target_bytes: 150_000,
      home_js_allowed_bytes: 152_000,
      header_longest_line: 11,
      header_line_limit: 2000,
      header_rules: 2,
      header_rule_limit: 100,
      project_cards: 8,
    });
  });
});

describe("the build (write-headers.ts)", () => {
  it("writes the report when the home page is under the target", () => {
    const before = Date.now();
    const { run, report, headers } = build(100_000);
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(headers).toBe(true);
    expect(report.home_js_bytes).toBeGreaterThan(100_000);
    expect(report.home_js_bytes).toBeLessThan(150_000);
    expect(report.home_js_target_bytes).toBe(150_000);
    expect(report.home_js_allowed_bytes).toBe(150_000);
    expect(report.project_cards).toBe(3);
    expect(report.header_line_limit).toBe(MAX_LINE);
    expect(report.header_longest_line).toBeGreaterThan(0);
    expect(report.header_rules).toBeGreaterThan(0);
    expect(Date.parse(report.built_at)).toBeGreaterThanOrEqual(before - 1000);
    expect(Date.parse(report.built_at)).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it("fails over the 150 kB target and leaves no report or _headers", () => {
    const { run, report, headers } = build(151_000);
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/Home page initial JS is 151\.\d kB gzipped, over the 150\.0 kB allowed/);
    expect(report).toBeNull();
    expect(headers).toBe(false);
  });

  it("passes over the target when the owner allows more, and says so in the report", () => {
    const { run, report } = build(151_000, { HOME_JS_ALLOWED_KB: "152" });
    expect(run.status).toBe(0);
    expect(report.home_js_bytes).toBeGreaterThan(150_000);
    expect(report.home_js_target_bytes).toBe(150_000);
    expect(report.home_js_allowed_bytes).toBe(152_000);
  });

  it("still fails over the figure the owner allows", () => {
    const { run, report } = build(153_000, { HOME_JS_ALLOWED_KB: "152" });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/over the 152\.0 kB allowed \(target 150 kB\)/);
    expect(report).toBeNull();
  });

  it("fails on a bad override, even when the page is small", () => {
    const { run, report } = build(10_000, { HOME_JS_ALLOWED_KB: "1520" });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/HOME_JS_ALLOWED_KB must be a number of kB from 150 to 200/);
    expect(report).toBeNull();
  });

  it("cannot be talked past the header line limit", () => {
    // Every inline script adds a hash to the home page's policy line.
    const scripts = Array.from({ length: 45 }, (_, i) => `<script>self.x${i}=1</script>`).join("");
    const { run, report, headers } = build(10_000, { HOME_JS_ALLOWED_KB: "200" }, scripts);
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/_headers line over 2000 characters/);
    expect(report).toBeNull();
    expect(headers).toBe(false);
  });
});
