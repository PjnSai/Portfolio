import { test as base } from "@playwright/test";
import { API } from "../e2e/fixtures/contact";

export { expect } from "@playwright/test";

/**
 * Playwright's `test` for the matrix. In Firefox every context gets a route
 * that passes API requests through unchanged. Without request interception,
 * Firefox under Playwright sometimes never reports a page's load event, so
 * `page.goto` waits until the test times out although the page has loaded;
 * with it, no load was lost in the Firefox load probe. Figures and reasons:
 * docs/DECISIONS.md, "Firefox page-load timeouts in the Browser matrix".
 * Routes a spec adds itself run before this one, so they are unchanged.
 */
export const test = base.extend({
  context: async ({ context, browserName }, provide) => {
    if (browserName === "firefox") await context.route(`${API}/**`, (route) => route.continue());
    await provide(context);
  },
});
