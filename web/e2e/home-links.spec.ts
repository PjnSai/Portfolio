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

const menu = (page: Page) => page.getByRole("navigation", { name: "Main" });

test.describe("All projects in the Menu", () => {
  test("at 390 px it is the last link of the open menu and the last stop before Theme", async ({ page }) => {
    await home(page, 390, 844);
    await expect(page.locator("[data-display]")).not.toHaveAttribute("hidden", "");
    await menu(page).getByRole("button", { name: "Menu" }).click();
    const link = page.locator("#site-menu").getByRole("link", { name: "All projects", exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", "/projects");
    await expect(link).not.toHaveAttribute("data-nav-link", /.*/);
    const names = await page.locator("#site-menu a").evaluateAll((all) => all.map((a) => a.textContent?.replace(/^\d+/, "").trim()));
    expect(names.at(-1)).toBe("All projects");
    expect(names.at(0)).toBe("About");
    // Tab order: the section links first, All projects after them, then Theme.
    await menu(page).getByRole("button", { name: "Menu" }).focus();
    for (let step = 0; step < names.length; step += 1) await page.keyboard.press("Tab");
    await expect(link).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(menu(page).getByRole("button", { name: "Theme" })).toBeFocused();
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(43.95);
  });

  test("it opens the full list and never shows as the current section", async ({ page }) => {
    await home(page, 390, 844);
    await menu(page).getByRole("button", { name: "Menu" }).click();
    await expect(page.locator("#site-menu a[aria-current]")).toHaveCount(0);
    await page.locator("#site-menu").getByRole("link", { name: "All projects", exact: true }).click();
    await expect(page).toHaveURL(/\/projects$/);
  });

  test("every page has it in the folded menu, the 404 page too", async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 900 });
    for (const path of ["/projects", "/projects/task-board", "/privacy", "/no-such-page"]) {
      await page.goto(path);
      await expect(page.locator("[data-nav]")).toHaveAttribute("data-enhanced", "true");
      await menu(page).getByRole("button", { name: "Menu" }).click();
      await expect(page.locator("#site-menu").getByRole("link", { name: "All projects", exact: true })).toHaveAttribute(
        "href",
        "/projects",
      );
    }
  });

  for (const width of [768, 1279]) {
    test(`at ${width} px it is in the open Menu panel, with a 44 px target`, async ({ page }) => {
      await home(page, width);
      await expect(page.locator("[data-display]")).not.toHaveAttribute("hidden", "");
      await menu(page).getByRole("button", { name: "Menu" }).click();
      const link = page.locator("#site-menu").getByRole("link", { name: "All projects", exact: true });
      await expect(link).toBeVisible();
      expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(43.95);
    });
  }

  // In the bar from 1280 px it would wrap the bar at the Large text size, which
  // fits one row without it, so the bar keeps the section links only there.
  for (const width of [1280, 1366, 1440]) {
    for (const size of ["default", "large"] as const) {
      test(`at ${width} px with ${size} text the bar stays one row of at most 64 px and has no All projects link`, async ({ page }) => {
        await home(page, width);
        await expect(page.locator("[data-display]")).not.toHaveAttribute("hidden", "");
        if (size === "large") await page.evaluate(() => (document.documentElement.dataset.textSize = "large"));
        await settled(page);
        await expect(menu(page).getByRole("link", { name: "All projects" })).toBeHidden();
        const m = await page.evaluate(() => {
          const nav = document.querySelector("[data-nav]")!.getBoundingClientRect();
          return {
            height: nav.height,
            scroll: document.documentElement.scrollWidth,
            client: document.documentElement.clientWidth,
          };
        });
        expect(m.height).toBeLessThanOrEqual(64);
        expect(m.scroll).toBeLessThanOrEqual(m.client);
      });
    }
  }


  test.describe("without JavaScript", () => {
    test.use({ javaScriptEnabled: false });

    test("it is a link in the nav", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/");
      await expect(menu(page).getByRole("link", { name: "All projects", exact: true })).toHaveAttribute("href", "/projects");
    });
  });
});

test.describe("the View all link on the Projects heading", () => {
  const heading = (page: Page) => page.locator("#projects .section-header");

  for (const width of [320, 390, 1280]) {
    test(`at ${width} px it is named View all projects, sits on the label line and is at least 44 by 44`, async ({ page }) => {
      await home(page, width, 740);
      await reveal(page, "projects");
      const link = heading(page).getByRole("link", { name: "View all projects", exact: true });
      await expect(link).toHaveCount(1);
      await expect(link).toHaveAttribute("href", "/projects");
      await expect(heading(page).locator(".label")).toHaveText("02 / Projects");
      const box = (await link.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(43.95);
      expect(box.height).toBeGreaterThanOrEqual(43.95);
      const label = (await heading(page).locator(".label").boundingBox())!;
      const title = (await heading(page).getByRole("heading", { level: 2 }).boundingBox())!;
      // Beside the label, above the heading, not wrapped under it.
      expect(box.x).toBeGreaterThanOrEqual(label.x + label.width);
      expect(box.y).toBeLessThan(title.y);
      expect(Math.abs(box.y + box.height / 2 - (label.y + label.height / 2))).toBeLessThan(2);
    });
  }

  test("a screen reader meets the heading before the link, and the link opens the full list", async ({ page }) => {
    await home(page, 1280);
    await reveal(page, "projects");
    const order = await heading(page).evaluate((el) => [...el.children].map((child) => child.tagName.toLowerCase()));
    expect(order).toEqual(["p", "h2", "a"]);
    await heading(page).getByRole("link", { name: "View all projects" }).click();
    await expect(page).toHaveURL(/\/projects$/);
  });

  test.describe("without JavaScript", () => {
    test.use({ javaScriptEnabled: false });

    test("it is a plain link", async ({ page }) => {
      await page.goto("/");
      await expect(heading(page).getByRole("link", { name: "View all projects" })).toHaveAttribute("href", "/projects");
    });
  });
});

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
