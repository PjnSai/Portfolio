import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { settled } from "./fixtures/settled";

// The Grid layout and Stack's wrap-around. The seed (api/tests/e2e_server.py)
// publishes eight projects, the Ring layout and the visitor layout switcher, so
// Grid is chosen here the way a visitor chooses it.

const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 320, height: 640 };

const showcase = (page: Page) => page.locator("[data-showcase]");
const slots = (page: Page) => page.locator("[data-slot]");
const front = (page: Page) => page.locator('[data-slot][data-offset="0"]');
const counter = (page: Page) => page.locator("[data-showcase-count]");
const status = (page: Page) => page.locator("[data-showcase-status]");
const sheet = (page: Page) => page.getByRole("dialog");
const titles = (page: Page) => page.locator("[data-slot] .card__title a");

async function home(page: Page) {
  await page.goto("/");
  await expect(showcase(page)).toHaveAttribute("data-enhanced", "true");
  await settle(page);
}

async function settle(page: Page) {
  const section = page.locator("#projects");
  await section.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      section.evaluate(
        (el) =>
          getComputedStyle(el).opacity === "1" &&
          el.getAnimations({ subtree: true }).every((a) => a.playState !== "running"),
      ),
    )
    .toBe(true);
  await settled(page);
}

async function useLayout(page: Page, name: string, mode: string) {
  await home(page);
  await page.getByRole("radio", { name, exact: true }).check();
  await expect(showcase(page)).toHaveAttribute("data-layout", name.toLowerCase());
  await expect(showcase(page)).toHaveAttribute("data-mode", mode);
  await settle(page);
}

async function axe(page: Page) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

