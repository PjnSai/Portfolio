import { expect, type Page, test } from "@playwright/test";
import { stubTurnstile } from "./fixtures/form";

// The nav's code is fetched after hydration (lib/public/site-nav.ts). The nav
// must have its final height from the first paint, so nothing on the page
// moves when the code arrives, and the code must still mark the nav ready.

type Box = { enhanced: boolean; nav: number; main: number };

async function boxes(page: Page, path: string, width: number) {
  await stubTurnstile(page);
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const nav = document.querySelector<HTMLElement>("[data-nav]")!;
      (window as unknown as { __early: Box }).__early = {
        enhanced: nav.dataset.enhanced === "true",
        nav: nav.getBoundingClientRect().height,
        main: document.getElementById("main")!.getBoundingClientRect().top + window.scrollY,
      };
    });
  });
  await page.goto(path);
  await expect(page.locator("[data-nav]")).toHaveAttribute("data-enhanced", "true");
  return page.evaluate(() => {
    const w = window as unknown as { __early: Box };
    const nav = document.querySelector<HTMLElement>("[data-nav]")!;
    const late: Box = {
      enhanced: true,
      nav: nav.getBoundingClientRect().height,
      main: document.getElementById("main")!.getBoundingClientRect().top + window.scrollY,
    };
    return { early: w.__early, late };
  });
}

for (const path of ["/", "/projects"]) {
  for (const width of [390, 800, 1280, 1440]) {
    test(`on ${path} at ${width} px the nav keeps its height and the page does not move when its code arrives`, async ({ page }) => {
      const { early, late } = await boxes(page, path, width);
      expect(early.enhanced).toBe(false);
      expect(late.nav).toBe(early.nav);
      expect(late.main).toBe(early.main);
    });
  }
}

test("the burger menu works once the code has arrived, and the nav height is measured", async ({ page }) => {
  await stubTurnstile(page);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/");
  await expect(page.locator("[data-nav]")).toHaveAttribute("data-enhanced", "true");
  const measured = await page.evaluate(() => document.documentElement.style.getPropertyValue("--nav-measured"));
  const height = await page.locator("[data-nav]").evaluate((el) => Math.ceil(el.getBoundingClientRect().height));
  expect(measured).toBe(`${height}px`);
  const burger = page.locator("[data-burger]");
  await expect(burger).toHaveAttribute("aria-expanded", "false");
  await burger.click();
  await expect(burger).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(burger).toHaveAttribute("aria-expanded", "false");
  await expect(burger).toBeFocused();
});
