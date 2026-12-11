import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { API } from "./fixtures/contact";
import { consoleProblems, stubHeldTurnstile, stubPost, withCvAddress } from "./fixtures/cv";
import { stubTurnstile } from "./fixtures/form";
import { settled } from "./fixtures/settled";

// The public CV viewer, opened from the hero's Preview CV button, and the
// switches. Ported one for one from the viewer and switches parts of the old
// cv.spec.ts (the CV block is gone); each test's comment names the old one.
// The Turnstile script is a stand-in; the API is the real one with a seeded
// live CV of two pages. Nothing here posts a message.

const DIALOG = "dialog.cv-viewer";

async function open(page: Page, options: { held?: boolean; fail?: boolean } = {}) {
  if (options.held) await stubHeldTurnstile(page);
  else await stubTurnstile(page, { fail: options.fail });
  await withCvAddress(page);
  await page.goto("/");
}

const previewButton = (page: Page) => page.getByRole("button", { name: "Preview CV" });

/** Bring the contact form's code in and wait until its button is on. */
async function reachForm(page: Page) {
  await page.locator("[data-contact-root]").scrollIntoViewIfNeeded();
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
}

test.describe("the viewer", () => {
  // was: opens only after the human check, and not at all if the check fails
  test("opens only after the human check, and not at all if the check fails", async ({ page }) => {
    const links: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/api/v1/cv/link")) links.push(request.method());
    });
    await open(page, { held: true });
    await expect(previewButton(page)).toBeEnabled();
    await previewButton(page).click();
    await expect(page.getByText("Checking that you are human…")).toBeVisible();
    await expect(page.locator(DIALOG)).toBeHidden();
    expect(links.filter((method) => method === "POST")).toHaveLength(0);

    await page.evaluate(() => (window as unknown as { __passCheck: () => void }).__passCheck());
    await expect(page.locator(DIALOG)).toBeVisible();
    await expect(page.locator(`${DIALOG} canvas`)).toHaveCount(2);
    expect(links.filter((method) => method === "POST")).toHaveLength(1);
  });

  // was: never opens when the check cannot run
  test("never opens when the check cannot run", async ({ page }) => {
    const links: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/api/v1/cv/link")) links.push(request.method());
    });
    await open(page, { fail: true });
    await previewButton(page).click();
    await expect(page.getByText("The anti-spam check could not run.")).toBeVisible();
    await expect(page.locator(DIALOG)).toBeHidden();
    expect(links.filter((method) => method === "POST")).toHaveLength(0);
    await expect(previewButton(page)).toBeEnabled();
  });

  // was: draws the pages as images with no download control, frame or file address
  test("draws the pages as images with no download control, frame or file address", async ({ page }) => {
    const problems = consoleProblems(page);
    await open(page);
    const before = page.url();
    await previewButton(page).click();
    const dialog = page.locator(DIALOG);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "CV" })).toBeVisible();
    const pages = dialog.getByRole("img");
    await expect(pages).toHaveCount(2);
    await expect(pages.first()).toHaveAttribute("aria-label", "CV, page 1 of 2, shown as an image");

    // Something was drawn: a page is not left blank.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const canvas = document.querySelector<HTMLCanvasElement>("dialog.cv-viewer canvas");
          const context = canvas?.getContext("2d");
          if (!canvas || !context) return 0;
          const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
          let dark = 0;
          for (let i = 0; i < data.length; i += 4) if (data[i] < 128 && data[i + 3] > 0) dark += 1;
          return dark;
        }),
      )
      .toBeGreaterThan(50);

    await expect(dialog.getByRole("button")).toHaveText(["Close"]);
    expect(await dialog.locator("a[download], iframe, object, embed").count()).toBe(0);
    expect(await page.locator('iframe[src*="cv"], object, embed').count()).toBe(0);
    expect(await page.locator('[href*="/cv/file"], [src*="/cv/file"]').count()).toBe(0);
    expect(page.url()).toBe(before);
    expect(await page.content()).not.toContain("/api/v1/cv/file/");
    expect(problems).toEqual([]);
  });

  // was: says the pages are images, with a text alternative
  test("says the pages are images, with a text alternative", async ({ page }) => {
    await open(page);
    await previewButton(page).click();
    const dialog = page.locator(DIALOG);
    await expect(dialog).toContainText("The CV is shown as page images. For an accessible copy, request one.");
    await expect(dialog.getByRole("status")).toContainText("The CV is shown. It has 2 pages.");
  });

  // was: moves focus in, traps it, closes on Escape and gives focus back
  test("moves focus in, traps it, closes on Escape and gives focus back", async ({ page }) => {
    await open(page);
    await previewButton(page).focus();
    await page.keyboard.press("Enter");
    const dialog = page.locator(DIALOG);
    await expect(dialog.locator("canvas")).toHaveCount(2);
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();

    // Tab stays inside the dialog, however many times it is pressed.
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => Boolean(document.activeElement?.closest("dialog.cv-viewer")))).toBe(true);
    }
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press("Shift+Tab");
      expect(await page.evaluate(() => Boolean(document.activeElement?.closest("dialog.cv-viewer")))).toBe(true);
    }

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(previewButton(page)).toBeFocused();
  });

  // was: closes with the Close button and can be opened again
  test("closes with the Close button and can be opened again", async ({ page }) => {
    await open(page);
    await previewButton(page).click();
    await page.locator(DIALOG).getByRole("button", { name: "Close" }).click();
    await expect(page.locator(DIALOG)).toBeHidden();
    await expect(previewButton(page)).toBeFocused();
    await previewButton(page).click();
    await expect(page.locator(`${DIALOG} canvas`)).toHaveCount(2);
  });

  // was: an expired link says so and Try again gets a new one
  test("an expired link says so and Try again gets a new one", async ({ page }) => {
    const links: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/api/v1/cv/link") && request.method() === "POST") links.push("link");
    });
    await open(page);
    let expired = true;
    await page.route(`${API}/api/v1/cv/file/**`, (route) => {
      if (!expired) return route.fallback();
      expired = false;
      return route.fulfill({
        status: 404,
        headers: { "Access-Control-Allow-Origin": "http://localhost:3100" },
        contentType: "application/json",
        body: "{}",
      });
    });
    await previewButton(page).click();
    const dialog = page.locator(DIALOG);
    await expect(dialog.getByRole("alert")).toContainText("The link has expired. Try again to get a new one.");
    await expect(dialog.locator("canvas")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Try again" }).click();
    await expect(dialog.locator("canvas")).toHaveCount(2);
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    expect(links).toHaveLength(2);
  });

  // was: a 403 / 429 / 503 from the link route is said in plain words
  for (const [status, text] of [
    [403, "The CV cannot be shown at the moment."],
    [429, "Too many views have been asked for from here."],
    [503, "The CV could not be shown right now."],
  ] as const) {
    test(`a ${status} from the link route is said in plain words`, async ({ page }) => {
      await open(page);
      await stubPost(page, "link", status, { detail: "Raw text that must not be shown." }, status === 429 ? { "Retry-After": "600" } : {});
      await previewButton(page).click();
      const dialog = page.locator(DIALOG);
      await expect(dialog.getByRole("alert")).toContainText(text);
      await expect(dialog).not.toContainText("Raw text");
      await expect(dialog.getByRole("button", { name: "Try again" })).toBeVisible();
    });
  }

  // was: fits a 320 px screen and does not scroll sideways
  test("fits a 320 px screen and does not scroll sideways", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await open(page);
    await previewButton(page).click();
    const dialog = page.locator(DIALOG);
    await expect(dialog.locator("canvas")).toHaveCount(2);
    const box = await dialog.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(320);
    expect(box!.y + box!.height).toBeLessThanOrEqual(640);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(dialog.getByRole("button", { name: "Close" })).toBeInViewport();
  });

  // was: does not animate for a visitor who asks for less motion
  test("does not animate for a visitor who asks for less motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page);
    await previewButton(page).click();
    const dialog = page.locator(DIALOG);
    await expect(dialog.locator("canvas")).toHaveCount(2);
    const durations = await dialog.evaluate((el) => {
      const style = getComputedStyle(el);
      return [style.transitionDuration, style.animationDuration];
    });
    for (const value of durations) expect(parseFloat(value)).toBe(0);
  });

  // was: has no accessibility violations with the viewer open
  test("has no accessibility violations with the viewer open", async ({ page }, info) => {
    test.skip(info.project.name !== "chromium", "the matrix runs the other browsers");
    await open(page);
    await previewButton(page).click();
    await expect(page.locator(`${DIALOG} canvas`)).toHaveCount(2);
    await settled(page);
    const results = await new AxeBuilder({ page }).include(DIALOG).analyze();
    expect(results.violations).toEqual([]);
  });
});

