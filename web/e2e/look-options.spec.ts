import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

// The Look section of the settings page. admin.spec.ts owns the one-off passkey
// set-up, so this file signs in with the session the e2e API creates at start
// (the way the matrix specs do), plus the Access header the edge adds in
// production. It changes the draft only: nothing here publishes, and it posts no
// contact messages.

test.describe.configure({ mode: "serial" });

const API = "http://localhost:8100";
const SETTINGS_URL = `${API}/api/v1/admin/settings`;
const read = (name: string) => readFileSync(resolve(__dirname, "../../api", name), "utf8").trim();

test.beforeEach(async ({ context }) => {
  const access = read(".e2e-access-token");
  await context.route(`${API}/**`, (route) =>
    route.continue({ headers: { ...route.request().headers(), "cf-access-jwt-assertion": access } }),
  );
  await context.addCookies([
    {
      name: "__Host-session",
      value: read(".e2e-session-token"),
      domain: "localhost",
      path: "/",
      httpOnly: true,
      secure: true,
      sameSite: "Strict",
    },
  ]);
});

async function open(page: Page) {
  await page.goto("/desk/settings");
  await expect(page.getByRole("heading", { level: 2, name: "Look", exact: true })).toBeVisible();
}

const group = (page: Page, name: string) => page.getByRole("group", { name, exact: true });
const choose = (page: Page, from: string, label: string) =>
  group(page, from).getByRole("radio", { name: label });
const parts = (page: Page, label: string) =>
  group(page, "Parts of the page").getByRole("checkbox", { name: label });
const saveLook = (page: Page) => page.getByRole("button", { name: "Save look" });

test("the Look section sits between General and Search and sharing, with its note", async ({ page }) => {
  await open(page);
  const headings = await page.locator("main").getByRole("heading", { level: 2 }).allTextContents();
  expect(headings.slice(0, 3)).toEqual(["General", "Look", "Search and sharing"]);
  await expect(
    page.getByText("Changes reach visitors only after you press Publish and the site is built again."),
  ).toBeVisible();
  await expect(page.getByText("The font pair is chosen when the build starts.")).toBeVisible();
});

test("a draft with nothing chosen shows today's look: first choices and all three switches on", async ({
  page,
}) => {
  await open(page);
  await expect(choose(page, "Font pair", "Default (Bricolage Grotesque and Instrument Sans)")).toBeChecked();
  await expect(choose(page, "Heading weight", "Default")).toBeChecked();
  await expect(choose(page, "Text size", "Default")).toBeChecked();
  await expect(choose(page, "Border thickness", "Default")).toBeChecked();
  await expect(choose(page, "Section labels", 'Numbered ("01 / ABOUT")')).toBeChecked();
  await expect(choose(page, "Hero text", "Default")).toBeChecked();
  for (const label of [
    "Show the stat tiles in About",
    "Show the scrolling skills strip",
    "Show the section tabs at the side",
  ]) {
    await expect(parts(page, label)).toBeChecked();
  }
  await expect(page.getByText("Today's look", { exact: true })).toHaveCount(6);
});

test("the controls work from the keyboard", async ({ page }) => {
  await open(page);
  await choose(page, "Heading weight", "Default").focus();
  await page.keyboard.press("ArrowDown");
  await expect(choose(page, "Heading weight", "Medium")).toBeChecked();
  await expect(choose(page, "Heading weight", "Medium")).toBeFocused();

  await parts(page, "Show the stat tiles in About").focus();
  await page.keyboard.press("Space");
  await expect(parts(page, "Show the stat tiles in About")).not.toBeChecked();
  await page.keyboard.press("Tab");
  await expect(parts(page, "Show the scrolling skills strip")).toBeFocused();

  await saveLook(page).focus();
  await expect(saveLook(page)).toBeFocused();
});

test("the Look section has no accessibility violations", async ({ page }) => {
  await open(page);
  const result = await new AxeBuilder({ page }).include('section[aria-labelledby="look"]').analyze();
  expect(result.violations).toEqual([]);
});

