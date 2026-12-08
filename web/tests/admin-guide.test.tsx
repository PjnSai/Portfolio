import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Guide from "@/app/desk/guide/page";
import { SCRIPT_HASH_CHARS } from "@/lib/admin/build-report";
import { CARD_PLAN } from "@/lib/admin/card-size";
import { ITEM_FIELDS } from "@/lib/admin/content-types";
import { ALLOWED_VARIABLE, BUILD_LIMITS, COUNT_LIMITS, TAB_HELP, TEXT_LIMITS } from "@/lib/admin/guide";
import { NAV } from "@/lib/admin/nav";
import { ITEM_SCHEMAS } from "@/lib/admin/schemas";
import { ALLOWED_MAX_KB, ALLOWED_ENV } from "@/lib/build-report";
import { INITIAL_JS_BUDGET_KB } from "@/lib/js-budget";
import { MAX_LINE } from "@/lib/pages-headers";

const html = renderToStaticMarkup(<Guide />);
const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/&#x27;/g, "'");

const project = (changes: object) => ({ title: "T", ...changes });
const accepts = (type: string, data: object) => ITEM_SCHEMAS[type].safeParse(data).success;
const times = (n: number, make: (i: number) => unknown) => Array.from({ length: n }, (_, i) => make(i));

describe("the guide's figures match their sources", () => {
  it("the build limits match the build scripts", () => {
    expect(BUILD_LIMITS.homeJsKb).toBe(INITIAL_JS_BUDGET_KB);
    expect(BUILD_LIMITS.allowedMaxKb).toBe(ALLOWED_MAX_KB);
    expect(BUILD_LIMITS.headerLine).toBe(MAX_LINE);
    expect(BUILD_LIMITS.inlineScriptChars).toBe(SCRIPT_HASH_CHARS);
    expect(ALLOWED_VARIABLE).toBe(ALLOWED_ENV);
  });

  it("the card rule of thumb is CARD_PLAN, and the page prints it", () => {
    expect(text).toContain(`about ${CARD_PLAN.summary} characters or fewer`);
    expect(text).toContain(`Tags: ${CARD_PLAN.tags} or fewer`);
    expect(text).toContain(`Links: ${CARD_PLAN.links} or fewer`);
  });

  it("the counts are what the project schema accepts: N passes, N + 1 fails", () => {
    const tag = (i: number) => `tag${i}`;
    const link = (i: number) => ({ kind: "other", label: `L${i}`, url: "https://example.com" });
    const field = (i: number) => ({ label: `F${i}`, value: "v" });
    const image = () => ({ media: null, alt: "a" });
    const cases: [string, (n: number) => object][] = [
      ["tags", (n) => project({ tags: times(n, tag) })],
      ["links", (n) => project({ links: times(n, link) })],
      ["extraFields", (n) => project({ fields: times(n, field) })],
      ["images", (n) => project({ images: times(n, image) })],
    ];
    for (const [name, make] of cases) {
      const limit = COUNT_LIMITS[name as keyof typeof COUNT_LIMITS];
      expect(accepts("projects", make(limit)), `${name} at ${limit}`).toBe(true);
      expect(accepts("projects", make(limit + 1)), `${name} at ${limit + 1}`).toBe(false);
    }
  });

  it("the text lengths are what the schemas accept: N passes, N + 1 fails", () => {
    const text = (n: number) => "a".repeat(n);
    expect(accepts("projects", project({ title: text(TEXT_LIMITS.projectTitle) }))).toBe(true);
    expect(accepts("projects", project({ title: text(TEXT_LIMITS.projectTitle + 1) }))).toBe(false);
    expect(accepts("projects", project({ summary: text(TEXT_LIMITS.projectSummary) }))).toBe(true);
    expect(accepts("projects", project({ summary: text(TEXT_LIMITS.projectSummary + 1) }))).toBe(false);
    expect(accepts("projects", project({ body: text(TEXT_LIMITS.projectCaseStudy) }))).toBe(true);
    expect(accepts("projects", project({ body: text(TEXT_LIMITS.projectCaseStudy + 1) }))).toBe(false);
    expect(accepts("projects", project({ category: text(TEXT_LIMITS.projectCategory) }))).toBe(true);
    expect(accepts("projects", project({ category: text(TEXT_LIMITS.projectCategory + 1) }))).toBe(false);
    expect(accepts("gallery", { alt: text(TEXT_LIMITS.altText) })).toBe(true);
    expect(accepts("gallery", { alt: text(TEXT_LIMITS.altText + 1) })).toBe(false);
    expect(accepts("gallery", { alt: "a", caption: text(TEXT_LIMITS.caption) })).toBe(true);
    expect(accepts("gallery", { alt: "a", caption: text(TEXT_LIMITS.caption + 1) })).toBe(false);
    expect(ITEM_FIELDS.projects.find((f) => f.name === "summary")?.max).toBe(TEXT_LIMITS.projectSummary);
  });
});

describe("the guide page", () => {
  it("names every tab in the menu, with its own line", () => {
    for (const [path, label] of NAV) {
      expect(TAB_HELP[path].trim().length, path).toBeGreaterThan(0);
      expect(html).toContain(`<dt class="font-bold">${label}</dt>`);
      expect(html).toContain(TAB_HELP[path].replace(/'/g, "&#x27;"));
    }
  });

  it("has the order of work, in order", () => {
    const steps = ["Write", "Add images in Media", "Publish the section", "Wait for the build", "Check Site limits"];
    const at = steps.map((step) => text.indexOf(step));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(text).toContain("alt text");
  });

  it("explains the Site limits numbers and what to do on each warning", () => {
    for (const phrase of [
      "Home page JS",
      "Header line",
      "Project cards on the home page",
      "Under 1 kB left",
      "Over the target but allowed by you",
      "The latest publish has not gone live",
      "No build report found",
      `${BUILD_LIMITS.headerLine} characters`,
      ALLOWED_VARIABLE,
    ]) {
      expect(text, phrase).toContain(phrase);
    }
    expect(text).toContain("counted against that allowed figure");
  });

  it("never says how many projects the home page shows", () => {
    expect(text).not.toMatch(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s+(project\s+)?(cards|projects)\b/i);
    expect(text).not.toMatch(/(up to|at most|shows?|planned for)\s+(\d+|eight|six)\s+(project\s+)?(cards|projects)/i);
    expect(text).not.toMatch(/projects? (per|a|on each) page/i);
  });

  it("shows no email address, phone number or emoji", () => {
    expect(text).not.toMatch(/\S+@\S+\.\S+/);
    expect(text).not.toMatch(/\+?\d[\d\s]{9,}\d/);
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("is plain static markup with no script and no link out", () => {
    expect(html).not.toContain("<script");
    expect(html).not.toContain("href=");
  });
});
