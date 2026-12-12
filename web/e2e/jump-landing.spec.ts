import { expect, type Page, test } from "@playwright/test";
import { stubTurnstile } from "./fixtures/form";

// With motion on, a section below the fold waits 48 px low and transparent
// until it scrolls into view. A jump to it, from a nav link or the pager's
// Next section, shows it at once and lands its top under the nav, where a
// jump to a section already shown lands. The top is checked to within a
// pixel: a section can start part way through one.

async function home(page: Page, path = "/", height = 900) {
  await stubTurnstile(page);
  await page.setViewportSize({ width: 1280, height });
  await page.goto(path);
  await expect(page.locator("[data-nav]")).toHaveAttribute("data-enhanced", "true");
}

/** How far the section's top is from where a jump should put it. */
function offset(page: Page, id: string) {
  return page.locator(`#${id}`).evaluate((el) => {
    const padding = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
    const margin = parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
    return el.getBoundingClientRect().top - padding - margin;
  });
}

async function expectLanded(page: Page, id: string) {
  // A smooth jump may still be moving; it only ever comes down to the target.
  await expect.poll(() => offset(page, id)).toBeLessThanOrEqual(1);
  expect(await offset(page, id)).toBeGreaterThanOrEqual(-1);
}

test.describe("a jump to a section that has not come in yet", () => {
  test("from the nav lands it under the nav, fully shown", async ({ page }) => {
    await home(page);
    const contact = page.locator("#contact");
    await expect(contact).toHaveAttribute("data-reveal", "pending");
    await page.locator(".nav").getByRole("link", { name: "Get in touch" }).click();
    await expect(page).toHaveURL(/#contact$/);
    await expect(contact).toHaveAttribute("data-reveal", "now");
    await expectLanded(page, "contact");
  });

  test("from the pager's Next section lands it under the nav, fully shown", async ({ page }) => {
    // Opened at Selected work in a short window, so Work history, the next
    // section, starts below the fold and waits.
    await home(page, "/#projects", 600);
    const pager = page.getByRole("navigation", { name: "Sections" });
    await expect(pager.locator('a[href$="#projects"]')).toHaveAttribute("aria-current", "location");
    const experience = page.locator("#experience");
    await expect(experience).toHaveAttribute("data-reveal", "pending");
    await pager.getByRole("button", { name: "Next section" }).click();
    await expect(experience).toHaveAttribute("data-reveal", "now");
    await expectLanded(page, "experience");
  });
});
