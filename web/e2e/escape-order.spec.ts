import { expect, test } from "@playwright/test";
import { stubTurnstile } from "./fixtures/form";

// The nav's code and the Theme menu's code are fetched separately after
// hydration, and either can arrive first. Escape must close the Theme panel on
// the first press and the Menu on the second, whichever order they came in.
// Here the nav's chunk is held back until the Theme menu is already working, so
// its Escape handler is added after the Theme menu's, the order that CI's
// slower machine produced.

/** Text only the nav's chunk contains (lib/public/site-nav.ts). */
const NAV_CHUNK_MARKER = "Back to top of the page";

test("one Escape closes the Theme panel and the second closes the Menu, when the nav's code arrives last", async ({
  page,
}) => {
  await stubTurnstile(page);
  await page.setViewportSize({ width: 390, height: 740 });

  let held = false;
  await page.route(/\/_next\/static\/chunks\/.*\.js(\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    if (body.includes(NAV_CHUNK_MARKER)) {
      held = true;
      await page.waitForFunction(() => document.querySelector<HTMLElement>("[data-display]")?.hidden === false);
    }
    await route.fulfill({ response, body });
  });

  await page.goto("/");
  await expect(page.locator("[data-nav]")).toHaveAttribute("data-enhanced", "true");
  expect(held, "the nav's chunk was held back until the Theme menu was ready").toBe(true);

  const burger = page.locator("[data-burger]");
  const theme = page.getByRole("button", { name: "Theme" });
  await burger.click();
  await theme.click();
  await expect(theme).toHaveAttribute("aria-expanded", "true");

  await page.keyboard.press("Escape");
  await expect(theme).toHaveAttribute("aria-expanded", "false");
  await expect(burger).toHaveAttribute("aria-expanded", "true");
  await expect(theme).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(burger).toHaveAttribute("aria-expanded", "false");
});
