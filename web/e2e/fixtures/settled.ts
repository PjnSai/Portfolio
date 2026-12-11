import { expect, type Page } from "@playwright/test";

/** Resolves once the browser has drawn `count` more frames. */
export const frames = (page: Page, count = 3) =>
  page.evaluate(
    (left) =>
      new Promise<void>((done) => {
        const step = (n: number) => (n ? requestAnimationFrame(() => step(n - 1)) : done());
        step(left);
      }),
    count,
  );

/** No animation or transition that ends is running or paused part way (a
 * looping one, such as the marquee, never ends and moves nothing else). */
const still = (page: Page) =>
  page.evaluate(() =>
    document
      .getAnimations()
      .every(
        (a) =>
          (a.playState !== "running" && a.playState !== "paused") ||
          a.effect?.getTiming().iterations === Infinity,
      ),
  );

/** Nothing is left that could still move the page: fonts are in, nothing
 * moves, and nothing started while frames were drawn. A section reveal starts
 * a frame after the scroll that brings the section in (the observer reports at
 * the next frame), and one held back by a press starts just after the release
 * (lib/public/motion.ts), so a page that is still only before those frames
 * may not be still after them. */
export async function settled(page: Page, { javaScript = true } = {}) {
  if (!javaScript) {
    // Promises and frame callbacks never run with page script off, so wait
    // for the load event and for the scroll position to hold still.
    await page.waitForLoadState("load");
    let still = 0;
    await expect
      .poll(async () => {
        still = (await page.evaluate(() => window.scrollY)) === 0 ? still + 1 : 0;
        return still;
      })
      .toBeGreaterThanOrEqual(5);
    return;
  }
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect
    .poll(async () => {
      if (!(await still(page))) return false;
      await frames(page);
      return still(page);
    })
    .toBe(true);
}
