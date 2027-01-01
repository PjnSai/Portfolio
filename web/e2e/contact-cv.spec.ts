import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { API } from "./fixtures/contact";
import { consoleProblems, stubPost, withCvAddress } from "./fixtures/cv";
import { stubTurnstile } from "./fixtures/form";
import { settled } from "./fixtures/settled";

// Asking for the CV through the contact form's "Send me your CV as well"
// option. The first part ports, one for one, the request form part of the old
// cv.spec.ts (each comment names the old test); the rest covers the merged
// form. CV requests go to the real API with an email unique to this run; every
// message (POST /contact) is answered by a stand-in, so no message reaches the
// inbox that the inbox tests count.

const FORM = "[data-contact-form]";
const RECEIVED = "Thank you. Your message has been received.";

let counter = 0;
const run = Date.now().toString(36);
const fresh = () => {
  counter += 1;
  return { name: "Taylor Tester", email: `cvform.${run}.${counter}@example.com` };
};

/** Every POST to /contact is answered here, never by the API. */
async function stubMessages(page: Page, status = 201) {
  const bodies: Record<string, unknown>[] = [];
  await page.route(`${API}/api/v1/contact`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    bodies.push(JSON.parse(route.request().postData() ?? "{}"));
    return route.fulfill({
      status,
      headers: { "Access-Control-Allow-Origin": "http://localhost:3100" },
      contentType: "application/json",
      body: JSON.stringify(status === 201 ? { detail: "Thank you." } : { detail: "Down." }),
    });
  });
  return bodies;
}

async function open(page: Page, options: { fail?: boolean; tick?: boolean } = {}) {
  await stubTurnstile(page, { fail: options.fail });
  await withCvAddress(page);
  // No withAddress here: its route for /contact would pass a message on to the
  // API ahead of stubMessages. No test here lets a message reach the API.
  await page.goto("/");
  await page.locator("[data-contact-root]").scrollIntoViewIfNeeded();
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
  if (options.tick !== false) await page.getByRole("checkbox", { name: "Send me your CV as well" }).check();
}

async function fill(page: Page, values = fresh()) {
  await page.getByLabel(/^Name/).fill(values.name);
  await page.getByLabel(/^Email/).fill(values.email);
  return values;
}

const sendButton = (page: Page) => page.getByRole("button", { name: "Send message" });
const sentPanel = (page: Page) => page.locator("#contact-sent");
const option = (page: Page) => page.getByRole("checkbox", { name: "Send me your CV as well" });

function requestPosts(page: Page) {
  const bodies: Record<string, unknown>[] = [];
  page.on("request", (request) => {
    if (request.url() === `${API}/api/v1/cv/request` && request.method() === "POST") {
      bodies.push(JSON.parse(request.postData() ?? "{}"));
    }
  });
  return bodies;
}

