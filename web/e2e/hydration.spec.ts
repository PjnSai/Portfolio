import { createHash } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";

// The build joins each page's data scripts into one (lib/merge-data-scripts.ts)
// and the static lists use index keys. The built home page and a project page
// must still hydrate and their controls answer, with no console error and
// nothing blocked by the policy. The contact section is never reached, so
// nothing is sent.

test.use({ viewport: { width: 1280, height: 900 } });

const sha = (text: string) => `sha256-${createHash("sha256").update(text).digest("base64")}`;

/** Console errors, page errors and policy violations from now on. */
async function watch(page: Page): Promise<() => Promise<string[]>> {
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" || message.text().includes("Content Security Policy")) {
      problems.push(`console ${message.type()}: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.defineProperty(window, "__violations", { value: seen });
    document.addEventListener("securitypolicyviolation", (event) => {
      seen.push(`${event.effectiveDirective} ${event.blockedURI}`);
    });
  });
  return async () => [
    ...problems,
    ...(await page.evaluate(() => (window as unknown as { __violations: string[] }).__violations)),
  ];
}

/** Opens a page and checks it is the merged build, every inline script listed in its policy. */
async function open(page: Page, path: string) {
  const response = await page.goto(path);
  const policy = response?.headers()["content-security-policy"] ?? "";
  const listed = [...policy.matchAll(/'(sha256-[^']+)'/g)].map((match) => match[1]);
  const inline = await page.evaluate(() =>
    Array.from(document.scripts)
      .filter((script) => !script.src && script.textContent && script.type !== "application/ld+json")
      .map((script) => script.textContent ?? ""),
  );
  expect(inline.filter((text) => text.startsWith("self.__next_f.push("))).toHaveLength(1);
  for (const text of inline) expect(listed).toContain(sha(text));
  expect(policy).not.toContain("unsafe-inline");
}

/** React has taken over the document, and the nav's code has run. */
async function hydrated(page: Page) {
  await expect(page.locator("[data-nav]")).toHaveAttribute("data-enhanced", "true");
  expect(
    await page.evaluate(() => Object.keys(document.body).some((key) => key.startsWith("__reactFiber$"))),
  ).toBe(true);
}

async function settle(page: Page) {
  const section = page.locator("#projects");
  await expect
    .poll(() =>
      section.evaluate(
        (el) =>
          getComputedStyle(el).opacity === "1" &&
          el.getAnimations({ subtree: true }).every((a) => a.playState !== "running"),
      ),
    )
    .toBe(true);
}

test("the home page hydrates: pager, showcase controls and layout switcher answer", async ({ page }) => {
  const problems = await watch(page);
  await open(page, "/");
  await hydrated(page);

  const pager = page.getByRole("navigation", { name: "Sections" });
  const next = pager.getByRole("button", { name: "Next section" });
  await next.click();
  await expect(page).toHaveURL(/#about$/);
  await expect(page.getByRole("heading", { level: 2, name: "About me" })).toBeFocused();
  await next.click();
  await expect(page).toHaveURL(/#projects$/);
  await expect(page.getByRole("heading", { level: 2, name: "Selected work" })).toBeFocused();

  const showcase = page.locator("[data-showcase]");
  const counter = page.locator("[data-showcase-count]");
  await expect(showcase).toHaveAttribute("data-enhanced", "true");
  await settle(page);
  await expect(counter).toHaveText("01 / 06");
  await page.getByRole("button", { name: "Next project" }).click();
  await expect(counter).toHaveText("02 / 06");
  await page.getByRole("button", { name: "Previous project" }).click();
  await expect(counter).toHaveText("01 / 06");

  await page.getByRole("radio", { name: "Vertical" }).check();
  await expect(showcase).toHaveAttribute("data-layout", "vertical");
  await settle(page);
  await page.getByRole("button", { name: "Next project" }).click();
  await expect(counter).toHaveText("02 / 06");

  expect(await problems()).toEqual([]);
});

test("a project page hydrates: the nav and the Theme menu answer", async ({ page }) => {
  const problems = await watch(page);
  await open(page, "/projects/task-board");
  await hydrated(page);
  await expect(page.getByRole("heading", { level: 1, name: "Task board" })).toBeVisible();

  const theme = page.getByRole("button", { name: "Theme" });
  await theme.click();
  await expect(theme).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(theme).toHaveAttribute("aria-expanded", "false");

  expect(await problems()).toEqual([]);
});
