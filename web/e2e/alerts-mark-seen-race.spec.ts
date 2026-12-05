import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

// A failed Mark seen must stay on screen when the "Unseen only" list that was
// still loading arrives afterwards. The lists are stubbed so the order is fixed:
// the unseen list is held until the failure is shown, then let through. Signs in
// as build-limits.spec.ts does; nothing is saved.

const API = "http://localhost:8100";
const read = (name: string) => readFileSync(resolve(__dirname, "../../api", name), "utf8").trim();
const access = read(".e2e-access-token");

const UNSEEN = {
  id: "0f3a6c1e-2b4d-4e5f-8a9b-1c2d3e4f5a6b",
  at: "2026-01-02T10:00:00Z",
  kind: "rate_limit_storm",
  summary: "Held list test: unseen alert.",
  seen: false,
};
const SEEN = {
  id: "7d8e9f0a-1b2c-4d3e-9f4a-5b6c7d8e9f0a",
  at: "2026-01-01T10:00:00Z",
  kind: "error_spike",
  summary: "Held list test: seen alert.",
  seen: true,
};
const answer = (alerts: object[]) => ({ alerts, next_before: null, unseen: 1 });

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

test("a failed Mark seen stays on screen when the unseen list arrives after it", async ({ page }) => {
  let release = () => {};
  const released = new Promise<void>((done) => {
    release = done;
  });
  await page.route("**/api/v1/admin/alerts*", async (route) => {
    if (new URL(route.request().url()).searchParams.get("unseen") === "1") {
      await released;
      await route.fulfill({ json: answer([UNSEEN]) });
    } else {
      await route.fulfill({ json: answer([UNSEEN, SEEN]) });
    }
  });
  await page.route("**/api/v1/admin/alerts/*/seen", (route) => route.fulfill({ status: 500, body: "{}" }));

  await page.goto("/desk/alerts");
  const rows = page.getByTestId("alert");
  await expect(rows).toHaveCount(2);
  const reload = page.waitForResponse((r) => /[?&]unseen=1/.test(r.url()));
  await page.getByLabel("Unseen only").check();
  await rows.first().getByRole("button", { name: "Mark seen" }).click();
  const error = page.locator("main").getByRole("alert");
  await expect(error).toContainText("Something went wrong");

  release();
  await reload;
  await expect(rows).toHaveCount(1);
  await expect(error).toContainText("Something went wrong");
  await expect(rows.first()).toContainText("Unseen");
  await expect(rows.first().getByRole("button", { name: "Mark seen" })).toBeEnabled();
});