test("changed options are saved, sent as the nine keys only, and kept after a reload", async ({ page }) => {
  await open(page);
  await choose(page, "Font pair", "Fraunces and Geist").check();
  await choose(page, "Heading weight", "Light").check();
  await choose(page, "Text size", "Large").check();
  await choose(page, "Border thickness", "Bold").check();
  await choose(page, "Section labels", 'Name only ("ABOUT")').check();
  await choose(page, "Hero text", "Compact").check();
  await parts(page, "Show the scrolling skills strip").uncheck();

  const sent = page.waitForRequest((request) => request.url() === SETTINGS_URL && request.method() === "PATCH");
  await saveLook(page).click();
  expect((await sent).postDataJSON()).toEqual({
    font_pair: "fraunces-geist",
    heading_weight: "light",
    text_size: "large",
    border_weight: "bold",
    section_label: "plain",
    hero_text: "compact",
    show_stat_tiles: true,
    show_skills_ticker: false,
    show_side_tabs: true,
  });
  await expect(page.getByText("Look saved.")).toBeVisible();

  await page.reload();
  await expect(group(page, "Font pair").getByRole("radio", { name: "Fraunces and Geist" })).toBeChecked();
  await expect(choose(page, "Heading weight", "Light")).toBeChecked();
  await expect(choose(page, "Text size", "Large")).toBeChecked();
  await expect(choose(page, "Border thickness", "Bold")).toBeChecked();
  await expect(choose(page, "Section labels", 'Name only ("ABOUT")')).toBeChecked();
  await expect(choose(page, "Hero text", "Compact")).toBeChecked();
  await expect(parts(page, "Show the stat tiles in About")).toBeChecked();
  await expect(parts(page, "Show the scrolling skills strip")).not.toBeChecked();
  await expect(parts(page, "Show the section tabs at the side")).toBeChecked();
});

test("saving the General form keeps the look, and saving the look keeps General", async ({ page }) => {
  await open(page);
  const title = page.getByLabel(/^Site title/);
  const before = await title.inputValue();

  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
  await expect(choose(page, "Font pair", "Fraunces and Geist")).toBeChecked();
  await expect(parts(page, "Show the scrolling skills strip")).not.toBeChecked();

  await choose(page, "Text size", "Default").check();
  await saveLook(page).click();
  await expect(page.getByText("Look saved.")).toBeVisible();
  await expect(page.getByLabel(/^Site title/)).toHaveValue(before);
  await expect(choose(page, "Text size", "Default")).toBeChecked();
  await expect(choose(page, "Font pair", "Fraunces and Geist")).toBeChecked();
});

test("an API refusal is shown next to the control, and nothing is reported as saved", async ({ page }) => {
  await open(page);
  await page.route(SETTINGS_URL, (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({
          status: 400,
          contentType: "application/json",
          headers: {
            "access-control-allow-origin": "http://localhost:3100",
            "access-control-allow-credentials": "true",
          },
          body: JSON.stringify({ errors: { font_pair: ["That font pair is not offered."] } }),
        })
      : route.fallback(),
  );
  await choose(page, "Font pair", "Schibsted Grotesk and JetBrains Mono").check();
  await saveLook(page).click();

  await expect(group(page, "Font pair")).toContainText("That font pair is not offered.");
  await expect(group(page, "Heading weight")).not.toContainText("not offered");
  await expect(page.locator("main").getByRole("alert")).toContainText("Some fields need changing.");
  await expect(page.getByText("Look saved.")).toHaveCount(0);
  await page.unroute(SETTINGS_URL);
});

test("today's look can be chosen again and is kept", async ({ page }) => {
  await open(page);
  await choose(page, "Font pair", "Default (Bricolage Grotesque and Instrument Sans)").check();
  await choose(page, "Heading weight", "Default").check();
  await choose(page, "Text size", "Default").check();
  await choose(page, "Border thickness", "Default").check();
  await choose(page, "Section labels", 'Numbered ("01 / ABOUT")').check();
  await choose(page, "Hero text", "Default").check();
  await parts(page, "Show the scrolling skills strip").check();
  await saveLook(page).click();
  await expect(page.getByText("Look saved.")).toBeVisible();

  await page.reload();
  await expect(choose(page, "Font pair", "Default (Bricolage Grotesque and Instrument Sans)")).toBeChecked();
  for (const label of [
    "Show the stat tiles in About",
    "Show the scrolling skills strip",
    "Show the section tabs at the side",
  ]) {
    await expect(parts(page, label)).toBeChecked();
  }
});
