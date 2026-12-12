import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";

// The Site limits panel on /desk/settings, the build state line on every /desk
// page, and the card size notice in the project editor. It signs in as
// look-options.spec.ts does. The build report and the time of the last build
// request are stubbed per test (no Cloudflare); nothing is saved or published.

const API = "http://localhost:8100";
const read = (name: string) => readFileSync(resolve(__dirname, "../../api", name), "utf8").trim();
const access = read(".e2e-access-token");

test.beforeEach(async ({ context }) => {
  await context.route(`${API}/**`, (route) =>
    route.continue({ headers: { ...route.request().headers(), "cf-access-jwt-assertion": access } }),
  );
  await context.addCookies([
    {
      name: "__Host-session",
      value: read(".e2e-session-token"),
      domain: "localhost",
      path: "/",
      httpOnly: true,
      secure: true,
      sameSite: "Strict",
    },
  ]);
});

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const REPORT = {
  version: 1,
  built_at: minutesAgo(60),
  home_js_bytes: 140_000,
  home_js_target_bytes: 150_000,
  home_js_allowed_bytes: 150_000,
  header_longest_line: 1640,
  header_line_limit: 2000,
  header_rules: 34,
  header_rule_limit: 100,
  project_cards: 4,
};

/** Serves this report (or a 404) and makes the last build request `calledAt`. */
async function stub(page: Page, report: object | null, calledAt: string | null) {
  await page.route("**/desk/build-report.json", (route) =>
    report ? route.fulfill({ json: report, headers: { "Cache-Control": "no-store" } }) : route.fulfill({ status: 404, body: "" }),
  );
  await page.route(`${API}/api/v1/admin/deploy`, async (route) => {
    const response = await route.fetch({ headers: { ...route.request().headers(), "cf-access-jwt-assertion": access } });
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, called_at: calledAt, pending: false, result: calledAt ? "ok" : null } });
  });
}

async function openSettings(page: Page) {
  await page.goto("/desk/settings");
  await expect(page.getByRole("heading", { level: 2, name: "Site limits" })).toBeVisible();
  return page.getByTestId("build-limits");
}

test("the real report of this build is read from the site's own origin under the admin policy", async ({ page }) => {
  const blocked: string[] = [];
  page.on("console", (message) => {
    if (/Content Security Policy|Refused to connect/i.test(message.text())) blocked.push(message.text());
  });
  const answer = page.waitForResponse((response) => response.url().endsWith("/desk/build-report.json"));
  const panel = await openSettings(page);
  const response = await answer;
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toBe("no-store");
  expect(response.headers()["x-robots-tag"]).toBe("noindex, nofollow");
  await expect(panel.getByTestId("limit-js")).toContainText(/Home page JS: \d+\.\d of 150\.0 kB/);
  await expect(panel.getByTestId("limit-line")).toContainText(/Header line: \d+ of 2000 characters/);
  await expect(panel.getByTestId("limit-cards")).toContainText(/Project cards on the home page: \d+/);
  expect(blocked).toEqual([]);
});

test("fine: the figures, no warning, and when the live site was built", async ({ page }) => {
  await stub(page, { ...REPORT, home_js_bytes: 130_000 }, minutesAgo(61));
  const panel = await openSettings(page);
  await expect(panel.getByTestId("limit-js")).toContainText("Home page JS: 130.0 of 150.0 kB");
  await expect(panel.getByTestId("limit-line")).toContainText("Header line: 1640 of 2000 characters");
  await expect(panel.getByTestId("limit-cards")).toContainText("Project cards on the home page: 4");
  await expect(panel.getByTestId("build-state")).toHaveAttribute("data-state", "live");
  await expect(panel.getByTestId("limit-js-near")).toHaveCount(0);
  await expect(panel.getByTestId("limit-line-near")).toHaveCount(0);
  await expect(panel.getByTestId("limit-js-allowed")).toHaveCount(0);
});

test("near a limit: a warning beside each figure within 10%", async ({ page }) => {
  await stub(page, { ...REPORT, home_js_bytes: 147_917, header_longest_line: 1960 }, minutesAgo(61));
  const panel = await openSettings(page);
  await expect(panel.getByTestId("limit-js-near")).toHaveText("Close to the limit: 2.1 kB left before a build fails.");
  await expect(panel.getByTestId("limit-line-near")).toHaveText("Close to the limit: 40 characters left before a build fails.");
});

