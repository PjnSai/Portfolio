import { expect, type Page, test } from "@playwright/test";
import { API } from "./fixtures/contact";
import { withCvAddress } from "./fixtures/cv";
import { stubTurnstile } from "./fixtures/form";

// A pointer press made while the contact section's reveal is running must
// reach the control under it: the reveal pauses under the press and goes on
// after the click (lib/public/motion.ts), and it never stays paused. The
// reveal is started by the press itself, from a listener on the window, which
// the browser always runs before any listener on the document. So the
// section's transitions are running when the press arrives, as when the
// observer starts the reveal just as a visitor presses, and nothing here
// depends on timing.
//
// The page also has no smooth scrolling of its own any more: only the CV
// request glides to the form, and not for a visitor who asks for less motion.

const contact = (page: Page) => page.locator("#contact");
const option = (page: Page) => page.getByRole("checkbox", { name: "Send me your CV as well" });
const nameField = (page: Page) => page.getByLabel(/^Name/);
const sendButton = (page: Page) => page.getByRole("button", { name: "Send message" });

type Press = { running: number; target: string };

async function revealFinished(page: Page) {
  await expect(contact(page)).toHaveAttribute("data-reveal", "in");
  await expect(contact(page)).toHaveCSS("opacity", "1");
  await expect(contact(page)).toHaveCSS("transform", "none");
}

/** The form is ready and the observer is done with the section (it stops watching at "in"). */
async function ready(page: Page) {
  await stubTurnstile(page);
  await withCvAddress(page);
  await page.goto("/");
  await expect(contact(page)).toHaveAttribute("data-reveal", "pending");
  await page.locator("[data-contact-root]").scrollIntoViewIfNeeded();
  await expect(sendButton(page)).toBeEnabled();
  await revealFinished(page);
}

/** Put the section back to where its reveal starts: hidden, low and tilted. */
async function startOfReveal(page: Page) {
  await contact(page).evaluate((el) => {
    el.dataset.reveal = "pending";
  });
  await expect(contact(page)).toHaveCSS("opacity", "0");
  await expect(contact(page)).not.toHaveCSS("transform", "none");
}

/** The next press starts the section's reveal and notes what it found. */
async function revealOnPress(page: Page) {
  await page.evaluate(() => {
    const section = document.getElementById("contact") as HTMLElement;
    const seen = { running: -1, target: "" };
    (window as unknown as { __press: Press }).__press = seen;
    window.addEventListener(
      "pointerdown",
      (event) => {
        section.dataset.reveal = "in";
        // getAnimations() applies the change, so the transitions exist now.
        seen.running = section.getAnimations().filter((animation) => animation.playState === "running").length;
        seen.target = (event.target as Element).id;
      },
      { capture: true, once: true },
    );
  });
}

const press = (page: Page) => page.evaluate(() => (window as unknown as { __press: Press }).__press);

/** Count the clicks that reach this control itself. */
async function countClicks(page: Page, id: string) {
  await page.evaluate((target) => {
    const el = document.getElementById(target) as HTMLElement;
    el.addEventListener("click", () => {
      el.dataset.testClicks = String(Number(el.dataset.testClicks ?? "0") + 1);
    });
  }, id);
}

/** Press the middle of the control, hold, check it has not moved, release. */
async function pressAndHold(page: Page, id: string) {
  const control = page.locator(`#${id}`);
  await control.scrollIntoViewIfNeeded();
  await startOfReveal(page);
  await revealOnPress(page);
  const before = await control.boundingBox();
  if (!before) throw new Error(`#${id} has no box`);
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  expect(await press(page)).toEqual({ running: 2, target: id });
  // Long enough for the unpaused reveal to carry the box well away.
  await page.waitForTimeout(250);
  const held = await control.boundingBox();
  expect(Math.abs((held?.y ?? Number.NaN) - before.y), "the box moved under the press").toBeLessThan(1);
  expect(Math.abs((held?.x ?? Number.NaN) - before.x), "the box moved under the press").toBeLessThan(1);
  await page.mouse.up();
}

