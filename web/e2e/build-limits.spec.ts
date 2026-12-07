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
