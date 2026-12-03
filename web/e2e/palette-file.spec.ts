import AxeBuilder from "@axe-core/playwright";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { API } from "./fixtures/contact";
import { reachCv, withCvAddress } from "./fixtures/cv";
import { stubTurnstile, withAddress } from "./fixtures/form";

// The published palettes reach the page as one stylesheet file on this site
// (lib/public/palette-file.ts), not as an inline <style> in each page.

const SLOTS = [
  "bg",
  "ink",
  "surface",
  "primary",
  "on_primary",
  "accent_1",
  "accent_2",
  "accent_3",
  "accent_4",
  "on_accent_1",
  "on_accent_2",
  "on_accent_3",
  "on_accent_4",
] as const;
type Slots = Record<(typeof SLOTS)[number], string>;
type Palette = { id: string; name: string; light: Slots; dark: Slots };

const PALETTE_LINK = /<link rel="stylesheet" href="(\/palettes\/[0-9a-f]{16}\.css)" data-precedence="palette"\/>/g;
const BOOT = "<script>(function(){";

async function published(request: APIRequestContext): Promise<Palette[]> {
  const site = await (await request.get(`${API}/api/v1/site`)).json();
  return site.palettes as Palette[];
}

/** Every token's value as the page has it, and the page background as painted. */
const tokens = (page: Page) =>
  page.evaluate((slots) => {
    const root = getComputedStyle(document.documentElement);
    const values = Object.fromEntries(
      slots.map((slot) => [slot, root.getPropertyValue(`--c-${slot.replace(/_/g, "-")}`).trim()]),
    );
    return { values, painted: root.backgroundColor };
  }, SLOTS as unknown as string[]);

const rgb = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
};

for (const path of ["/", "/no-such-page"]) {
  test(`${path} links one palette file, before the boot script, and has no inline style`, async ({ request }) => {
    const response = await request.get(path);
    const text = await response.text();
    const head = text.slice(0, text.indexOf("</head>"));
    const links = [...head.matchAll(PALETTE_LINK)];

    expect(links).toHaveLength(1);
    expect(text).not.toContain("<style");
    expect(head.indexOf(links[0][0])).toBeLessThan(head.indexOf(BOOT));
    // After Next's own stylesheets, where the inline style was, so it wins any tie.
    const last = head.lastIndexOf('data-precedence="next"');
    expect(last).toBeGreaterThan(-1);
    expect(head.indexOf(links[0][0])).toBeGreaterThan(last);

    const policy = response.headers()["content-security-policy"] ?? "";
    expect(/(?:^|; )style-src ([^;]*)/.exec(policy)?.[1]).toBe("'self'");
  });
}

test("the palette file is this site's CSS, cached for good, and holds every enabled palette", async ({ request }) => {
  const href = [...(await (await request.get("/")).text()).matchAll(PALETTE_LINK)][0][1];
  const file = await request.get(href);
  expect(file.status()).toBe(200);
  expect(file.headers()["content-type"]).toMatch(/^text\/css/);
  expect(file.headers()["cache-control"]).toBe("public, max-age=31536000, immutable");
  const css = await file.text();
  const palettes = await published(request);
  expect(palettes.length).toBeGreaterThan(1);
  for (const palette of palettes) {
    expect(css).toContain(`[data-palette="${palette.id}"]{--c-bg:${palette.light.bg.toUpperCase()};`);
  }
});

test("each enabled palette gives its published colours, light, dark and from the device", async ({ page, request }) => {
  const palettes = await published(request);
  await page.goto("/");
  for (const palette of palettes) {
    for (const [scheme, theme, values] of [
      ["light", "light", palette.light],
      ["light", "dark", palette.dark],
      ["dark", "system", palette.dark],
      ["light", "system", palette.light],
      ["dark", "light", palette.light],
    ] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.evaluate(
        ([id, value]) => {
          document.documentElement.dataset.palette = id;
          document.documentElement.dataset.theme = value;
        },
        [palette.id, theme],
      );
      const seen = await tokens(page);
      const label = `${palette.name}, ${theme} on a ${scheme} device`;
      expect(seen.values, label).toEqual(
        Object.fromEntries(SLOTS.map((slot) => [slot, values[slot].toUpperCase()])),
      );
      expect(seen.painted, label).toBe(rgb(values.bg));
    }
  }
});

test("without JavaScript the default palette still comes from the file", async ({ browser, request }) => {
  const [first] = await published(request);
  const context = await browser.newContext({ javaScriptEnabled: false, colorScheme: "dark" });
  const page = await context.newPage();
  await page.goto("/");
  expect((await tokens(page)).values.bg).toBe(first.dark.bg.toUpperCase());
  await context.close();
});

test.describe("with the palette file blocked", () => {
  test.beforeEach(async ({ page }) => {
    await page.route("**/palettes/*.css", (route) => route.abort());
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`the text keeps its contrast and the links work (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/");
      expect((await tokens(page)).values.bg).toBe("");
      const result = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
      expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

      await page.getByRole("navigation", { name: "Footer" }).locator('a[href="/privacy"]').click();
      await expect(page).toHaveURL(/\/privacy$/);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    });
  }

  test("the contact form still sends", async ({ page }) => {
    await stubTurnstile(page);
    await withAddress(page);
    await page.goto("/");
    await page.locator("[data-contact-form]").scrollIntoViewIfNeeded();
    await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
    const run = Date.now().toString(36);
    await page.getByLabel(/^Name/).fill("Taylor Tester");
    await page.getByLabel(/^Email/).fill(`taylor.blocked.${run}@example.com`);
    await page.getByLabel(/^Message/).fill(`Sent with the palette file blocked (${run}).`);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.locator("#contact-sent")).toContainText("Message sent");
  });

  test("the CV viewer still opens and draws its pages", async ({ page }) => {
    await stubTurnstile(page);
    await withCvAddress(page);
    await page.goto("/");
    await reachCv(page);
    await page.getByRole("button", { name: "View the CV" }).click();
    const dialog = page.locator("dialog.cv-viewer");
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("canvas")).toHaveCount(2);
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();
  });
});
