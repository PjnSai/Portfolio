import { expect, type Page, test } from "@playwright/test";
import { stubTurnstile } from "./fixtures/form";
import { settled } from "./fixtures/settled";

// Design pass 13: links to the full project list and to the owner's profiles.
// The seed publishes eight projects and one link, GitHub, in the contact area.

async function home(page: Page, width: number, height = 900) {
  await stubTurnstile(page);
  await page.setViewportSize({ width, height });
  await page.goto("/");
  await expect(page.locator("[data-nav]")).toHaveAttribute("data-enhanced", "true");
}

async function reveal(page: Page, id: string) {
  await page.locator(`#${id}`).evaluate((el) => el.scrollIntoView({ behavior: "instant", block: "start" }));
  await expect(page.locator(`#${id}`)).not.toHaveAttribute("data-reveal", "pending");
  await settled(page);
}

const cards = (page: Page) => page.locator("[data-showcase-deck] > [data-slot]");

test.describe("the See all projects button", () => {
  for (const width of [320, 390, 1280]) {
    test(`at ${width} px it names the real count, links to /projects and is at least 44 by 44`, async ({ page }) => {
      await home(page, width, 740);
      await reveal(page, "projects");
      const count = await cards(page).count();
      expect(count).toBeGreaterThanOrEqual(2);
      const button = page.locator("#projects").getByRole("link", { name: /^See all \d+ projects$/ });
      await expect(button).toHaveCount(1);
      await expect(button).toHaveText(`See all ${count} projects`);
      await expect(button).toHaveAttribute("href", "/projects");
      await expect(button).toHaveClass(/\bbtn\b/);
      const box = (await button.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(43.95);
      expect(box.height).toBeGreaterThanOrEqual(43.95);
      const deck = (await page.locator("[data-showcase-deck]").boundingBox())!;
      expect(box.y).toBeGreaterThan(deck.y + deck.height - 1);
    });
  }

  test("it opens the full list", async ({ page }) => {
    await home(page, 1280);
    await reveal(page, "projects");
    await page.locator("#projects").getByRole("link", { name: /^See all \d+ projects$/ }).click();
    await expect(page).toHaveURL(/\/projects$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Projects");
  });

  test.describe("without JavaScript", () => {
    test.use({ javaScriptEnabled: false });

    test("it is still a link to /projects", async ({ page }) => {
      await page.goto("/");
      const link = page.locator("#projects").getByRole("link", { name: /^See all \d+ projects$/ });
      await expect(link).toHaveAttribute("href", "/projects");
    });
  });
});
