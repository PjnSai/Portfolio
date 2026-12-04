import { expect, type Locator, type Page, test } from "@playwright/test";
import { withCvAddress } from "./fixtures/cv";
import { stubTurnstile } from "./fixtures/form";

// A click or tap on a control while the contact section is still revealing
// must reach that control. The section starts hidden, 48 px low and tilted
// (data-reveal="pending", lib/public/motion.ts); a visitor can aim at a field
// before the reveal has finished. Each test puts the section back into that
// state by hand once the form is ready, so nothing here depends on timing.

const contact = (page: Page) => page.locator("#contact");
const sendButton = (page: Page) => page.getByRole("button", { name: "Send message" });
const option = (page: Page) => page.getByRole("checkbox", { name: "Send me your CV as well" });
const nameField = (page: Page) => page.getByLabel(/^Name/);

async function ready(page: Page) {
  await stubTurnstile(page);
  await withCvAddress(page);
  await page.goto("/");
  await page.locator("[data-contact-root]").scrollIntoViewIfNeeded();
  await expect(sendButton(page)).toBeEnabled();
  // The observer has finished with the section (it stops watching at "in"), so
  // it cannot change the state again after the test sets it.
  await expect(contact(page)).toHaveAttribute("data-reveal", "in");
}

async function holdPending(page: Page) {
  await contact(page).evaluate((el) => {
    el.dataset.reveal = "pending";
  });
  await expect(contact(page)).toHaveCSS("opacity", "0");
  await expect(contact(page)).not.toHaveCSS("transform", "none");
}

/** Count the clicks that reach this control itself. */
async function countClicks(control: Locator) {
  await control.evaluate((el) => {
    el.addEventListener("click", () => {
      el.dataset.testClicks = String(Number(el.dataset.testClicks ?? "0") + 1);
    });
  });
}
const clicks = async (control: Locator) => Number((await control.getAttribute("data-test-clicks")) ?? "0");

async function expectRevealFinished(page: Page) {
  await expect(contact(page)).toHaveAttribute("data-reveal", /^(in|now)$/);
  await expect(contact(page)).toHaveCSS("opacity", "1");
  await expect(contact(page)).toHaveCSS("transform", "none");
}

test.describe("a pointer click while the contact section is revealing", () => {
  test("ticks the CV option", async ({ page }) => {
    await ready(page);
    await holdPending(page);
    await option(page).check();
    await expect(option(page)).toBeChecked();
    await expectRevealFinished(page);
  });

  test("reaches a text field", async ({ page }) => {
    await ready(page);
    await countClicks(nameField(page));
    await holdPending(page);
    await nameField(page).click();
    await expect(nameField(page)).toBeFocused();
    expect(await clicks(nameField(page))).toBe(1);
    await expectRevealFinished(page);
  });

  test("reaches the Send message button", async ({ page }) => {
    await ready(page);
    await countClicks(sendButton(page));
    await holdPending(page);
    await sendButton(page).click();
    await expect.poll(() => clicks(sendButton(page))).toBe(1);
    await expectRevealFinished(page);
  });
});

test.describe("focus from the keyboard", () => {
  test("still shows the section at once", async ({ page }) => {
    await ready(page);
    await holdPending(page);
    await nameField(page).focus();
    await expect(contact(page)).toHaveAttribute("data-reveal", "now");
    await expect(contact(page)).toHaveCSS("opacity", "1");
    await expect(contact(page)).toHaveCSS("transform", "none");
  });
});
