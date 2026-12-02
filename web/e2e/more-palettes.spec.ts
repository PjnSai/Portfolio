import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

// The palette list on the settings page shows the two later presets, in place and
// switched off. Read only: nothing here changes the draft, so it does not depend
// on what admin.spec.ts left chosen.

const API = "http://localhost:8100";
const read = (name: string) => readFileSync(resolve(__dirname, "../../api", name), "utf8").trim();

const PRESET_ORDER = [
  "Ink and signal red",
  "Forest green and ink",
  "Oxblood and stone",
  "Graphite and signal green",
  "Cool and teal",
  "Ink and brass",
  "Original",
];
const NEW_ONES = ["Cool and teal", "Ink and brass"];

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

test("the seven presets are listed in order and the two new ones are neither enabled nor the default", async ({
  page,
}) => {
  await page.goto("/desk/settings");
  const rows = page.getByTestId("palette-row");
  await expect(rows.first()).toBeVisible();

  const names = await rows.locator("strong").allTextContents();
  expect(names.slice(0, PRESET_ORDER.length)).toEqual(PRESET_ORDER);

  for (const name of NEW_ONES) {
    const row = rows.filter({ has: page.getByText(name, { exact: true }) });
    await expect(row).toHaveCount(1);
    await expect(row.getByText("Preset", { exact: true })).toBeVisible();
    await expect(row.getByRole("checkbox", { name: `Enabled for visitors: ${name}` })).not.toBeChecked();
    await expect(row.getByRole("radio", { name: `Default: ${name}` })).not.toBeChecked();
    await expect(row.getByRole("link", { name: /^Edit/ })).toHaveCount(0);
    await expect(row.getByRole("button", { name: `Duplicate to edit: ${name}` })).toBeVisible();
  }
});