test("over the target, allowed by the owner", async ({ page }) => {
  await stub(page, { ...REPORT, home_js_bytes: 151_200, home_js_allowed_bytes: 152_000 }, minutesAgo(61));
  const panel = await openSettings(page);
  await expect(panel.getByTestId("limit-js")).toContainText("Home page JS: 151.2 of 150.0 kB");
  await expect(panel.getByTestId("limit-js-allowed")).toHaveText("Over target by 1.2 kB, allowed by you (up to 152.0 kB).");
});

test("a build requested under 10 minutes ago: in progress, on every /desk page", async ({ page }) => {
  await stub(page, REPORT, minutesAgo(3));
  await page.goto("/desk/sections");
  const line = page.getByTestId("build-state");
  await expect(line).toHaveAttribute("data-state", "building");
  await expect(line).toContainText("A build is in progress");
});

test("a build requested over 10 minutes ago and not live: the plain failure message", async ({ page }) => {
  await stub(page, REPORT, minutesAgo(12));
  await page.goto("/desk/sections");
  const line = page.getByTestId("build-state");
  await expect(line).toHaveAttribute("data-state", "failed");
  await expect(line).toContainText(
    "The latest publish has not gone live: the build failed or is still running. The live site was built at",
  );
  const panel = await openSettings(page);
  await expect(panel.getByTestId("build-state")).toHaveAttribute("data-state", "failed");
  await expect(panel.getByTestId("limit-js")).toContainText("Home page JS: 140.0 of 150.0 kB");
});

test("a failed build 5 minutes after a good one is still caught", async ({ page }) => {
  await stub(page, { ...REPORT, built_at: minutesAgo(16) }, minutesAgo(11));
  await page.goto("/desk/sections");
  await expect(page.getByTestId("build-state")).toHaveAttribute("data-state", "failed");
});

test("no report: says so, never that all is well", async ({ page }) => {
  await stub(page, null, minutesAgo(61));
  const panel = await openSettings(page);
  await expect(panel.getByTestId("build-state")).toHaveAttribute("data-state", "missing");
  await expect(panel.getByTestId("build-state")).toContainText("No build report found yet");
  await expect(panel.getByTestId("limit-js")).toHaveCount(0);
  await expect(page.getByText("The live site was built at")).toHaveCount(0);
});

test("the project editor says when a card is bigger than planned, and keeps Add item", async ({ page }) => {
  await page.goto("/desk/sections");
  await page
    .getByTestId("section-row")
    .filter({ hasText: /Projects ·/ })
    .first()
    .getByRole("link")
    .click();
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Add item" }) });
  await form.getByLabel("Short description").fill("A".repeat(150));
  await expect(form.getByTestId("card-size-notice")).toHaveCount(0);
  await form.getByLabel("Short description").fill("A".repeat(250));
  await form.getByLabel("Tags").fill("a, b, c, d, e, f");
  const notice = form.getByTestId("card-size-notice");
  await expect(notice).toContainText("The short description is 250 characters; about 200 or fewer is planned for.");
  await expect(notice).toContainText("It has 6 tags; 5 or fewer is planned for.");
  await expect(notice).toContainText("It can still be saved.");
  await expect(form.getByRole("button", { name: "Add item" })).toBeEnabled();
});

// The Publish step's note about the last build, and the guide page.

const ALLOWED_155 = { ...REPORT, home_js_allowed_bytes: 155_000, header_longest_line: 560 };

test("Publish step: how much room the last build had left, said as the last build's", async ({ page }) => {
  await stub(page, { ...ALLOWED_155, home_js_bytes: 140_000 }, minutesAgo(61));
  await page.goto("/desk/settings");
  const note = page.getByTestId("last-build");
  await expect(note.getByTestId("last-build-figures")).toHaveText(
    "Last build: 140.0 of 155 kB allowed (target 150). About 15 kB left. Header line 560 of 2000.",
  );
  await expect(note).toContainText("This describes the last build, not the content you are publishing now.");
  await expect(note.getByTestId("last-build-warning")).toHaveCount(0);
  await expect(note.getByTestId("last-build-progress")).toHaveCount(0);
  await expect(page.locator("#publish").getByRole("button", { name: "Publish" })).toBeEnabled();
});

test("Publish step: under 1 kB left of the allowed figure warns; 4 kB left against 155 kB does not", async ({ page }) => {
  await stub(page, { ...ALLOWED_155, home_js_bytes: 154_500 }, minutesAgo(61));
  await page.goto("/desk/settings");
  const warnings = page.getByTestId("last-build").getByTestId("last-build-warning");
  await expect(warnings.first()).toContainText("Under 1 kB left of the 155 kB allowed.");
  await expect(warnings.nth(1)).toContainText("Over the 150 kB target by 4.5 kB.");
});