test.describe("asking for the CV with the option ticked", () => {
  // was: the viewer text alternative leads to it
  test("the viewer text alternative leads to it", async ({ page }) => {
    await stubTurnstile(page);
    await withCvAddress(page);
    await page.goto("/");
    await page.getByRole("button", { name: "Preview CV" }).click();
    const dialog = page.locator("dialog.cv-viewer");
    await expect(dialog.locator("canvas")).toHaveCount(2);
    await dialog.getByRole("link", { name: "request one" }).click();
    await expect(dialog).toBeHidden();
    await expect(option(page)).toBeFocused();
    await expect(option(page)).toBeChecked();
  });

  // was: finds a missing email before anything is sent, and says where
  test("finds a missing email before anything is sent, and says where", async ({ page }) => {
    const posts = requestPosts(page);
    await open(page);
    await page.getByLabel(/^Name/).fill("Taylor Tester");
    await sendButton(page).click();
    await expect(page.getByLabel(/^Email/)).toBeFocused();
    await expect(page.getByLabel(/^Email/)).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByRole("status").filter({ hasText: "There is a problem with Email." })).toBeVisible();
    await expect(page.locator("#contact-email-error")).toContainText("Enter a valid email address.");
    expect(posts).toHaveLength(0);
  });

  // was: sends the request, says it was received and offers the download for a minute
  test("sends the request, says it was received and offers the download for a minute", async ({ page }) => {
    const problems = consoleProblems(page);
    const posts = requestPosts(page);
    const messages = await stubMessages(page);
    await open(page);
    await fill(page);
    await sendButton(page).click();
    const sent = sentPanel(page);
    await expect(sent).toBeVisible();
    await expect(sent).toBeFocused();
    await expect(sent).toContainText(RECEIVED);
    await expect(sent).toContainText("The link works for a minute.");
    const download = sent.getByRole("link", { name: "Download the CV" });
    await expect(download).toHaveAttribute("href", /\/api\/v1\/cv\/file\//);

    expect(posts).toHaveLength(1);
    expect(Object.keys(posts[0]).sort()).toEqual(["elapsed", "email", "name", "note", "turnstile", "website"]);
    expect(posts[0].website).toBe("");
    expect(posts[0].note).toBe("");
    expect(messages).toHaveLength(0);

    // The anchor downloads a PDF without leaving the page.
    const before = page.url();
    const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
    expect(file.suggestedFilename()).toMatch(/\.pdf$/);
    expect(page.url()).toBe(before);
    expect(problems).toEqual([]);
  });

  // was: shows only the received message when the answer has no link
  test("shows only the received message when the answer has no link", async ({ page }) => {
    await open(page);
    await stubPost(page, "request", 201, { detail: "Received." });
    await fill(page);
    await sendButton(page).click();
    await expect(sentPanel(page)).toContainText(RECEIVED);
    await expect(page.getByRole("link", { name: "Download the CV" })).toHaveCount(0);
    await expect(sentPanel(page)).not.toContainText("minute");
  });

  // was: looks the same whatever the API says about the sender
  test("looks the same whatever the API says about the sender", async ({ page }) => {
    const texts: string[] = [];
    for (const body of [{}, { stored: false }, { status: "spam" }, { blocked: true, detail: "You are blocked." }]) {
      await open(page);
      await stubPost(page, "request", 201, body);
      await fill(page);
      await sendButton(page).click();
      await expect(sentPanel(page)).toBeVisible();
      texts.push(await sentPanel(page).innerText());
      await page.unroute(`${API}/api/v1/cv/request`);
    }
    expect(new Set(texts).size).toBe(1);
    expect(texts[0]).not.toMatch(/block|spam|held/i);
  });

  // was: only a link of the documented shape makes a download button
  test("only a link of the documented shape makes a download button", async ({ page }) => {
    await open(page);
    await stubPost(page, "request", 201, { url: "https://evil.example/cv.pdf", expires_in: 60 });
    await fill(page);
    await sendButton(page).click();
    await expect(sentPanel(page)).toContainText(RECEIVED);
    await expect(page.getByRole("link", { name: "Download the CV" })).toHaveCount(0);
  });

  // was: takes the download button away when its minute is up
  test("takes the download button away when its minute is up", async ({ page }) => {
    await page.clock.install();
    await open(page);
    await fill(page);
    await sendButton(page).click();
    await expect(page.getByRole("link", { name: "Download the CV" })).toBeVisible();
    await page.clock.fastForward(61_000);
    await expect(page.getByRole("link", { name: "Download the CV" })).toHaveCount(0);
    await expect(sentPanel(page)).toContainText("The download link has expired.");
  });

  // was: a 403 / 429 / 503 / 500 is said in plain words, keeps what was typed and shows no raw text
  for (const [status, headers, text] of [
    [403, {}, "Requests for the CV are not available at the moment."],
    [429, { "Retry-After": "1800" }, "try again in about 30 minutes"],
    [503, {}, "The request could not be sent right now."],
    [500, {}, "The request could not be sent. Check your connection"],
  ] as const) {
    test(`a ${status} is said in plain words, keeps what was typed and shows no raw text`, async ({ page }) => {
      await open(page);
      await stubPost(page, "request", status, { detail: "RAW API TEXT", code: "raw" }, headers);
      const values = await fill(page);
      await sendButton(page).click();
      await expect(page.getByRole("status").filter({ hasText: text })).toBeVisible();
      await expect(page.locator(FORM)).not.toContainText("RAW API TEXT");
      await expect(page.getByLabel(/^Email/)).toHaveValue(values.email);
      await expect(sentPanel(page)).toHaveCount(0);
      await expect(sendButton(page)).toBeEnabled();
    });
  }

  // was: shows the API field errors by the fields
  test("shows the API field errors by the fields", async ({ page }) => {
    await open(page);
    await stubPost(page, "request", 400, {
      detail: "Some fields need changing.",
      errors: { email: ["Enter a valid email address."], note: ["Use 500 characters or fewer."] },
    });
    await fill(page);
    await sendButton(page).click();
    await expect(page.locator("#contact-email-error")).toContainText("Enter a valid email address.");
    // The form sends no note, so an error about one has no field to sit by and is not shown raw.
    await expect(page.locator(FORM)).not.toContainText("Use 500 characters or fewer.");
    await expect(page.getByLabel(/^Email/)).toBeFocused();
  });

  // was: a failed check sends nothing and says so
  test("a failed check sends nothing and says so", async ({ page }) => {
    const posts = requestPosts(page);
    await open(page, { fail: true });
    await fill(page);
    await sendButton(page).click();
    await expect(page.getByRole("status").filter({ hasText: "The anti-spam check could not run." })).toBeVisible();
    expect(posts).toHaveLength(0);
  });

  // was: can be filled and sent with the keyboard alone, skipping the trap field
  test("can be filled and sent with the keyboard alone, skipping the trap field", async ({ page }) => {
    await open(page, { tick: false });
    await page.getByLabel(/^Name/).focus();
    await page.keyboard.type("Keyboard Tester");
    await page.keyboard.press("Tab");
    await page.keyboard.type(fresh().email);
    await page.keyboard.press("Tab");
    await expect(page.getByLabel(/^Reason/)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByLabel(/^Message/)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(option(page)).toBeFocused();
    await page.keyboard.press("Space");
    await expect(option(page)).toBeChecked();
    await page.keyboard.press("Tab");
    await expect(sendButton(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(sentPanel(page)).toContainText(RECEIVED);
  });

  // was: a bot that fills the trap field is answered like anyone else
  test("a bot that fills the trap field is answered like anyone else", async ({ page }) => {
    await open(page);
    await fill(page);
    // The field is inert, so it cannot be typed into: set it from script, as a bot would.
    await page.locator("#contact-leave-empty").evaluate((field: HTMLInputElement) => {
      field.value = "https://spam.example";
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await sendButton(page).click();
    await expect(sentPanel(page)).toContainText(RECEIVED);
  });

  // was: has no accessibility violations, idle or sent
  test("has no accessibility violations, idle or sent", async ({ page }, info) => {
    test.skip(info.project.name !== "chromium", "the matrix runs the other browsers");
    await open(page);
    await expect(sendButton(page)).toBeVisible();
    // The section may still be fading in after the scroll and the press.
    await settled(page);
    expect((await new AxeBuilder({ page }).include(FORM).analyze()).violations).toEqual([]);
    await fill(page);
    await sendButton(page).click();
    await expect(sentPanel(page)).toBeVisible();
    expect((await new AxeBuilder({ page }).include(FORM).analyze()).violations).toEqual([]);
  });
});

test.describe("a message and the CV in one send (new)", () => {
  const MESSAGE = "Hello, I would like to talk about a graduate role.";

  test("sends the message first, then the CV request with an empty note, with no second visible check", async ({ page }) => {
    const order: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "POST") return;
      if (request.url() === `${API}/api/v1/contact`) order.push("message");
      if (request.url() === `${API}/api/v1/cv/request`) order.push("cv");
    });
    const messages = await stubMessages(page);
    const posts = requestPosts(page);
    await open(page);
    // Count the check's runs and new widgets from here on.
    await page.evaluate(() => {
      const api = (window as unknown as { turnstile: Record<string, (...args: unknown[]) => unknown> }).turnstile;
      const counts = { execute: 0, render: 0 };
      (window as unknown as { __counts: typeof counts }).__counts = counts;
      const execute = api.execute;
      api.execute = (...args) => {
        counts.execute += 1;
        return execute(...args);
      };
      const render = api.render;
      api.render = (...args) => {
        counts.render += 1;
        return render(...args);
      };
    });
    const values = await fill(page);
    await page.getByLabel(/^Message/).fill(MESSAGE);
    await sendButton(page).click();
    await expect(sentPanel(page)).toContainText("Message sent");
    await expect(sentPanel(page)).toContainText(RECEIVED);
    await expect(sentPanel(page).getByRole("link", { name: "Download the CV" })).toBeVisible();

    expect(order).toEqual(["message", "cv"]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ name: values.name, email: values.email, body: MESSAGE });
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ name: values.name, email: values.email, note: "" });
    expect(posts[0].turnstile).not.toBe(messages[0].turnstile);
    const counts = await page.evaluate(() => (window as unknown as { __counts: { execute: number; render: number } }).__counts);
    expect(counts).toEqual({ execute: 2, render: 0 });
    await expect(page.locator("[data-contact-root] [data-turnstile]")).toBeEmpty();
  });

  test("if the CV request fails after the message, says so and can try the CV request alone again", async ({ page }) => {
    const messages = await stubMessages(page);
    const posts = requestPosts(page);
    await open(page);
    await stubPost(page, "request", 429, { detail: "RAW" }, { "Retry-After": "600" });
    await fill(page);
    await page.getByLabel(/^Message/).fill(MESSAGE);
    await sendButton(page).click();
    await expect(sentPanel(page)).toContainText("Message sent");
    await expect(sentPanel(page)).toContainText("Your message was received, but the CV request was not sent.");
    await expect(sentPanel(page)).toContainText("try again in about 10 minutes");
    await expect(sentPanel(page)).not.toContainText("RAW");

    await page.unroute(`${API}/api/v1/cv/request`);
    await sentPanel(page).getByRole("button", { name: "Try the CV request again" }).click();
    await expect(sentPanel(page).getByRole("link", { name: "Download the CV" })).toBeVisible();
    await expect(sentPanel(page)).not.toContainText("was not sent");
    expect(messages).toHaveLength(1);
    expect(posts).toHaveLength(2);
  });

  test("if the message fails, the CV request is not sent and what was typed is kept", async ({ page }) => {
    await stubMessages(page, 503);
    const posts = requestPosts(page);
    await open(page);
    await fill(page);
    await page.getByLabel(/^Message/).fill(MESSAGE);
    await sendButton(page).click();
    await expect(page.getByRole("status").filter({ hasText: "The message could not be sent right now." })).toBeVisible();
    await expect(page.getByLabel(/^Message/)).toHaveValue(MESSAGE);
    await expect(option(page)).toBeChecked();
    expect(posts).toHaveLength(0);
  });

  test("with the option ticked, a message of 1 to 9 characters is not sent and the reason is said", async ({ page }) => {
    const messages = await stubMessages(page);
    const posts = requestPosts(page);
    await open(page);
    await fill(page);
    await page.getByLabel(/^Message/).fill("Hi there");
    await sendButton(page).click();
    await expect(page.locator("#contact-body-error")).toHaveText(
      "Error: Write at least 10 characters, or leave the message empty to ask only for my CV.",
    );
    await expect(page.getByLabel(/^Message/)).toBeFocused();
    expect(messages).toHaveLength(0);
    expect(posts).toHaveLength(0);
  });

  test("ticking the option says the message may be left empty", async ({ page }) => {
    await open(page, { tick: false });
    await expect(page.getByText("Leave this empty if you only want my CV.")).toHaveCount(0);
    await option(page).check();
    await expect(page.getByText("Leave this empty if you only want my CV.")).toBeVisible();
    await expect(page.locator("label[for=contact-body]")).toContainText("(optional)");
    await option(page).uncheck();
    await expect(page.locator("label[for=contact-body]")).toContainText("(required)");
  });

  test("the option is its own block with a large tap target, and says what the visitor gets", async ({ page }) => {
    // No motion, so the section is not part way through its scale-in when measured.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, { tick: false });
    const block = page.locator("#cv-request");
    await expect(block).toContainText("Send me your CV as well");
    // The seeded site has instant download on.
    await expect(block).toContainText("A link to download my CV appears as soon as you send.");
    await expect(block).toContainText(/Updated \d{1,2} [A-Z][a-z]+ \d{4}\./);
    const label = await page.locator(".contact-cv__label").boundingBox();
    expect(label!.height).toBeGreaterThanOrEqual(44);
    const box = await option(page).boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(24);
    // The whole label row ticks it, not only the small box.
    await page.locator(".contact-cv__label span").click();
    await expect(option(page)).toBeChecked();
    const colours = await block.evaluate((el) => {
      const own = getComputedStyle(el);
      const card = getComputedStyle(el.closest("form")!);
      return { block: own.backgroundColor, card: card.backgroundColor, cardText: card.color };
    });
    expect(colours.block).toBe(colours.cardText);
    expect(colours.block).not.toBe(colours.card);
  });
});