test.describe("a press as the contact section's reveal runs", () => {
  test("holds the CV option still and ticks it, then the reveal finishes", async ({ page }) => {
    await ready(page);
    await expect(option(page)).not.toBeChecked();
    await pressAndHold(page, "contact-cv");
    await expect(option(page)).toBeChecked();
    await revealFinished(page);
  });

  test("reaches a text field, then the reveal finishes", async ({ page }) => {
    await ready(page);
    await countClicks(page, "contact-name");
    await pressAndHold(page, "contact-name");
    await expect(nameField(page)).toBeFocused();
    await expect.poll(() => nameField(page).getAttribute("data-test-clicks")).toBe("1");
    await revealFinished(page);
  });

  test("never keeps the section paused when the press is never released", async ({ page }) => {
    // The form's CV status is held until the end, so the form's code is still
    // waiting for it while the press is down (a slow API).
    let answer = () => {};
    const held = new Promise<void>((done) => {
      answer = done;
    });
    await page.route(`${API}/api/v1/cv`, async (route) => {
      await held;
      await route.fallback();
    });
    await stubTurnstile(page);
    await withCvAddress(page);
    await page.goto("/");
    await expect(contact(page)).toHaveAttribute("data-reveal", "pending");
    const heading = page.locator("#contact-title");
    await heading.scrollIntoViewIfNeeded();
    await revealFinished(page);
    await startOfReveal(page);
    await revealOnPress(page);
    const box = await heading.boundingBox();
    if (!box) throw new Error("#contact-title has no box");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    expect((await press(page)).running).toBe(2);
    // No release, no key, no change of tab: the reveal still finishes.
    await revealFinished(page);
    await expect(heading).toBeVisible();
    // The status is still held, so the CV option is still unseen.
    await expect(option(page)).toBeHidden();
    answer();
  });
});

/** Every scroll position the page passes through until it has stopped. */
async function recordScrolls(page: Page) {
  await page.evaluate(() => {
    const positions: number[] = [];
    (window as unknown as { __scrolls: number[] }).__scrolls = positions;
    window.addEventListener("scroll", () => positions.push(Math.round(window.scrollY)), { passive: true });
  });
}
const scrolls = (page: Page) => page.evaluate(() => (window as unknown as { __scrolls: number[] }).__scrolls);

async function requestFromViewer(page: Page) {
  await stubTurnstile(page);
  await withCvAddress(page);
  await page.goto("/");
  await expect(page.locator("[data-nav][data-enhanced]")).toHaveCount(1);
  await page.getByRole("button", { name: "Preview CV" }).click();
  const dialog = page.locator("dialog.cv-viewer");
  await expect(dialog.locator("canvas")).toHaveCount(2);
  await recordScrolls(page);
  await dialog.getByRole("link", { name: "request one" }).click();
  await expect(dialog).toBeHidden();
  await expect(option(page)).toBeFocused();
  await expect(option(page)).toBeChecked();
  await expect(option(page)).toBeInViewport();
  // Wait for the page to stop: the same position twice, a few frames apart.
  await expect
    .poll(async () => {
      const first = await page.evaluate(() => window.scrollY);
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      return (await page.evaluate(() => window.scrollY)) === first;
    })
    .toBe(true);
  return new Set(await scrolls(page)).size;
}

test.describe("scrolling, with motion", () => {
  test.use({ reducedMotion: "no-preference" });

  test("the page has no smooth scrolling of its own", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("[data-nav][data-enhanced]")).toHaveCount(1);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior)).toBe("auto");
  });

  test("the CV request still glides to the form", async ({ page }) => {
    expect(await requestFromViewer(page)).toBeGreaterThan(2);
  });
});

test.describe("scrolling, with less motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("the CV request jumps to the form", async ({ page }) => {
    // One jump to the form and at most one more to centre the option.
    expect(await requestFromViewer(page)).toBeLessThanOrEqual(2);
  });
});

// A press on the section while it is still hidden, then a scroll during the
// press: the observer would start the reveal under the pointer. It waits for
// the release instead, so the box stays where it was pressed.
test.describe("a press on the contact section before its reveal", () => {
  test("holds back a reveal the scroll starts until the release", async ({ page }) => {
    await stubTurnstile(page);
    await withCvAddress(page);
    await page.goto("/");
    await expect(contact(page)).toHaveAttribute("data-reveal", "pending");
    // Its top 20 px above the bottom of the window: on screen, but inside the
    // observer's bottom margin, so still hidden.
    await page.evaluate(() => {
      const el = document.getElementById("contact") as HTMLElement;
      window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - window.innerHeight + 20);
    });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await expect(contact(page)).toHaveAttribute("data-reveal", "pending");

    const pageTop = () => contact(page).evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
    const scrollY = () => page.evaluate(() => window.scrollY);
    const viewport = page.viewportSize();
    if (!viewport) throw new Error("no viewport");
    const x = viewport.width / 2;
    const y = viewport.height - 10;
    const onSection = await page.evaluate(
      ([px, py]) => Boolean(document.elementFromPoint(px, py)?.closest("#contact")),
      [x, y],
    );
    expect(onSection).toBe(true);

    const before = await pageTop();
    const scrolledFrom = await scrollY();
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.wheel(0, 200);
    await expect.poll(scrollY).toBeGreaterThan(scrolledFrom);
    // Long enough for a reveal started now to carry the box well away.
    await page.waitForTimeout(250);
    expect(Math.abs((await pageTop()) - before), "the box moved under the press").toBeLessThan(1);
    await page.mouse.up();
    await revealFinished(page);
  });
});
