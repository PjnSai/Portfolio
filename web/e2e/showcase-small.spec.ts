import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { settled } from "./fixtures/settled";

// The carousel's scroll bar, and the owner's choice for small screens. The seed
// (api/tests/e2e_server.py) publishes eight projects, the Ring layout, the
// visitor layout switcher and the default choice (the carousel), so a build
// with the grid chosen is the same page with data-small rewritten, which is
// all the build does with the setting.
//
// Playwright's headless Chromium hides every scroll bar by default, so these
// tests turn that off: a real desktop browser draws a bar 15 px high, and that
// is what a layout shift would come from.

test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

const PHONE = { width: 390, height: 800 };
const SMALL_PHONE = { width: 320, height: 640 };
const DESKTOP = { width: 1280, height: 900 };

const showcase = (page: Page) => page.locator("[data-showcase]");
const deck = (page: Page) => page.locator("[data-showcase-deck]");
const controls = (page: Page) => page.locator("[data-showcase-controls]");
const counter = (page: Page) => page.locator("[data-showcase-count]");

type Open = { small?: "carousel" | "grid"; script?: boolean };

/** The home page. With script false the lazy chunk that enhances the showcase
 *  is blocked, which is the page before the script runs: the inline boot
 *  script has run (so html has data-theme and the first-paint rules apply). */
async function open(page: Page, { small, script = true }: Open = {}) {
  await page.addInitScript(() => {
    const seen = { cls: 0 };
    Object.assign(window, { __seen: seen });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) {
        if (!entry.hadRecentInput) seen.cls += entry.value;
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  if (small) {
    await page.route(
      (url) => url.pathname === "/",
      async (route) => {
        const response = await route.fetch();
        const body = (await response.text()).replace('data-small="carousel"', `data-small="${small}"`);
        await route.fulfill({ response, body });
      },
    );
  }
  if (!script) await page.route("**/_next/static/**/*.js", (route) => route.abort());
  await page.goto("/");
  if (script) {
    await expect(showcase(page)).toHaveAttribute("data-enhanced", "true");
    await page.locator("#projects").scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        page
          .locator("#projects")
          .evaluate(
            (el) =>
              getComputedStyle(el).opacity === "1" &&
              el.getAnimations({ subtree: true }).every((a) => a.playState !== "running"),
          ),
      )
      .toBe(true);
  } else {
    await expect(page.locator("html")).toHaveAttribute("data-theme", /.+/);
    await expect(showcase(page)).not.toHaveAttribute("data-enhanced", /.*/);
  }
  await settled(page);
  if (small) await expect(showcase(page)).toHaveAttribute("data-small", small);
}

const layoutShift = (page: Page) => page.evaluate(() => (window as unknown as { __seen: { cls: number } }).__seen.cls);

/** Where the showcase and each card sit, measured from the showcase itself so
 *  a section's own entrance does not count. */
async function shape(page: Page) {
  return page.evaluate(() => {
    const root = document.querySelector("[data-showcase]") as HTMLElement;
    const base = root.getBoundingClientRect();
    const list = root.querySelector("[data-showcase-deck]") as HTMLElement;
    const style = getComputedStyle(list);
    const cards = [...root.querySelectorAll("[data-slot]")].map((el) => {
      const box = el.getBoundingClientRect();
      return [box.left - base.left, box.top - base.top, box.width, box.height];
    });
    return {
      height: base.height,
      cards,
      display: style.display,
      overflowX: style.overflowX,
      sideways: list.scrollWidth > list.clientWidth + 1 || document.documentElement.scrollWidth > window.innerWidth,
    };
  });
}

type Shape = Awaited<ReturnType<typeof shape>>;

function sameShape(before: Shape, after: Shape, within = 1.5) {
  expect(Math.abs(before.height - after.height)).toBeLessThanOrEqual(within);
  expect(after.cards).toHaveLength(before.cards.length);
  before.cards.forEach((box, i) => {
    box.forEach((value, k) => expect(Math.abs(value - after.cards[i][k])).toBeLessThanOrEqual(within));
  });
}

/** How tall a scroll bar is in this browser: 0 where bars float over content. */
const barHeight = (page: Page) =>
  page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.cssText = "overflow-x:scroll;height:50px;width:100px;position:absolute";
    document.body.append(probe);
    const bar = probe.offsetHeight - probe.clientHeight;
    probe.remove();
    return bar;
  });

const bar = (page: Page) =>
  deck(page).evaluate((el: HTMLElement) => ({
    drawn: el.offsetHeight - el.clientHeight,
    scrolls: el.scrollWidth > el.clientWidth,
    width: getComputedStyle(el).scrollbarWidth,
  }));

async function axe(page: Page) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

