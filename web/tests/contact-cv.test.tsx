import { readFileSync } from "node:fs";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ContactFormView,
  type CvChoice,
  type FormState,
  IDS,
  INITIAL_STATE,
  type Sent,
} from "@/components/public/ContactForm";
import { builtCvChoice } from "@/components/public/ContactBlock";
import { DIALOG_IDS } from "@/components/public/CvDialog";
import { cvFileName, loadCvStatus } from "@/lib/public/cv-build";
import {
  CV_BY_HAND_HINT,
  CV_INSTANT_HINT,
  CV_ONLY_HINT,
  SENT_TEXT,
  SHORT_WITH_CV,
  sendsOf,
  validate,
  validateWithCv,
} from "@/lib/public/contact";
import {
  DOWNLOAD_EXPIRED_TEXT,
  DOWNLOAD_FAILED_TEXT,
  LINK_NOTE,
  VIEW_CHECK_FAILED_TEXT,
} from "@/lib/public/cv";
import { type CvStatus, cvShown } from "@/lib/public/cv-status";
import { pageModel } from "@/lib/public/content";
import type { PublicSite } from "@/lib/site";

// The CV request inside the contact form, and the hero's Preview CV button.
// Each test ports one from the old cv-request and cv-section tests (named in
// its comment), with the same check made on the new way in.

const ready: FormState = { ...INITIAL_STATE, ready: true };
const OPTION: CvChoice = { checked: true, instant: false, date: null, shown: true, onChange: () => undefined };
const html = (state: FormState = INITIAL_STATE, cv: CvChoice | null = OPTION) =>
  renderToString(<ContactFormView state={state} cv={cv} />);
const LINK = "http://localhost:8100/api/v1/cv/file/abc:def:ghi";
const css = readFileSync("app/(site)/site.css", "utf8");