test.describe("a page built before a switch went off (new)", () => {
  // The switches are written into the page at build time. A page built while
  // one was on keeps its button or option until the rebuild; the API refuses.
  test("a stale Preview CV button gets the refusal in plain words", async ({ page }) => {
    await open(page);
    await stubPost(page, "link", 403, { detail: "Forbidden." });
    await previewButton(page).click();
    const dialog = page.locator(DIALOG);
    await expect(dialog.getByRole("alert")).toContainText("The CV cannot be shown at the moment.");
    await expect(dialog).not.toContainText("Forbidden");
  });

  test("a stale CV option gets the refusal in plain words", async ({ page }) => {
    await open(page);
    await stubPost(page, "request", 403, { detail: "Forbidden." });
    await reachForm(page);
    await page.getByRole("checkbox", { name: "Send me your CV as well" }).check();
    await page.getByLabel(/^Name/).fill("Taylor Tester");
    await page.getByLabel(/^Email/).fill(`stale.${Date.now().toString(36)}@example.com`);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Requests for the CV are not available at the moment." }),
    ).toBeVisible();
    await expect(page.locator("[data-contact-form]")).not.toContainText("Forbidden");
  });
});

test.describe("the status read (new)", () => {
  test("the page never asks for the CV status, and the button keeps its place", async ({ page }) => {
    const reads: string[] = [];
    page.on("request", (request) => {
      if (request.url() === `${API}/api/v1/cv` && request.method() === "GET") reads.push(request.url());
    });
    await open(page);
    const box = await page.locator("[data-cv-preview]").boundingBox();
    await expect(previewButton(page)).toBeVisible();
    expect(await page.locator("[data-cv-preview]").boundingBox()).toEqual(box);
    await reachForm(page);
    await page.waitForLoadState("networkidle");
    expect(reads).toEqual([]);
  });

  test("the button is a real button with a 44 px target, beside See projects", async ({ page }) => {
    await open(page);
    await expect(previewButton(page)).toBeVisible();
    const size = await previewButton(page).boundingBox();
    expect(size!.height).toBeGreaterThanOrEqual(44);
    const actions = page.locator(".hero__actions");
    await expect(actions.getByRole("link", { name: "See projects" })).toBeVisible();
    expect(await previewButton(page).evaluate((el) => el.tagName)).toBe("BUTTON");
  });
});
