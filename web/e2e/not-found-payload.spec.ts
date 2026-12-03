import { expect, test } from "@playwright/test";

// Next sends a root not-found.tsx inside every page it builds. Each copy of the
// 404 page's markup was repeated in the page's inline scripts, and the hashes of
// those scripts filled the page's Content-Security-Policy line. The 404 page is
// now a global one, built apart from the pages.

for (const path of ["/", "/projects", "/privacy", "/projects/task-board"]) {
  test(`${path} does not carry the 404 page`, async ({ request }) => {
    const html = await (await request.get(path)).text();
    expect(html).not.toContain("Error 404");
    expect(html).not.toContain("Page not found");
    expect(html).not.toContain("page not-found");
  });
}

test("an unknown path still gets the 404 page, with status 404", async ({ request }) => {
  const response = await request.get("/there-is-no-such-page");
  expect(response.status()).toBe(404);
  const html = await response.text();
  expect(html).toContain("Page not found");
  expect(html).toContain("Error 404");
  expect(html).toContain('<meta name="robots" content="noindex"');
  expect(html).toContain('<header class="nav"');
  expect(html).not.toMatch(/\sstyle=/);
  expect(response.headers()["content-security-policy"]).toContain("script-src 'self'");
});

test("the 404 page has a way home and the nav works", async ({ page }) => {
  const response = await page.goto("/there-is-no-such-page");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Go to the home page" })).toHaveAttribute("href", "/");
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
});