test.describe("the carousel has no scroll bar", () => {
  test.use({ viewport: PHONE });

  test("this browser draws scroll bars, so the checks below mean something", async ({ page }) => {
    await open(page);
    test.skip((await barHeight(page)) === 0, "this browser draws floating scroll bars, which take no room");
    expect(await barHeight(page)).toBeGreaterThan(0);
  });

  test("after the script it still scrolls and draws no bar", async ({ page }) => {
    await open(page);
    await expect(showcase(page)).toHaveAttribute("data-mode", "flat");
    expect(await bar(page)).toEqual({ drawn: 0, scrolls: true, width: "none" });
  });

  test("before the script it is the same carousel with no bar", async ({ page }) => {
    await open(page, { script: false });
    await expect(showcase(page)).not.toHaveAttribute("data-mode", /.*/);
    expect(await bar(page)).toEqual({ drawn: 0, scrolls: true, width: "none" });
  });

  test("starting the script moves nothing", async ({ page }) => {
    await open(page, { script: false });
    const before = await shape(page);
    const second = await page.context().newPage();
    await second.setViewportSize(PHONE);
    await open(second);
    sameShape(before, await shape(second));
  });

  test("loading it shifts nothing, scroll bars on", async ({ page }) => {
    await open(page);
    expect(await layoutShift(page)).toBeLessThan(0.01);
  });

  test("Next, Previous and the dots still move it", async ({ page }) => {
    await open(page);
    const left = () => deck(page).evaluate((el) => el.scrollLeft);
    await page.getByRole("button", { name: "Next project" }).click();
    await expect(counter(page)).toHaveText("02 / 06");
    await expect.poll(left).toBeGreaterThan(0);
    await page.getByRole("button", { name: "Previous project" }).click();
    await expect(counter(page)).toHaveText("01 / 06");
    await expect.poll(left).toBe(0);
    await page.locator("[data-showcase-dot]").nth(4).click();
    await expect(counter(page)).toHaveText("05 / 06");
    await expect(page.locator("[data-showcase-dot]").nth(4)).toHaveAttribute("aria-current", "true");
    await expect.poll(left).toBeGreaterThan(0);
  });

  test("a swipe and a keyboard focus still scroll it, and the counter follows", async ({ page }) => {
    await open(page);
    await deck(page).evaluate((el) => el.scrollTo({ left: (el.children[2] as HTMLElement).offsetLeft }));
    await expect(counter(page)).toHaveText("03 / 06");
    await deck(page).evaluate((el) => el.scrollTo({ left: 0 }));
    await expect(counter(page)).toHaveText("01 / 06");
    await page.locator("[data-slot] .card__title a").nth(5).focus();
    await expect(counter(page)).toHaveText("06 / 06");
    expect(await deck(page).evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  });
});

test.describe("small screens set to Grid", () => {
  test.use({ viewport: PHONE });

  test("the page carries the choice", async ({ page }) => {
    await open(page, { small: "grid" });
    await expect(showcase(page)).toHaveAttribute("data-layout", "ring");
  });

  test("before the script it is already the grid: no carousel to flash", async ({ page }) => {
    await open(page, { small: "grid", script: false });
    const now = await shape(page);
    expect(now.display).not.toBe("flex");
    expect(["visible", "clip"]).toContain(now.overflowX);
    expect(now.sideways).toBe(false);
    expect(await bar(page)).toMatchObject({ drawn: 0, scrolls: false });
    const lefts = now.cards.map((box) => Math.round(box[0]));
    expect(new Set(lefts).size).toBe(1);
    await expect(controls(page)).toBeHidden();
    expect(await controls(page).evaluate((el) => el.getBoundingClientRect().height)).toBe(0);
  });

  test("after the script it is the same grid, every card in the same place", async ({ page }) => {
    await open(page, { small: "grid", script: false });
    const before = await shape(page);
    const second = await page.context().newPage();
    await second.setViewportSize(PHONE);
    await open(second, { small: "grid" });
    await expect(showcase(second)).toHaveAttribute("data-mode", "grid");
    sameShape(before, await shape(second));
  });

  test("no layout shift while it loads, scroll bars on", async ({ page }) => {
    await open(page, { small: "grid" });
    expect(await layoutShift(page)).toBeLessThan(0.01);
  });

  test("every project is there, with no carousel controls and nothing hidden", async ({ page }) => {
    await open(page, { small: "grid" });
    await expect(page.locator("[data-slot]")).toHaveCount(6);
    for (const slot of await page.locator("[data-slot]").all()) await expect(slot).toBeVisible();
    await expect(page.locator("[data-slot][aria-hidden]")).toHaveCount(0);
    await expect(page.locator("[data-slot] [tabindex]")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Next project" })).toBeHidden();
    await expect(counter(page)).toBeHidden();
    await expect(page.locator("[data-showcase-dot]").first()).toBeHidden();
    await expect(page.getByRole("radio", { name: "Stack", exact: true })).toBeVisible();
  });

  test("a visitor's other layouts keep the grid here, and Grid is still the grid", async ({ page }) => {
    await open(page, { small: "grid" });
    await page.getByRole("radio", { name: "Stack", exact: true }).check();
    await expect(showcase(page)).toHaveAttribute("data-layout", "stack");
    await expect(showcase(page)).toHaveAttribute("data-mode", "grid");
    await page.getByRole("radio", { name: "Grid", exact: true }).check();
    await expect(showcase(page)).toHaveAttribute("data-mode", "grid");
    expect((await shape(page)).sideways).toBe(false);
  });

  test("a project still opens its sheet and returns focus", async ({ page }) => {
    await open(page, { small: "grid" });
    await page.locator("[data-slot] .card__title a").nth(3).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(page.locator("[data-slot] .card__title a").nth(3)).toBeFocused();
  });

  test("axe finds nothing", async ({ page }) => {
    await open(page, { small: "grid" });
    expect(await axe(page)).toEqual([]);
  });
});

test.describe("small screens set to Grid, on the smallest phone", () => {
  test.use({ viewport: SMALL_PHONE });

  test("one column and no sideways scroll", async ({ page }) => {
    await open(page, { small: "grid" });
    const now = await shape(page);
    expect(now.sideways).toBe(false);
    expect(new Set(now.cards.map((box) => Math.round(box[0]))).size).toBe(1);
    expect(await layoutShift(page)).toBeLessThan(0.01);
  });
});

test.describe("small screens set to Grid, on a wide screen", () => {
  test.use({ viewport: DESKTOP });

  test("the 3D layout is untouched", async ({ page }) => {
    await open(page, { small: "grid" });
    await expect(showcase(page)).toHaveAttribute("data-mode", "3d");
    await expect(page.locator('[data-slot][data-offset="0"]')).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Next project" })).toBeVisible();
    await expect(counter(page)).toHaveText("01 / 06");
  });

  test("before the script a place is still held for the controls", async ({ page }) => {
    await open(page, { small: "grid", script: false });
    const held = await controls(page).evaluate((el) => {
      const style = getComputedStyle(el);
      return { display: style.display, visibility: style.visibility, height: el.getBoundingClientRect().height };
    });
    expect(held.display).toBe("flex");
    expect(held.visibility).toBe("hidden");
    expect(held.height).toBeGreaterThanOrEqual(40);
  });

  test("the place held is the same with the default choice", async ({ page }) => {
    await open(page, { script: false });
    const held = await controls(page).evaluate((el) => {
      const style = getComputedStyle(el);
      return { display: style.display, visibility: style.visibility, height: el.getBoundingClientRect().height };
    });
    expect(held).toMatchObject({ display: "flex", visibility: "hidden" });
    expect(held.height).toBeGreaterThanOrEqual(40);
  });

  test("narrowing the window gives the grid, and widening it gives 3D back", async ({ page }) => {
    await open(page, { small: "grid" });
    await page.setViewportSize({ width: 500, height: 900 });
    await expect(showcase(page)).toHaveAttribute("data-mode", "grid");
    await expect(page.getByRole("button", { name: "Next project" })).toBeHidden();
    await page.setViewportSize(DESKTOP);
    await expect(showcase(page)).toHaveAttribute("data-mode", "3d");
    await expect(page.getByRole("button", { name: "Next project" })).toBeVisible();
  });
});

test.describe("small screens set to Grid, with reduced motion", () => {
  test.use({ viewport: DESKTOP, reducedMotion: "reduce" });

  test("a wide screen gets the grid, since 3D is off", async ({ page }) => {
    await open(page, { small: "grid" });
    await expect(showcase(page)).toHaveAttribute("data-mode", "grid");
    expect((await shape(page)).sideways).toBe(false);
    await expect(page.getByRole("button", { name: "Next project" })).toBeHidden();
  });

  test("before the script it is the grid already, with no place held for controls", async ({ page }) => {
    await open(page, { small: "grid", script: false });
    expect((await shape(page)).display).not.toBe("flex");
    expect(await controls(page).evaluate((el) => el.getBoundingClientRect().height)).toBe(0);
  });

  test("with the default choice it is still the carousel", async ({ page }) => {
    await open(page);
    await expect(showcase(page)).toHaveAttribute("data-mode", "flat");
  });
});

test.describe("the default choice is the carousel", () => {
  test.use({ viewport: PHONE });

  test("a narrow screen gets the carousel and its controls", async ({ page }) => {
    await open(page);
    await expect(showcase(page)).toHaveAttribute("data-small", "carousel");
    await expect(showcase(page)).toHaveAttribute("data-mode", "flat");
    await expect(page.getByRole("button", { name: "Next project" })).toBeVisible();
    await expect(counter(page)).toBeVisible();
  });

  test("before the script a place is held for the controls", async ({ page }) => {
    await open(page, { script: false });
    const held = await controls(page).evaluate((el) => {
      const style = getComputedStyle(el);
      return { display: style.display, visibility: style.visibility, height: el.getBoundingClientRect().height };
    });
    expect(held).toMatchObject({ display: "flex", visibility: "hidden" });
    expect(held.height).toBeGreaterThanOrEqual(40);
  });

  test("choosing Stack changes nothing here", async ({ page }) => {
    await open(page);
    await page.getByRole("radio", { name: "Stack", exact: true }).check();
    await expect(showcase(page)).toHaveAttribute("data-mode", "flat");
  });

  test("the choice 'carousel' written out is the same page", async ({ page }) => {
    await open(page, { small: "carousel" });
    await expect(showcase(page)).toHaveAttribute("data-mode", "flat");
  });
});
