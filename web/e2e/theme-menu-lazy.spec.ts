import { expect, type Page, type Route, test } from "@playwright/test";
import { API } from "./fixtures/contact";

// The Theme menu's choices are built by its lazy module, not sent in the page.
// The module is the one script chunk that holds the picker's marker.

const MARKER = "data-palette-picker";
const toggle = (page: Page) => page.getByRole("button", { name: "Theme" });

/** Calls `handle` for the menu's lazy chunk; every other script goes through. */
async function onMenuChunk(page: Page, handle: (route: Route, body: string) => Promise<void>) {
  await page.route("**/_next/static/chunks/*.js", async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    if (body.includes(MARKER)) await handle(route, body);
    else await route.fulfill({ response, body });
  });
}

const box = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  });

test("the page carries the menu's button and panel but none of its choices or palette names", async ({ request }) => {
  const html = await (await request.get("/")).text();
  const names = ((await (await request.get(`${API}/api/v1/site`)).json()).palettes as { name: string }[]).map(
    (palette) => palette.name,
  );
  expect(names.length).toBeGreaterThan(1);
  expect(html).toContain('aria-controls="display-panel"');
  expect(html).toContain('id="display-panel"');
  expect(html).not.toContain('name="theme"');
  expect(html).not.toContain('name="palette"');
  expect(html).not.toContain(MARKER);
  for (const name of names) expect(html).not.toContain(name);
});

test("the menu takes the place held for it: the nav and the page below do not move", async ({ page }) => {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await onMenuChunk(page, async (route, body) => {
    await held;
    await route.fulfill({ body, contentType: "text/javascript" });
  });

  await page.goto("/");
  await expect(page.locator("[data-display]")).toHaveAttribute("hidden", "");
  const before = { nav: await box(page, ".nav"), button: await box(page, ".display__toggle"), main: await box(page, "main") };
  expect(before.button.width).toBeGreaterThan(0);

  release();
  await expect(toggle(page)).toBeVisible();
  const after = { nav: await box(page, ".nav"), button: await box(page, ".display__toggle"), main: await box(page, "main") };
  expect(after).toEqual(before);

  await toggle(page).click();
  await expect(page.getByRole("group", { name: "Light or dark" }).getByRole("radio")).toHaveCount(3);
  await expect(page.getByRole("group", { name: "Colours" }).getByRole("radio")).toHaveCount(3);
});

test("if the menu's code cannot load, the menu stays hidden, holds its place and the page works", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let blocked = 0;
  await onMenuChunk(page, async (route) => {
    blocked += 1;
    await route.abort();
  });

  await page.goto("/");
  await page.waitForLoadState("networkidle");
  expect(blocked).toBeGreaterThan(0);
  await expect(page.locator("[data-display]")).toHaveAttribute("hidden", "");
  await expect(toggle(page)).toBeHidden();
  expect((await box(page, ".display__toggle")).width).toBeGreaterThan(0);
  await expect(page.locator('input[name="theme"]')).toHaveCount(0);
  expect(errors).toEqual([]);

  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.getByRole("navigation", { name: "Footer" }).locator('a[href="/privacy"]').click();
  await expect(page).toHaveURL(/\/privacy$/);
});