test("Publish step: over the target but with room left shows only the over-target warning", async ({ page }) => {
  await stub(page, { ...ALLOWED_155, home_js_bytes: 150_600 }, minutesAgo(61));
  await page.goto("/desk/settings");
  const note = page.getByTestId("last-build");
  await expect(note.getByTestId("last-build-figures")).toHaveText(
    "Last build: 150.6 of 155 kB allowed (target 150). About 4 kB left. Header line 560 of 2000.",
  );
  await expect(note.getByTestId("last-build-warning")).toHaveCount(1);
  await expect(note.getByTestId("last-build-warning")).toContainText("Over the 150 kB target by 0.6 kB.");
});

test("Publish step: no build report is a warning, never a quiet pass", async ({ page }) => {
  await stub(page, null, minutesAgo(61));
  await page.goto("/desk/settings");
  const note = page.getByTestId("last-build");
  await expect(note).toHaveAttribute("data-state", "missing");
  await expect(note.getByTestId("last-build-warning")).toContainText("No build report found yet");
  await expect(note.getByTestId("last-build-figures")).toHaveCount(0);
});

test("Publish step: the section editor shows the same note", async ({ page }) => {
  await stub(page, { ...ALLOWED_155, home_js_bytes: 140_000 }, minutesAgo(61));
  await page.goto("/desk/sections");
  await page.getByTestId("section-row").filter({ hasText: /Projects ·/ }).first().getByRole("link").click();
  await expect(page.locator("#publish").getByTestId("last-build-figures")).toContainText("Last build: 140.0 of 155 kB allowed");
});

// A publish with the clock paused at PUBLISHED_AT, so every 20 seconds is exact.
// The publish call is answered here (nothing is published) and the deploy
// state then says a build was requested at that moment.
const PUBLISHED_AT = "2026-12-04T12:10:00.000Z";

/** A read `seconds` after the publish, as the note shows it in `data-read-at`. */
function readAt(seconds: number) {
  return new Date(Date.parse(PUBLISHED_AT) + seconds * 1000).toISOString();
}

async function publishWatch(page: Page, report: () => object) {
  const seen = { reads: 0, calledAt: null as string | null };
  await page.clock.install({ time: new Date("2026-12-04T12:00:00.000Z") });
  await page.route("**/desk/build-report.json", (route) => {
    seen.reads += 1;
    return route.fulfill({ json: report(), headers: { "Cache-Control": "no-store" } });
  });
  await page.route(`${API}/api/v1/admin/deploy`, async (route) => {
    const response = await route.fetch({ headers: { ...route.request().headers(), "cf-access-jwt-assertion": access } });
    const body = await response.json();
    await route.fulfill({
      response,
      json: { ...body, called_at: seen.calledAt, pending: false, result: seen.calledAt ? "ok" : null },
    });
  });
  await page.route(`${API}/api/v1/admin/settings/publish`, (route) => {
    const request = route.request();
    const headers = {
      "access-control-allow-origin": request.headers().origin ?? "",
      "access-control-allow-credentials": "true",
      "access-control-allow-headers": request.headers()["access-control-request-headers"] ?? "*",
      "access-control-allow-methods": "POST, OPTIONS",
    };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    seen.calledAt = PUBLISHED_AT;
    return route.fulfill({ json: { cache_purged: true }, headers });
  });
  await page.goto("/desk/settings");
  await expect(page.getByTestId("last-build")).toHaveAttribute("data-state", "live");
  await page.clock.pauseAt(new Date(PUBLISHED_AT));
  return seen;
}

const OLD_REPORT = { ...ALLOWED_155, home_js_bytes: 140_000, built_at: "2026-12-04T11:00:00.000Z" };
const NEW_REPORT = { ...ALLOWED_155, home_js_bytes: 150_600, built_at: "2026-12-04T12:10:40.000Z" };