test.describe("Grid on a desktop", () => {
  test.use({ viewport: DESKTOP });

  test("shows every project at once, in rows, with no carousel controls", async ({ page }) => {
    await useLayout(page, "Grid", "grid");
    await expect(slots(page)).toHaveCount(8);
    await expect(page.locator("[data-slot][aria-hidden]")).toHaveCount(0);
    await expect(page.locator("[data-slot] [tabindex]")).toHaveCount(0);
    await expect(page.locator("[data-slot][data-offset]")).toHaveCount(0);
    for (const slot of await slots(page).all()) await expect(slot).toBeVisible();

    const lefts = await slots(page).evaluateAll((all) =>
      all.map((el) => Math.round(el.getBoundingClientRect().left)),
    );
    const tops = await slots(page).evaluateAll((all) =>
      all.map((el) => Math.round(el.getBoundingClientRect().top + window.scrollY)),
    );
    expect(new Set(lefts).size).toBeGreaterThanOrEqual(2);
    expect(new Set(tops).size).toBeGreaterThanOrEqual(2);

    await expect(page.getByRole("button", { name: "Previous project" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Next project" })).toBeHidden();
    await expect(counter(page)).toBeHidden();
    await expect(page.locator("[data-showcase-dot]").first()).toBeHidden();
  });

  test("announces the layout choice", async ({ page }) => {
    await useLayout(page, "Grid", "grid");
    await expect(status(page)).toHaveText("Layout: Grid");
  });

  test("Tab visits the projects in reading order and the arrow keys leave them alone", async ({ page }) => {
    await useLayout(page, "Grid", "grid");
    const names = (await titles(page).allTextContents()).map((text) => text.trim());
    expect(names).toHaveLength(8);

    await page.getByRole("radio", { name: "Grid", exact: true }).focus();
    for (const name of names) {
      await page.keyboard.press("Tab");
      await expect(page.locator(":focus")).toHaveText(name);
    }

    await titles(page).nth(2).focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowLeft");
    await expect(titles(page).nth(2)).toBeFocused();
    await expect(status(page)).toHaveText("Layout: Grid");
  });

  test("every project can be found by its link name", async ({ page }) => {
    await useLayout(page, "Grid", "grid");
    for (const name of ["Task board", "Log parser", "Seeded project 5", "Seeded project 8"]) {
      await expect(page.getByRole("link", { name })).toBeVisible();
    }
  });

  test("a project opens its sheet from any row, and Escape returns to its link", async ({ page }) => {
    await useLayout(page, "Grid", "grid");
    const link = page.getByRole("link", { name: "Seeded project 7" });
    await link.click();
    await expect(sheet(page)).toBeVisible();
    await expect(sheet(page).getByRole("heading", { name: "Seeded project 7" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet(page)).toBeHidden();
    await expect(link).toBeFocused();
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`axe finds nothing (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await useLayout(page, "Grid", "grid");
      expect(await axe(page)).toEqual([]);
    });
  }

  test("leaving Grid brings the carousel controls and the hidden side cards back", async ({ page }) => {
    await useLayout(page, "Grid", "grid");
    await page.getByRole("radio", { name: "Stack", exact: true }).check();
    await expect(showcase(page)).toHaveAttribute("data-mode", "3d");
    await settle(page);
    await expect(counter(page)).toHaveText("01 / 08");
    await expect(page.getByRole("button", { name: "Next project" })).toBeVisible();
    await expect(page.locator('[data-slot][aria-hidden="true"]')).toHaveCount(7);
    await expect(status(page)).toHaveText("Layout: Stack");
  });
});

test.describe("Grid on a 320 px phone", () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

  test("is one column with no sideways scroll, and a card is a tap target", async ({ page }) => {
    await useLayout(page, "Grid", "grid");
    const widths = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth,
      window: window.innerWidth,
      deck: (document.querySelector("[data-showcase-deck]") as HTMLElement).scrollWidth,
      deckBox: (document.querySelector("[data-showcase-deck]") as HTMLElement).clientWidth,
    }));
    expect(widths.page).toBeLessThanOrEqual(widths.window);
    expect(widths.deck).toBeLessThanOrEqual(widths.deckBox);

    const lefts = await slots(page).evaluateAll((all) =>
      all.map((el) => Math.round(el.getBoundingClientRect().left)),
    );
    expect(new Set(lefts).size).toBe(1);

    for (const slot of await slots(page).all()) {
      const box = (await slot.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }

    await page.locator("[data-slot] .card__body p").first().tap();
    await expect(sheet(page)).toBeVisible();
  });

  test("the layout choices are 44 px targets", async ({ page }) => {
    await useLayout(page, "Grid", "grid");
    for (const label of await page.locator(".showcase__switch label").all()) {
      const box = (await label.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
    }
  });

  test("axe finds nothing", async ({ page }) => {
    await useLayout(page, "Grid", "grid");
    expect(await axe(page)).toEqual([]);
  });
});

test.describe("Grid with reduced motion", () => {
  test.use({ viewport: DESKTOP, reducedMotion: "reduce" });

  test("is still the grid, and nothing slides", async ({ page }) => {
    await home(page);
    await expect(showcase(page)).toHaveAttribute("data-mode", "flat");
    await page.getByRole("radio", { name: "Grid", exact: true }).check();
    await expect(showcase(page)).toHaveAttribute("data-mode", "grid");
    await expect(page.locator("[data-slot][aria-hidden]")).toHaveCount(0);
    const transition = await slots(page).first().evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(transition.split(",").every((d) => parseFloat(d) === 0)).toBe(true);
    const card = await slots(page).first().locator(".card").evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(card.split(",").every((d) => parseFloat(d) === 0)).toBe(true);
  });
});

test.describe("Stack wraps round", () => {
  test.use({ viewport: DESKTOP });

  test("Next on the last project shows the first, with the counter and the announcement", async ({ page }) => {
    await useLayout(page, "Stack", "3d");
    await page.getByRole("button", { name: "Project 8 of 8: Seeded project 8" }).click();
    await expect(counter(page)).toHaveText("08 / 08");
    await expect(page.getByRole("button", { name: "Next project" })).toBeEnabled();

    await page.getByRole("button", { name: "Next project" }).click();
    await expect(counter(page)).toHaveText("01 / 08");
    await expect(status(page)).toHaveText("Project 1 of 8: Task board");
    await expect(front(page).getByRole("link", { name: "Task board" })).toBeVisible();
  });

  test("Previous on the first project shows the last", async ({ page }) => {
    await useLayout(page, "Stack", "3d");
    await expect(counter(page)).toHaveText("01 / 08");
    await expect(page.getByRole("button", { name: "Previous project" })).toBeEnabled();

    await page.getByRole("button", { name: "Previous project" }).click();
    await expect(counter(page)).toHaveText("08 / 08");
    await expect(status(page)).toHaveText("Project 8 of 8: Seeded project 8");
    await expect(front(page).getByRole("link", { name: "Seeded project 8" })).toBeVisible();
  });

  test("the arrow keys wrap too", async ({ page }) => {
    await useLayout(page, "Stack", "3d");
    await front(page).getByRole("link").focus();
    await page.keyboard.press("ArrowLeft");
    await expect(counter(page)).toHaveText("08 / 08");
    await expect(front(page).getByRole("link", { name: "Seeded project 8" })).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(counter(page)).toHaveText("01 / 08");
    await expect(front(page).getByRole("link", { name: "Task board" })).toBeFocused();
  });

  test("behind the last project sit the first two, as behind any other", async ({ page }) => {
    await useLayout(page, "Stack", "3d");
    await page.getByRole("button", { name: "Project 8 of 8: Seeded project 8" }).click();
    await settle(page);
    await expect(front(page).getByRole("link", { name: "Seeded project 8" })).toBeVisible();
    await expect(page.locator('[data-slot][data-offset="1"]')).toHaveCount(1);
    await expect(page.locator('[data-slot][data-offset="1"]')).toBeVisible();
    await expect(page.locator('[data-slot][data-offset="1"] .card__title')).toHaveText("Task board");
    await expect(page.locator('[data-slot][data-offset="2"] .card__title')).toHaveText("Log parser");
    await expect(page.locator('[data-slot][data-offset="-1"] .card__title')).toHaveText("Seeded project 7");
    await expect(page.locator('[data-slot][data-offset="-1"]')).toBeHidden();
  });

  test("the side cards are still out of the Tab order and hidden from screen readers", async ({ page }) => {
    await useLayout(page, "Stack", "3d");
    await page.getByRole("button", { name: "Project 8 of 8: Seeded project 8" }).click();
    await expect(page.locator('[data-slot][aria-hidden="true"]')).toHaveCount(7);
    const loose = await page
      .locator('[data-slot][aria-hidden="true"]')
      .evaluateAll((all) =>
        all.flatMap((el) => [...el.querySelectorAll<HTMLElement>("a[href], button")]).filter((x) => x.tabIndex !== -1).length,
      );
    expect(loose).toBe(0);
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`axe finds nothing on the wrapped picture (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await useLayout(page, "Stack", "3d");
      await page.getByRole("button", { name: "Previous project" }).click();
      await settle(page);
      expect(await axe(page)).toEqual([]);
    });
  }

  test("Train keeps its picture: nothing to the right of the last project", async ({ page }) => {
    await useLayout(page, "Train", "3d");
    await page.getByRole("button", { name: "Project 8 of 8: Seeded project 8" }).click();
    await settle(page);
    await expect(page.locator('[data-slot][data-offset="1"]')).toHaveCount(0);
    await expect(page.locator('[data-slot][data-offset="-1"]')).toHaveCount(1);
  });
});

test.describe("Stack wraps round on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the carousel wraps with the same counter and announcement", async ({ page }) => {
    await home(page);
    await expect(showcase(page)).toHaveAttribute("data-mode", "flat");
    await page.getByRole("button", { name: "Previous project" }).tap();
    await expect(counter(page)).toHaveText("08 / 08");
    await expect(status(page)).toHaveText("Project 8 of 8: Seeded project 8");
    await page.getByRole("button", { name: "Next project" }).tap();
    await expect(counter(page)).toHaveText("01 / 08");
  });
});