describe("the CV option's markup (was the request form's markup)", () => {
  // was: has labelled fields with their need said in words, and none called Name, Email or Message
  it("has a labelled option, says the message is optional when ticked, and no two labels read the same", () => {
    const markup = html();
    expect(markup).toMatch(/<label class="contact-cv__label" for="contact-cv"><input type="checkbox" id="contact-cv"/);
    expect(markup).toContain("<span>Send me your CV as well</span>");
    expect(markup).toMatch(/<label for="contact-body">Message<span> \(optional\)<\/span>/);
    expect(html(ready, { ...OPTION, checked: false })).toMatch(
      /<label for="contact-body">Message<span class="contact-form__required"> \(required\)<\/span>/,
    );
    const labels = [...markup.matchAll(/<label[^>]*>(?:<input[^>]*>)?(?:<span>)?([^<]*)/g)].map((m) => m[1]);
    expect(new Set(labels).size).toBe(labels.length);
  });

  // was: uses the right kinds of field with the API's limits
  it("uses a real checkbox and the right kinds of field with the API's limits", () => {
    const markup = html();
    expect(markup).toMatch(/<input type="checkbox" id="contact-cv"/);
    expect(markup).toMatch(/<input[^>]*type="email"[^>]*autoComplete="email"/);
    expect(markup).toContain('autoComplete="name"');
    expect(markup).toContain('maxLength="100"');
    expect(markup).toContain('maxLength="254"');
    expect(markup).toContain("<textarea");
  });

  // was: has the honeypot, hidden from readers and out of the tab order
  it("keeps the honeypot, hidden from readers and out of the tab order", () => {
    const trap = /<div class="contact-form__trap" aria-hidden="true" inert="">([^]*?)<\/div>/.exec(html())?.[1] ?? "";
    expect(trap).toContain('id="contact-leave-empty"');
    expect(trap).toContain('tabindex="-1"');
    expect(trap).toContain('autoComplete="off"');
  });

  // was: posts natively and names no field, so an early submit sends nothing
  it("posts natively and names no field, the option included", () => {
    const markup = html();
    expect(markup).toMatch(/<form id="contact-form"[^>]* method="post"/);
    expect(markup).not.toMatch(/<(input|textarea|select)[^>]* name=/);
  });

  // was: has a live region for progress and problems
  it("has a live region for progress and problems", () => {
    const markup = html({ ...ready, announcement: "Sending your request…" });
    expect(markup).toMatch(/<p id="contact-status" role="status" aria-live="polite"[^>]*>Sending your request…/);
  });

  // was: has the button off until the code has taken over, and while sending
  it("has the button off until the code has taken over, and while sending", () => {
    expect(html()).toMatch(/<button[^>]*disabled=""[^>]*>Send message/);
    expect(html(ready)).not.toMatch(/disabled/);
    expect(html({ ...ready, status: "sending" })).toMatch(/<button[^>]*disabled=""[^>]*>Sending…/);
  });

  // was: tells the visitor about the download link only when the API says one follows
  it("tells the visitor about the download link only when the API says one follows", () => {
    expect(html(ready, { ...OPTION, instant: true })).toContain(CV_INSTANT_HINT);
    expect(html(ready)).not.toContain(CV_INSTANT_HINT);
    expect(html(ready)).toContain(CV_BY_HAND_HINT);
    expect(html(ready)).not.toMatch(/download/i);
  });

  // was: is the target the viewer's text alternative links to
  it("is the target the viewer's text alternative links to", () => {
    expect(IDS.cvBlock).toBe("cv-request");
    expect(DIALOG_IDS.request).toBe(IDS.cvBlock);
    expect(html(ready)).toContain('id="cv-request"');
    expect(html(ready, null)).not.toContain('id="cv-request"');
  });

  // was: says what is kept and links the privacy notice
  it("says the CV request is kept and links the privacy notice", () => {
    const markup = html();
    expect(markup).toMatch(/<span class="contact-cv__kept" data-ready=""> <!-- -->A CV request is kept in the same way\.<\/span>/);
    expect(html(ready, { ...OPTION, shown: false })).toMatch(/<span class="contact-cv__kept">/);
    expect(css).toMatch(/\.contact-cv__kept:not\(\[data-ready\]\) \{\s*visibility: hidden;/);
    expect(markup).not.toContain("and your CV request");
    expect(markup).toContain("Turnstile");
    expect(markup).toContain('href="/privacy"');
  });

  // was: shows errors by their fields
  it("shows errors by their fields", () => {
    const markup = html({ ...ready, errors: { email: "Enter a valid email address." } });
    expect(markup).toMatch(/id="contact-email"[^>]*aria-invalid="true"/);
    expect(markup).toContain("Enter a valid email address.");
  });
});

describe("the received view", () => {
  const sent = (download: string | null, expired = false, message = false): FormState => ({
    ...ready,
    status: "sent",
    announcement: SENT_TEXT,
    sent: { message, download, expired, cvProblem: "", retrying: false } satisfies Sent,
  });

  // was: says the contact form's received message
  it("says the contact form's received message", () => {
    const markup = html(sent(null));
    expect(markup).toContain(SENT_TEXT);
    expect(markup).toContain('id="contact-sent"');
    expect(markup).toContain('tabindex="-1"');
    expect(markup).toContain("<h3>Request sent</h3>");
    expect(html(sent(null, false, true))).toContain("<h3>Message sent</h3>");
  });

  // was: has no download button and no link without a link in the answer
  it("has no download button and no link without a link in the answer", () => {
    const markup = html(sent(null));
    expect(markup).not.toMatch(/download/i);
    expect(markup).not.toContain("<a ");
    expect(markup).not.toContain(LINK_NOTE);
  });

  // was: has a clear Download the CV button, with the note about a minute, when a link came
  it("has a clear Download the CV button, with the note about a minute, when a link came", () => {
    const markup = html(sent(LINK));
    expect(markup).toMatch(new RegExp(`<a[^>]*href="${LINK}"[^>]*>Download the CV</a>`));
    expect(markup).toContain(LINK_NOTE);
    expect(markup).toContain(SENT_TEXT);
  });

  // was: looks the same, apart from the link, whatever the API did with the request
  it("looks the same, apart from the link, whatever the API did with the request", () => {
    const strip = (markup: string) =>
      markup.replace(/<a[^>]*>Download the CV<\/a>/, "").replace(`<p>${LINK_NOTE}</p>`, "");
    expect(strip(html(sent(LINK)))).toBe(strip(html(sent(null))));
  });

  // was: takes the link away once its minute is up, and says so
  it("takes the link away once its minute is up, and says so", () => {
    const markup = html(sent(LINK, true));
    expect(markup).not.toContain(LINK);
    expect(markup).not.toContain("Download the CV");
    expect(markup).toContain("The download link has expired.");
  });

  // was: puts the result in a live region for readers
  it("puts the result in a live region for readers", () => {
    expect(html(sent(null))).toMatch(/<p role="status" aria-live="polite" class="visually-hidden">/);
  });
});

const OFF: CvStatus = { canView: false, canRequest: false, instantDownload: false, updated: null };
const VIEWABLE: CvStatus = { ...OFF, canView: true };

const SITE: PublicSite = {
  settings: {},
  palettes: [],
  media: {},
  sections: [
    { type: "projects", title: "Selected work", items: [] },
    { type: "contact", title: "Contact me", body: "", items: [] },
  ],
};
const SET = { NEXT_PUBLIC_API_BASE_URL: "http://localhost:8100", NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000BB" };

async function hero(env: Record<string, string>, cv: CvStatus | null = VIEWABLE) {
  vi.resetModules();
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const { Hero } = await import("@/components/public/Sections");
  return renderToString(<Hero site={SITE} model={pageModel(SITE)} cv={cv} />);
}

describe("the CV in the page with its switches (was the CV block with its switches)", () => {
  afterEach(() => vi.unstubAllEnvs());

  // was: shows nothing when there is no status, or both switches are off
  it("shows nothing when there is no status, or both switches are off", () => {
    expect(cvShown(null)).toBe(false);
    expect(cvShown(OFF)).toBe(false);
    expect(cvShown({ ...OFF, instantDownload: true })).toBe(false);
    // The form draws no option without a status that allows requests.
    expect(html(ready, null)).not.toMatch(/\bCV\b/);
  });

  // was: shows only the view button when only viewing is on
  it("has the Preview CV button beside See projects, and no option without requests", async () => {
    const markup = await hero(SET);
    expect(markup).toMatch(/See projects<\/a>.*Get in touch<\/a><button type="button" class="hero__cv" data-cv-preview="true"/);
    expect(markup).toContain(">Preview CV</button>");
    expect(markup).not.toMatch(/not available/i);
    expect(html(ready, null)).not.toContain("contact-cv");
  });

  // was: shows no view button when only requests are on
  it("keeps the button hidden until the API says the CV can be viewed, while the option can show", () => {
    expect(css).toMatch(/\.hero__cv \{[^}]*visibility: hidden;/);
    expect(css).toMatch(/\.hero__cv\[data-ready\] \{\s*visibility: visible;/);
    expect(html(ready)).toContain('id="contact-cv"');
    expect(html(ready)).toMatch(/<div id="cv-request" class="contact-cv"[^>]* data-ready="">/);
  });

  // was: has a heading, the date and a live region
  it("has the date by the option and a live region by the button", async () => {
    const markup = html(ready, { ...OPTION, date: "2026-11-20" });
    expect(markup).toContain("Updated 20 November 2026.");
    expect(await hero(SET)).toMatch(/<p id="cv-preview-note" class="hero__cv-note" role="status" aria-live="polite" data-cv-note="true">/);
  });

  // was: turns the button off until the code has taken over, and while busy
  it("turns the button off while the human check runs, and back on with a plain message if it fails", async () => {
    const callbacks: Record<string, () => void> = {};
    const api = {
      render: (_: unknown, options: Record<string, () => void>) => {
        callbacks.error = options["error-callback"];
        return "w1";
      },
      execute: () => undefined,
      reset: () => undefined,
      remove: () => undefined,
    };
    vi.stubGlobal("window", { turnstile: api });
    vi.stubGlobal("document", {});
    const { openPreview } = await import("@/components/public/CvPreview");
    const button = { disabled: false, focus: () => undefined } as unknown as HTMLButtonElement;
    const note = { textContent: "" } as HTMLElement;
    const check = {} as HTMLElement;
    const opening = openPreview({ button, note, check, origin: "http://localhost:8100", siteKey: "k" });
    await vi.waitFor(() => expect(callbacks.error).toBeTypeOf("function"));
    expect(button.disabled).toBe(true);
    expect(note.textContent).toBe("Checking that you are human…");
    callbacks.error();
    await opening;
    expect(button.disabled).toBe(false);
    expect(note.textContent).toBe(VIEW_CHECK_FAILED_TEXT);
    vi.unstubAllGlobals();
  });
});

describe("the page's own markup (was the block in the page)", () => {
  afterEach(() => vi.unstubAllEnvs());

  // was: is empty markup for a loader to fill, with no CV words in it
  it("writes the option, shown, only if requests were on at build time", async () => {
    vi.resetModules();
    for (const [name, value] of Object.entries(SET)) vi.stubEnv(name, value);
    const { ContactBlock } = await import("@/components/public/ContactBlock");
    const on: CvStatus = { canView: true, canRequest: true, instantDownload: true, updated: "2026-11-20" };
    const written = renderToString(<ContactBlock site={SITE} cv={on} />);
    expect(written).toMatch(/<div id="cv-request" class="contact-cv" data-instant="true" data-date="2026-11-20" data-ready="">/);
    expect(written).toMatch(/<span class="contact-cv__kept" data-ready="">/);
    expect(css).toMatch(/\.contact-cv:not\(\[data-ready\]\),\s*\.contact-cv__kept:not\(\[data-ready\]\) \{\s*visibility: hidden;/);
    for (const cv of [null, OFF, { ...OFF, canView: true }]) {
      expect(renderToString(<ContactBlock site={SITE} cv={cv} />)).not.toMatch(/\bCV\b/);
    }
    const markup = await hero(SET);
    expect(markup).toContain("data-cv-block");
    expect(markup).not.toContain("data-ready");
  });

  // was: is not in the page at all when the build has no API or no Turnstile key
  it("is not in the page at all when the build has no API or no Turnstile key", async () => {
    expect(await hero({ ...SET, NEXT_PUBLIC_API_BASE_URL: "" })).not.toContain("data-cv-preview");
    expect(await hero({ ...SET, NEXT_PUBLIC_TURNSTILE_SITE_KEY: "" })).not.toContain("data-cv-preview");
    expect(await hero({ ...SET, NEXT_PUBLIC_TURNSTILE_SITE_KEY: "" })).not.toContain("Preview CV");
    expect(await hero(SET)).toContain("data-cv-preview");
  });
});

describe("the switches as the build read them (new)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("writes no CV option at all when requests were off or the status could not be read", async () => {
    for (const cv of [null, OFF, VIEWABLE, { ...VIEWABLE, instantDownload: true }]) {
      expect(builtCvChoice(cv)).toBeNull();
    }
    vi.resetModules();
    for (const [name, value] of Object.entries(SET)) vi.stubEnv(name, value);
    const { ContactBlock } = await import("@/components/public/ContactBlock");
    for (const cv of [null, OFF, VIEWABLE]) {
      const written = renderToString(<ContactBlock site={SITE} cv={cv} />);
      expect(written).not.toContain('id="cv-request"');
      expect(written).not.toContain('id="contact-cv"');
    }
  });

  // was the e2e test: tells the visitor about the link only when the status says one follows
  it("words the option by the build's instant download switch", async () => {
    vi.resetModules();
    for (const [name, value] of Object.entries(SET)) vi.stubEnv(name, value);
    const { ContactBlock } = await import("@/components/public/ContactBlock");
    const requests = { ...OFF, canRequest: true, updated: "2026-11-20" };
    const instant = renderToString(<ContactBlock site={SITE} cv={{ ...requests, instantDownload: true }} />);
    expect(instant).toContain("A link to download my CV appears as soon as you send.");
    const byHand = renderToString(<ContactBlock site={SITE} cv={requests} />);
    expect(byHand).toContain("I read every request, then email you my CV.");
    expect(byHand).not.toContain("download");
  });

  it("builds no Preview CV button when viewing was off or the status could not be read", async () => {
    for (const cv of [null, OFF, { ...OFF, canRequest: true, instantDownload: true }]) {
      const markup = await hero(SET, cv);
      expect(markup).not.toContain("data-cv-preview");
      expect(markup).not.toContain("Preview CV");
      expect(markup).not.toContain("data-cv-check");
    }
    expect(await hero(SET, VIEWABLE)).toContain("data-cv-preview");
  });
});

describe("what one send posts (new)", () => {
  it("unticked always sends the message; ticked with no message is a CV request only", () => {
    expect(sendsOf(false, "")).toEqual({ message: true, cv: false });
    expect(sendsOf(false, "Hello there, a message.")).toEqual({ message: true, cv: false });
    expect(sendsOf(true, "  ")).toEqual({ message: false, cv: true });
    expect(sendsOf(true, "Hello there, a message.")).toEqual({ message: true, cv: true });
  });

  it("with the option ticked, 1 to 9 characters is still too short, and empty is fine", () => {
    const base = { name: "Taylor", email: "taylor@example.com", reason: "" };
    expect(validateWithCv({ ...base, body: "" })).toEqual({});
    expect(validateWithCv({ ...base, body: "Hi there" }).body).toBe(SHORT_WITH_CV);
    expect(validateWithCv({ ...base, body: "x" }).body).toBe(SHORT_WITH_CV);
    expect(validateWithCv({ ...base, body: "Ten chars!" })).toEqual({});
    expect(validate({ ...base, body: "" }).body).toBe("Write a little more.");
    expect(validateWithCv({ ...base, name: "", body: "" }).name).toBe("Enter your name.");
  });

  it("shows the message hint only while the option is ticked", () => {
    expect(html(ready)).toContain(CV_ONLY_HINT);
    expect(html(ready, { ...OPTION, checked: false })).not.toContain(CV_ONLY_HINT);
  });
});

describe("the CV status at build time (new)", () => {
  const answer = (status: number, body: unknown) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

  it("reads GET /api/v1/cv from the API the site is built from", async () => {
    const fetcher = answer(200, { can_view: true, can_request: true, instant_download: true, updated: "2026-11-20" });
    const status = await loadCvStatus({ API_BASE_URL: "http://localhost:8100" }, fetcher as unknown as typeof fetch);
    expect(status).toEqual({ canView: true, canRequest: true, instantDownload: true, updated: "2026-11-20" });
    expect(fetcher).toHaveBeenCalledWith("http://localhost:8100/api/v1/cv", expect.objectContaining({ cache: "force-cache" }));
  });

  it("leaves the option out, and the build going, when the API cannot be read", async () => {
    const env = { API_BASE_URL: "http://localhost:8100" };
    expect(await loadCvStatus(env, answer(503, {}) as unknown as typeof fetch)).toBeNull();
    const offline = vi.fn(async () => {
      throw new Error("offline");
    });
    expect(await loadCvStatus(env, offline as unknown as typeof fetch)).toBeNull();
    expect(await loadCvStatus({}, answer(200, {}) as unknown as typeof fetch)).toBeNull();
    expect(await loadCvStatus({ ...env, SKIP_SITE_FETCH: "1" }, answer(200, {}) as unknown as typeof fetch)).toBeNull();
  });

  it("writes the option only for a status with requests on", () => {
    expect(builtCvChoice(null)).toBeNull();
    expect(builtCvChoice({ ...OFF, canView: true })).toBeNull();
    expect(builtCvChoice({ ...OFF, canRequest: true, updated: "2026-11-20" })).toEqual({
      checked: false,
      instant: false,
      date: "2026-11-20",
      shown: true,
    });
  });

  it("writes the same option markup the code takes over, so nothing changes when it does", () => {
    const built = builtCvChoice({ ...OFF, canRequest: true, instantDownload: true, updated: "2026-11-20" })!;
    const page = html(INITIAL_STATE, built);
    const taken = html(INITIAL_STATE, { ...built, onChange: () => undefined });
    expect(taken).toBe(page);
  });
});

describe("the downloaded file's name (new)", () => {
  afterEach(() => vi.unstubAllEnvs());

  // The cases of file_name()'s own tests in api/tests/test_cv_public.py.
  it.each([
    ["Pujan Shahi", "Pujan-Shahi-CV.pdf"],
    ["", "cv.pdf"],
    ["   ", "cv.pdf"],
    ['"; filename=evil.exe', "filename-evil-exe-CV.pdf"],
    ["Zoë O'Brien\r\nX: y", "Zo-O-Brien-X-y-CV.pdf"],
    ["../../etc/passwd", "etc-passwd-CV.pdf"],
    [undefined, "cv.pdf"],
  ])("names the file for the title %j as the API does", (title, name) => {
    expect(cvFileName(title)).toBe(name);
  });

  it("cuts the title at 60 characters and leaves no hyphen at the cut", () => {
    expect(cvFileName("a".repeat(70))).toBe(`${"a".repeat(60)}-CV.pdf`);
    expect(cvFileName(`${"a".repeat(59)} bcd`)).toBe(`${"a".repeat(59)}-CV.pdf`);
  });

  it("is written on the form's CV block, and kept when the code takes it over", async () => {
    vi.resetModules();
    for (const [name, value] of Object.entries(SET)) vi.stubEnv(name, value);
    const { ContactBlock } = await import("@/components/public/ContactBlock");
    const site: PublicSite = { ...SITE, settings: { title: "Pujan Shahi" } };
    const on: CvStatus = { ...OFF, canRequest: true, instantDownload: true, updated: "2026-11-20" };
    expect(renderToString(<ContactBlock site={site} cv={on} />)).toMatch(
      /<div id="cv-request" class="contact-cv" data-instant="true" data-date="2026-11-20" data-file="Pujan-Shahi-CV.pdf" data-ready="">/,
    );
    const built = builtCvChoice(on, "Pujan Shahi")!;
    expect(html(INITIAL_STATE, { ...built, onChange: () => undefined })).toBe(html(INITIAL_STATE, built));
  });
});

describe("the received view after a download does not work (new)", () => {
  const view = (change: Partial<Sent>, announcement: string) =>
    html({
      ...ready,
      status: "sent",
      announcement,
      sent: { message: false, download: LINK, expired: false, cvProblem: "", retrying: false, ...change },
    });
  const live = (markup: string) => /<p role="status"[^>]*>([^<]*)<\/p>/.exec(markup)?.[1];

  it("for an expired link, takes the link away and says so in the panel and its live region", () => {
    const markup = view({ expired: true }, DOWNLOAD_EXPIRED_TEXT);
    expect(markup).not.toContain(LINK);
    expect(markup).not.toContain(LINK_NOTE);
    expect(markup).toContain(`<p>${DOWNLOAD_EXPIRED_TEXT}</p>`);
    expect(live(markup)).toBe("The download link has expired.");
  });

  it("for a failed download, keeps the link and says one plain sentence", () => {
    const markup = view({ downloadProblem: DOWNLOAD_FAILED_TEXT }, DOWNLOAD_FAILED_TEXT);
    expect(markup).toMatch(new RegExp(`<a[^>]*href="${LINK}"[^>]*>Download the CV</a>`));
    expect(markup).toContain(`<p>${DOWNLOAD_FAILED_TEXT}</p>`);
    expect(live(markup)).toBe("The CV could not be downloaded, so please try again.");
  });

  it("drops the failure sentence once the link's minute is up", () => {
    const markup = view({ expired: true, downloadProblem: DOWNLOAD_FAILED_TEXT }, "");
    expect(markup).not.toContain(DOWNLOAD_FAILED_TEXT);
    expect(markup).toContain(DOWNLOAD_EXPIRED_TEXT);
  });
});