test("after Publish: Build in progress, re-read every 20 seconds, then the final figures and no more reads", async ({ page }) => {
  let report: object = OLD_REPORT;
  const seen = await publishWatch(page, () => report);
  const note = page.getByTestId("last-build");

  await page.locator("#publish").getByRole("button", { name: "Publish" }).click();
  await expect(note).toHaveAttribute("data-state", "building");
  await expect(note.getByTestId("last-build-progress")).toContainText("Build in progress");
  await expect(note.getByTestId("last-build-figures")).toContainText("Last build: 140.0 of 155 kB allowed");
  await expect(note.getByTestId("last-build-warning")).toHaveCount(0);
  // The request is counted when it leaves the page, the next timer is set
  // when the answer has been read; the clock moves only after that.
  await expect(note).toHaveAttribute("data-read-at", readAt(0));
  const first = seen.reads;
  await expect.poll(() => seen.reads).toBe(first);

  // Under 60 seconds only this notice re-reads, once every 20 seconds.
  await page.clock.runFor(19_000);
  expect(seen.reads).toBe(first);
  await page.clock.runFor(1_000);
  await expect(note).toHaveAttribute("data-read-at", readAt(20));
  expect(seen.reads).toBe(first + 1);
  await page.clock.runFor(20_000);
  await expect(note).toHaveAttribute("data-read-at", readAt(40));
  expect(seen.reads).toBe(first + 2);
  await expect(note).toHaveAttribute("data-state", "building");

  report = NEW_REPORT;
  await page.clock.runFor(20_000);
  await expect(note).toHaveAttribute("data-state", "live");
  await expect(note.getByTestId("last-build-progress")).toHaveCount(0);
  await expect(note.getByTestId("last-build-figures")).toHaveText(
    "Last build: 150.6 of 155 kB allowed (target 150). About 4 kB left. Header line 560 of 2000.",
  );

  await page.clock.runFor(60_000);
  await page.clock.runFor(60_000);
  const settled = seen.reads;
  for (let i = 0; i < 10; i += 1) await page.clock.runFor(60_000);
  await expect.poll(() => seen.reads).toBe(settled);
  await expect(note).toHaveAttribute("data-state", "live");
});

test("after Publish: still not live after 10 minutes stops re-reading and warns that it has not gone live", async ({ page }) => {
  const seen = await publishWatch(page, () => OLD_REPORT);
  const note = page.getByTestId("last-build");

  await page.locator("#publish").getByRole("button", { name: "Publish" }).click();
  await expect(note).toHaveAttribute("data-state", "building");
  await expect(note).toHaveAttribute("data-read-at", readAt(0));

  // One step is 20 seconds; the 30th is exactly 10 minutes after the publish.
  // Each step waits for its read to show, so the next timer is set before the
  // clock moves again.
  for (let step = 1; step <= 30; step += 1) {
    const before = seen.reads;
    await page.clock.runFor(20_000);
    await expect(note).toHaveAttribute("data-read-at", readAt(step * 20));
    expect(seen.reads).toBeGreaterThan(before);
    await expect(note).toHaveAttribute("data-state", step < 30 ? "building" : "failed");
  }
  await expect(note.getByTestId("last-build-warning")).toContainText("The latest publish has not gone live");
  await expect(note.getByTestId("last-build-figures")).toContainText("Last build: 140.0 of 155 kB allowed");
  await expect(note.getByTestId("last-build-progress")).toHaveCount(0);
  await expect(note).toContainText("This describes the last build, not the content you are publishing now.");

  const settled = seen.reads;
  for (let i = 0; i < 10; i += 1) await page.clock.runFor(60_000);
  await expect.poll(() => seen.reads).toBe(settled);
  await expect(note).toHaveAttribute("data-state", "failed");
});

test("the guide: in the menu, covers every tab, and fits a phone under the admin policy", async ({ page }) => {
  const blocked: string[] = [];
  page.on("console", (message) => {
    if (/Content Security Policy|Refused to/i.test(message.text())) blocked.push(message.text());
  });
  await page.goto("/desk/sections");
  await page.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: "Guide", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Guide" })).toBeVisible();
  const tabs = page.getByTestId("guide-tabs");
  for (const label of ["Sections", "Messages", "Settings", "Trash", "Pending actions", "Audit log", "Security", "Guide"]) {
    await expect(tabs.getByRole("term").filter({ hasText: new RegExp(`^${label}$`) })).toHaveCount(1);
  }
  await expect(page.getByTestId("guide-card")).toContainText("about 200 characters or fewer");
  await expect(page.getByTestId("guide-card")).toContainText("Tags: 5 or fewer");
  await expect(page.getByTestId("guide-card")).toContainText("Links: 2 or fewer");
  await expect(page.getByTestId("guide-order").getByRole("listitem")).toHaveCount(5);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(blocked).toEqual([]);
});
