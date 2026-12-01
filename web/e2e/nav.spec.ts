import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

// The closed nav is one row from 320 to 1440 px. Under 1280 px the links fold
// behind Menu; under 760 px Get in touch and Theme sit in the open panel.

const FOLD = 1280;
const nav = (page: Page) => page.getByRole("navigation", { name: "Main" });
const burger = (page: Page) => nav(page).getByRole("button", { name: "Menu" });
const theme = (page: Page) => nav(page).getByRole("button", { name: "Theme" });
const cta = (page: Page) => nav(page).getByRole("link", { name: "Get in touch" });

async function open(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto("/");
  await expect(page.locator("[data-nav]")).toHaveAttribute("data-enhanced", "true");
  // The Theme control is shown once its own script has run.
  await expect(page.locator("[data-display]")).not.toHaveAttribute("hidden", "");
}

for (const width of [320, 390, 768, 1024, 1279, 1280, 1440]) {
  test.describe(`${width} px`, () => {
    test("the closed nav is one row, at most 64 px tall, with no sideways scroll", async ({ page }) => {
      await open(page, width);
      const box = await page.locator("[data-nav]").boundingBox();
      expect(box!.height).toBeLessThanOrEqual(64);
      const { scroll, client } = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      }));
      expect(scroll).toBeLessThanOrEqual(client);
    });

    test("the burger shows under 1280 px and the links from 1280 px", async ({ page }) => {
      await open(page, width);
      if (width < FOLD) {
        await expect(burger(page)).toBeVisible();
        await expect(page.locator("#site-menu")).toBeHidden();
      } else {
        await expect(burger(page)).toBeHidden();
        await expect(page.locator("#site-menu")).toBeVisible();
      }
    });

    test("every visible control keeps a 44 px target", async ({ page }) => {
      await open(page, width);
      const controls = nav(page).locator("a, button");
      for (const control of await controls.all()) {
        if (!(await control.isVisible())) continue;
        const box = await control.boundingBox();
        expect(box!.height, await control.innerText()).toBeGreaterThanOrEqual(44);
        expect(box!.width, await control.innerText()).toBeGreaterThanOrEqual(44);
      }
    });
  });
}

for (const width of [390, 1024]) {
  test(`there is one Theme control in the DOM at ${width} px`, async ({ page }) => {
    await open(page, width);
    await expect(page.locator("[data-display]")).toHaveCount(1);
    await expect(page.locator("[data-display-toggle]")).toHaveCount(1);
    await expect(page.locator("#display-panel")).toHaveCount(1);
    await expect(page.locator('input[name="theme"]')).toHaveCount(3);
    const ids = await page.evaluate(() => {
      const seen = Array.from(document.querySelectorAll("[id]"), (el) => el.id);
      return seen.filter((id, index) => seen.indexOf(id) !== index);
    });
    expect(ids).toEqual([]);
  });
}

test("under 760 px the bar holds only the name and Menu, and the rest is not tabbable", async ({ page }) => {
  await open(page, 390);
  await expect(burger(page)).toBeVisible();
  await expect(cta(page)).toBeHidden();
  await expect(theme(page)).toBeHidden();
  for (const selector of [".nav__cta", "[data-display]"]) {
    expect(await page.locator(selector).evaluate((el) => getComputedStyle(el).display)).toBe("none");
  }
});

test("from 760 px the bar holds the name, Get in touch, Theme and Menu", async ({ page }) => {
  await open(page, 768);
  await expect(cta(page)).toBeVisible();
  await expect(theme(page)).toBeVisible();
  await expect(burger(page)).toBeVisible();
});

test("at 390 px Theme is last in the open menu and reachable by keyboard", async ({ page }) => {
  await open(page, 390);
  await burger(page).focus();
  await page.keyboard.press("Enter");
  await expect(theme(page)).toBeVisible();
  const links = await page.locator("#site-menu a").count();
  for (let step = 0; step < links; step++) await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(theme(page)).toBeFocused();
  await expect(burger(page)).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("group", { name: "Light or dark" })).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("radio", { name: "Match my device" })).toBeFocused();
  await page.getByRole("radio", { name: "Dark" }).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  // The first Escape closes the Theme panel, the second the menu.
  await page.keyboard.press("Escape");
  await expect(theme(page)).toHaveAttribute("aria-expanded", "false");
  await expect(burger(page)).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(burger(page)).toHaveAttribute("aria-expanded", "false");
  await expect(burger(page)).toBeFocused();
});

for (const width of [390, 1024]) {
  test(`axe passes with the menu open at ${width} px`, async ({ page }) => {
    await open(page, width);
    await burger(page).click();
    await expect(page.locator("#site-menu")).toBeVisible();
    await theme(page).click();
    await expect(page.locator("#display-panel")).toBeVisible();
    const result = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });
}
