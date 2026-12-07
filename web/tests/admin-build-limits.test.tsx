import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BuildLimitsView, BuildStateText, CardSizeNotice } from "@/components/admin/BuildLimits";
import { ContentForm } from "@/components/admin/ContentForm";
import { type BuildReport, buildState } from "@/lib/admin/build-report";
import { cardSizeNotes } from "@/lib/admin/card-size";
import { ITEM_FIELDS } from "@/lib/admin/content-types";
import { ITEM_SCHEMAS } from "@/lib/admin/schemas";

const REPORT: BuildReport = {
  version: 1,
  built_at: "2026-12-04T12:00:00.000Z",
  home_js_bytes: 140_000,
  home_js_target_bytes: 150_000,
  home_js_allowed_bytes: 150_000,
  header_longest_line: 1640,
  header_line_limit: 2000,
  header_rules: 34,
  header_rule_limit: 100,
  project_cards: 4,
};
const AFTER = new Date("2026-12-04T13:00:00.000Z");

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/&#x27;/g, "'");
const panel = (report: BuildReport | null, calledAt: string | null = null, now = AFTER) =>
  renderToStaticMarkup(<BuildLimitsView report={report} state={buildState(report, calledAt, now)} />);

describe("the Site limits panel", () => {
  it("fine: the figures, no warning, and the time the live site was built", () => {
    const html = panel({ ...REPORT, home_js_bytes: 130_000 }, "2026-12-04T11:59:00.000Z");
    expect(text(html)).toContain("Home page JS: 130.0 of 150.0 kB");
    expect(text(html)).toContain("Header line: 1640 of 2000 characters");
    expect(text(html)).toContain("Project cards on the home page: 4");
    expect(html).toContain('data-state="live"');
    expect(html).not.toContain("limit-js-near");
    expect(html).not.toContain("limit-line-near");
    expect(html).not.toContain("limit-js-allowed");
  });

  it("near a limit: a warning beside each figure within 10%", () => {
    const html = panel({ ...REPORT, home_js_bytes: 147_917, header_longest_line: 1950 });
    expect(html).toContain('data-testid="limit-js-near"');
    expect(html).toContain('data-testid="limit-line-near"');
    expect(text(html)).toContain("Close to the limit: 2.1 kB left before a build fails.");
    expect(text(html)).toContain("Close to the limit: 50 characters left before a build fails.");
  });

  it("over the target, allowed by the owner: says so plainly", () => {
    const html = panel({ ...REPORT, home_js_bytes: 151_200, home_js_allowed_bytes: 152_000 });
    expect(text(html)).toContain("Home page JS: 151.2 of 150.0 kB");
    expect(html).toContain('data-testid="limit-js-allowed"');
    expect(text(html)).toContain("Over target by 1.2 kB, allowed by you (up to 152.0 kB).");
  });

  it("failed or stale build: the plain message, and still the live build's figures", () => {
    const html = panel(REPORT, "2026-12-04T12:30:00.000Z", new Date("2026-12-04T12:45:00.000Z"));
    expect(html).toContain('data-state="failed"');
    expect(text(html)).toContain(
      "The latest publish has not gone live: the build failed or is still running. The live site was built at",
    );
    expect(text(html)).toContain("Home page JS: 140.0 of 150.0 kB");
  });

  it("no report: says so, shows no figures, never says all is well", () => {
    const html = panel(null, "2026-12-04T12:30:00.000Z");
    expect(html).toContain('data-state="missing"');
    expect(text(html)).toContain("No build report found yet");
    expect(html).not.toContain('data-testid="limit-js"');
    expect(text(html)).not.toContain("The live site was built");
  });

  it("explains where the owner sets the override and that a rebuild is needed", () => {
    const help = text(panel(REPORT));
    expect(help).toContain("HOME_JS_ALLOWED_KB");
    expect(help).toContain("the Pages project, Settings, Variables and Secrets");
    expect(help).toContain("for Production and for Preview separately");
    expect(help).toContain("It takes effect at the next build");
    expect(help).toContain("this limit cannot be raised");
    expect(help).toContain("about 200 characters, 5 tags or fewer and 2 links or fewer");
  });
});

describe("the build state line", () => {
  const line = (calledAt: string | null, now: Date, report: BuildReport | null = REPORT) =>
    renderToStaticMarkup(<BuildStateText state={buildState(report, calledAt, now)} />);

  it("in progress within 10 minutes of the request, in neutral words", () => {
    const html = line("2026-12-04T12:30:00.000Z", new Date("2026-12-04T12:35:00.000Z"));
    expect(html).toContain('data-state="building"');
    expect(text(html)).toContain("A build is in progress");
    expect(html).toContain("text-muted");
  });

  it("past 10 minutes: the plain failure message", () => {
    const html = line("2026-12-04T12:30:00.000Z", new Date("2026-12-04T12:41:00.000Z"));
    expect(html).toContain('data-state="failed"');
    expect(html).toContain("bg-notice");
  });
});

const BIG = {
  title: "T",
  summary: "x".repeat(201),
  tags: ["a", "b", "c", "d", "e", "f"],
  links: [
    { kind: "repository", label: "Code", url: "https://example.com/1" },
    { kind: "demo", label: "Demo", url: "https://example.com/2" },
    { kind: "other", label: "More", url: "https://example.com/3" },
  ],
};

describe("the card size notice", () => {
  it("names each part past the plan", () => {
    expect(cardSizeNotes(BIG)).toEqual([
      "The short description is 201 characters; about 200 or fewer is planned for.",
      "It has 6 tags; 5 or fewer is planned for.",
      "It has 3 links; 2 or fewer is planned for.",
    ]);
  });

  it("says nothing for a card within the plan", () => {
    const small = { summary: "x".repeat(200), tags: ["a", "b", "c", "d", "e"], links: BIG.links.slice(0, 2) };
    expect(cardSizeNotes(small)).toEqual([]);
    expect(renderToStaticMarkup(<CardSizeNotice data={small} />)).toBe("");
  });

  it("shows in the project editor, which can still save", () => {
    const html = renderToStaticMarkup(
      <ContentForm
        fields={ITEM_FIELDS.projects}
        data={BIG}
        schema={ITEM_SCHEMAS.projects}
        submitLabel="Save item"
        onSave={async () => ({ ok: true, fields: {} })}
        cardSize
      />,
    );
    expect(html).toContain('data-testid="card-size-notice"');
    expect(text(html)).toContain("It can still be saved.");
    expect(html).toMatch(/<button type="submit"[^>]*>Save item<\/button>/);
  });

  it("is not shown in other editors", () => {
    const html = renderToStaticMarkup(
      <ContentForm
        fields={ITEM_FIELDS.projects}
        data={BIG}
        schema={ITEM_SCHEMAS.projects}
        submitLabel="Save item"
        onSave={async () => ({ ok: true, fields: {} })}
      />,
    );
    expect(html).not.toContain("card-size-notice");
  });
});
