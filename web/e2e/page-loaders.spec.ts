import { expect, type Page, test } from "@playwright/test";
import { withCvAddress } from "./fixtures/cv";
import { stubTurnstile } from "./fixtures/form";

// The home page's three loaders (Preview CV, contact form, motion) are placed by
// one client component. Each must still start on its own trigger and no sooner.

const TURNSTILE = "https://challenges.cloudflare.com/turnstile/v0/api.js";

function turnstileRequests(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (request) => {
    if (request.url().startsWith(TURNSTILE)) seen.push(request.url());
  });
  return seen;
}

test("one page load starts the motion and the Preview CV, and the form only when it is reached", async ({ page }) => {
  const turnstile = turnstileRequests(page);
  await stubTurnstile(page);
  await withCvAddress(page);
  await page.goto("/");
  await expect(page.locator("[data-showcase]")).toHaveAttribute("data-enhanced", "true");
  await expect(page.locator("[data-cv-preview]")).toHaveAttribute("data-ready", "");
  await page.waitForLoadState("networkidle");
  expect(turnstile).toHaveLength(0);
  await expect(page.getByRole("button", { name: "Send message" })).toBeDisabled();

  await page.locator("[data-contact-root]").scrollIntoViewIfNeeded();
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
  expect(turnstile).toHaveLength(1);
  await expect(page.locator("form#contact-form")).toHaveCount(1);
});

test("a click on Preview CV before the button is ready does nothing; after it, the viewer opens", async ({ page }) => {
  const turnstile = turnstileRequests(page);
  await stubTurnstile(page);
  await withCvAddress(page);
  // The button is made ready when the browser is idle; idle work is held here
  // until the test lets it run.
  await page.addInitScript(() => {
    const held: IdleRequestCallback[] = [];
    const w = window as unknown as { __runIdle: () => void };
    window.requestIdleCallback = (callback) => held.push(callback);
    window.cancelIdleCallback = () => undefined;
    w.__runIdle = () => {
      for (const callback of held.splice(0)) callback({ didTimeout: false, timeRemaining: () => 50 });
    };
  });

  await page.goto("/");
  await expect(page.locator("[data-showcase]")).toHaveAttribute("data-enhanced", "true");
  await page.waitForLoadState("load");
  await expect(page.locator("[data-cv-preview]")).not.toHaveAttribute("data-ready", "");
  await page.locator("[data-cv-preview]").evaluate((button: HTMLButtonElement) => button.click());

  await page.evaluate(() => (window as unknown as { __runIdle: () => void }).__runIdle());
  await expect(page.locator("[data-cv-preview]")).toHaveAttribute("data-ready", "");
  await page.waitForLoadState("networkidle");
  expect(turnstile).toHaveLength(0);
  await expect(page.locator("[data-cv-check] *")).toHaveCount(0);
  await expect(page.locator("[data-cv-note]")).toBeEmpty();
  await expect(page.locator("dialog.cv-viewer")).toBeHidden();

  await page.getByRole("button", { name: "Preview CV" }).click();
  await expect(page.locator("dialog.cv-viewer")).toBeVisible();
  expect(turnstile).toHaveLength(1);
});
