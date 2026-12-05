import { expect, type Page, test } from "@playwright/test";
import { reachCv, withCvAddress } from "./fixtures/cv";
import { stubTurnstile } from "./fixtures/form";
import { settled } from "./fixtures/settled";

// Design pass 1b: focus under the sticky nav, tap targets, the CV popup on
// small screens, the second "Back to top", and the portrait against the pager.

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

/** Resolves when the scroll position has held for a few frames (focus scrolls smoothly). */
const still = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        let last = -1;
        let held = 0;
        const tick = () => {
          held = window.scrollY === last ? held + 1 : 0;
          last = window.scrollY;
          if (held >= 6) done();
          else requestAnimationFrame(tick);
        };
        tick();
      }),
  );

test.describe("focus under the sticky nav", () => {
  for (const width of [390, 768, 1280]) {
    test(`at ${width} px no focused control sits under the nav bar`, async ({ page }) => {
      test.setTimeout(180_000);
      await home(page, width);
      await settled(page);
      const hidden: string[] = [];
      for (const key of ["Tab", "Shift+Tab"]) {
        for (let i = 0; i < 150; i += 1) {
          await page.keyboard.press(key);
          await still(page);
          const found = await page.evaluate(() => {
            const el = document.activeElement as HTMLElement | null;
            if (!el || el === document.body || el.closest(".skip-link, header, [data-nav], .pager")) return null;
            const box = el.getBoundingClientRect();
            const nav = document.querySelector("[data-nav]")!.getBoundingClientRect();
            if (box.width === 0 || box.height === 0 || box.bottom <= 0) return null;
            return box.top < nav.bottom - 1 ? `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 24)}" top ${Math.round(box.top)} nav ${Math.round(nav.bottom)}` : null;
          });
          if (found) hidden.push(`${key}: ${found}`);
        }
      }
      expect(hidden).toEqual([]);
    });
  }
});

test.describe("tap targets", () => {
  for (const width of [320, 390, 1280]) {
    test(`at ${width} px the showcase controls, the all-projects link and Send are at least 44 by 44`, async ({ page }) => {
      await home(page, width, 740);
      await reveal(page, "projects");
      await expect(page.locator("[data-showcase-controls]")).toBeVisible();
      const small: string[] = [];
      const check = async (label: string, locator: ReturnType<Page["locator"]>) => {
        const all = await locator.all();
        expect(all.length, label).toBeGreaterThan(0);
        for (const item of all) {
          const box = (await item.boundingBox())!;
          if (box.width < 43.95 || box.height < 43.95) small.push(`${label} ${box.width.toFixed(1)} x ${box.height.toFixed(1)}`);
        }
      };
      await check("dot", page.locator("[data-showcase-dot]"));
      await check("previous", page.locator("[data-showcase-prev]"));
      await check("next", page.locator("[data-showcase-next]"));
      await check("view all", page.getByRole("link", { name: /^See all \d+ projects$/ }));
      await reveal(page, "contact");
      await check("send", page.getByRole("button", { name: "Send message" }));
      expect(small).toEqual([]);
    });
  }
});

test.describe("the CV popup", () => {
  for (const [width, height] of [
    [320, 568],
    [390, 700],
    [1280, 600],
  ] as const) {
    for (const zoom of [100, 200]) {
      test(`at ${width} by ${height} with text at ${zoom}% it scrolls inside itself and keeps Close in reach`, async ({ page }) => {
        await stubTurnstile(page);
        await withCvAddress(page);
        await page.setViewportSize({ width, height });
        await page.goto("/");
        await reachCv(page);
        await page.getByRole("button", { name: "Preview CV" }).click();
        const dialog = page.locator("dialog.cv-viewer");
        await expect(dialog.locator("canvas")).toHaveCount(2);
        // Text zoom: the root font size scales every rem.
        await page.evaluate((z) => document.documentElement.style.setProperty("font-size", `${z}%`), zoom);
        await settled(page);
        const m = await dialog.evaluate((el) => {
          const scroller = el.querySelector(".cv-viewer__scroll")!.getBoundingClientRect();
          const close = [...el.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Close")!;
          el.scrollTop = 0;
          const closeBox = close.getBoundingClientRect();
          const box = el.getBoundingClientRect();
          return {
            viewport: window.innerHeight,
            dialogTop: box.top,
            dialogBottom: box.bottom,
            closeTop: closeBox.top,
            closeBottom: closeBox.bottom,
            scrollerHeight: scroller.height,
          };
        });
        expect(m.dialogTop).toBeGreaterThanOrEqual(0);
        expect(m.dialogBottom).toBeLessThanOrEqual(m.viewport);
        expect(m.closeTop).toBeGreaterThanOrEqual(m.dialogTop);
        expect(m.closeBottom).toBeLessThanOrEqual(m.dialogBottom);
        // The pages stay readable: the scroller is never squeezed away.
        expect(m.scrollerHeight).toBeGreaterThanOrEqual(100);
      });
    }
  }
});

test("a second control named Back to top is not on the page when the pager offers one", async ({ page }) => {
  await home(page, 1280);
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
  await settled(page);
  const named = page.getByRole("button", { name: "Back to top", exact: true });
  await expect(named).toBeVisible();
  const links = page.getByRole("link", { name: "Back to top", exact: true });
  expect((await named.count()) + (await links.count())).toBe(1);
  // The footer link is still there, with a name of its own.
  await expect(page.getByRole("contentinfo").getByRole("link", { name: "Back to top of the page", exact: true })).toHaveAttribute("href", "#top");
});

test.describe("the portrait and the pager rail", () => {
  for (const width of [760, 768, 900, 999]) {
    test(`at ${width} px the portrait's offset block stays left of the rail`, async ({ page }) => {
      await home(page, width);
      const gap = await page.evaluate(() => {
        const portrait = document.querySelector(".portrait")!.getBoundingClientRect();
        const rail = document.querySelector(".pager ol")!.getBoundingClientRect();
        // The ink block is drawn 16 px right of the portrait (.portrait::before).
        return rail.left - (portrait.right + 16);
      });
      expect(gap).toBeGreaterThanOrEqual(0);
    });
  }
});