test.describe("downloading the CV without leaving the page (new)", () => {
  const FAILED = "The CV could not be downloaded, so please try again.";
  const EXPIRED = "The download link has expired.";
  const fileRoute = `${API}/api/v1/cv/file/**`;
  const download = (page: Page) => sentPanel(page).getByRole("link", { name: "Download the CV" });
  const status = (page: Page) => sentPanel(page).getByRole("status");

  async function sentWithLink(page: Page) {
    await open(page);
    await fill(page);
    await sendButton(page).click();
    await expect(download(page)).toBeVisible();
  }

  /** Answer every file request from here on, when `release` is called. */
  async function holdFile(page: Page, code: number) {
    const requests: string[] = [];
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route(fileRoute, async (route) => {
      requests.push(route.request().url());
      await released;
      await route.fulfill({
        status: code,
        headers: { "Access-Control-Allow-Origin": "http://localhost:3100" },
        contentType: code === 200 ? "application/pdf" : "application/json",
        body: code === 200 ? "%PDF-1.4\n%%EOF\n" : JSON.stringify({ detail: "RAW API TEXT" }),
      });
    });
    return { requests, release: () => release() };
  }

  test("a used-up link keeps the page, says it has expired and takes the link away", async ({ page }) => {
    await sentWithLink(page);
    const href = (await download(page).getAttribute("href"))!;
    // The API's own three uses, so the click gets its real 404.
    for (let use = 0; use < 3; use += 1) expect((await page.request.get(href)).status()).toBe(200);
    const before = page.url();
    await download(page).click();
    await expect(sentPanel(page).getByText(EXPIRED).first()).toBeVisible();
    await expect(download(page)).toHaveCount(0);
    await expect(status(page)).toHaveText(EXPIRED);
    await expect(sentPanel(page)).toBeFocused();
    await expect(page.locator("body")).not.toContainText("Not found.");
    expect(page.url()).toBe(before);
  });

  test("a failure keeps the link and says so in one sentence, with no raw text", async ({ page }) => {
    await sentWithLink(page);
    const file = await holdFile(page, 503);
    file.release();
    const before = page.url();
    await download(page).focus();
    await page.keyboard.press("Enter");
    await expect(status(page)).toHaveText(FAILED);
    await expect(sentPanel(page).getByText(FAILED).first()).toBeVisible();
    await expect(download(page)).toBeFocused();
    await expect(download(page)).toHaveAttribute("href", /\/api\/v1\/cv\/file\//);
    await expect(sentPanel(page)).not.toContainText("RAW API TEXT");
    expect(page.url()).toBe(before);

    // The link still works once the API answers again.
    await page.unroute(fileRoute);
    const [saved] = await Promise.all([page.waitForEvent("download"), download(page).click()]);
    expect(saved.suggestedFilename()).toBe("Pujan-Shahi-CV.pdf");
    await expect(sentPanel(page)).not.toContainText(FAILED);
  });

  test("two quick clicks make one request and save one file", async ({ page }) => {
    await sentWithLink(page);
    const file = await holdFile(page, 200);
    const saved: string[] = [];
    page.on("download", (item) => saved.push(item.suggestedFilename()));
    const before = page.url();
    await download(page).click();
    await download(page).click();
    await expect.poll(() => file.requests.length).toBeGreaterThan(0);
    file.release();
    await expect.poll(() => saved.length).toBeGreaterThan(0);
    // Long enough for a second request or file to have shown itself.
    await page.waitForTimeout(500);
    expect(file.requests).toHaveLength(1);
    expect(saved).toEqual(["Pujan-Shahi-CV.pdf"]);
    expect(page.url()).toBe(before);
  });

  test("the saved file has the name the API gives it", async ({ page }) => {
    await sentWithLink(page);
    const href = (await download(page).getAttribute("href"))!;
    const named = (await page.request.get(href)).headers()["content-disposition"];
    const [saved] = await Promise.all([page.waitForEvent("download"), download(page).click()]);
    expect(named).toBe(`attachment; filename="${saved.suggestedFilename()}"`);
    expect(saved.suggestedFilename()).toBe("Pujan-Shahi-CV.pdf");
  });

  test("a late answer does not change the new form", async ({ page }) => {
    await sentWithLink(page);
    const file = await holdFile(page, 404);
    await download(page).click();
    await expect.poll(() => file.requests.length).toBe(1);
    await page.getByRole("button", { name: "Send another message" }).click();
    await page.getByLabel(/^Name/).focus();
    const answered = page.waitForResponse(fileRoute);
    file.release();
    await (await answered).finished();
    await page.waitForTimeout(500);
    await expect(page.getByLabel(/^Name/)).toBeFocused();
    await expect(sendButton(page)).toBeEnabled();
    await expect(page.locator(FORM)).not.toContainText(EXPIRED);
    await expect(sentPanel(page)).toHaveCount(0);
  });
});
