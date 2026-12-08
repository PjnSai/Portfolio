import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BuildLimitsView, CardSizeNotice } from "@/components/admin/BuildLimits";
import { ProjectPage } from "@/components/public/ProjectPages";
import { SectionBlock } from "@/components/public/Sections";
import { buildState } from "@/lib/admin/build-report";
import { HOME_PROJECTS, pageModel, statsFor } from "@/lib/public/content";
import type { PublicSite } from "@/lib/site";

// The home page's Projects section shows the first HOME_PROJECTS projects, in the
// order of the admin list; /projects and each project's page are not capped.

const project = (id: string, title: string) => ({
  id,
  data: { title, summary: "One.", body: "", status: "live", colour: "blue", tags: [], links: [], fields: [], images: [] },
});

const numbered = (count: number, prefix = "P") =>
  Array.from({ length: count }, (_, i) => project(`${prefix}${i + 1}`, `${prefix}${i + 1}`));

const siteOf = (...lists: ReturnType<typeof project>[][]): PublicSite => ({
  settings: {},
  palettes: [],
  media: {},
  sections: [
    { type: "hero", title: "Hero", name: "N", items: [] },
    ...lists.map((items, i) => ({ type: "projects", title: `Work ${i + 1}`, items })),
  ],
});

function blocks(site: PublicSite): string[] {
  const model = pageModel(site);
  return model.sections
    .filter((entry) => entry.type === "projects")
    .map((entry) => renderToStaticMarkup(<SectionBlock entry={entry} site={site} model={model} />));
}

const cardsIn = (html: string) => (html.match(/<article class="card"/g) ?? []).length;
const titlesIn = (html: string) => [...html.matchAll(/<h3 class="card__title"><a [^>]*>([^<]*)<\/a>/g)].map((m) => m[1]);

describe("the home page cap", () => {
  it("is 6, in one named constant", () => {
    expect(HOME_PROJECTS).toBe(6);
  });

  it("shows the first 6 of 8 projects and none of the rest in the markup", () => {
    const [html] = blocks(siteOf(numbered(8)));
    expect(cardsIn(html)).toBe(6);
    expect(titlesIn(html)).toEqual(["P1", "P2", "P3", "P4", "P5", "P6"]);
    expect(html).not.toContain("P7");
    expect(html).not.toContain("P8");
  });

  it("shows all of 6, and 6 of 7", () => {
    expect(cardsIn(blocks(siteOf(numbered(6)))[0])).toBe(6);
    expect(cardsIn(blocks(siteOf(numbered(7)))[0])).toBe(6);
    expect(cardsIn(blocks(siteOf(numbered(5)))[0])).toBe(5);
  });

  it("takes the first 6 in the order of the list, not by id or title", () => {
    const list = [8, 7, 6, 5, 4, 3, 2, 1].map((n) => project(`z${n}`, `T${n}`));
    expect(titlesIn(blocks(siteOf(list))[0])).toEqual(["T8", "T7", "T6", "T5", "T4", "T3"]);
  });

  it("counts every published project in See all and View all, not 6", () => {
    const [html] = blocks(siteOf(numbered(8)));
    expect(html).toContain('<a class="btn btn--fill" href="/projects">See all 8 projects</a>');
    expect(html).toContain('<a class="section-header__more" href="/projects">');
    expect(blocks(siteOf(numbered(7)))[0]).toContain("See all 7 projects");
    expect(blocks(siteOf(numbered(6)))[0]).toContain("See all 6 projects");
  });

  it("caps each projects section on its own and counts all of them", () => {
    const [first, second] = blocks(siteOf(numbered(8, "A"), numbered(8, "B")));
    expect(cardsIn(first)).toBe(6);
    expect(cardsIn(second)).toBe(6);
    expect(first).toContain("See all 16 projects");
  });

  it("leaves the project list and the stat tile with every project", () => {
    const site = siteOf(numbered(8));
    const model = pageModel(site);
    expect(model.projects).toHaveLength(8);
    expect(statsFor(site, model)[0]).toEqual({ value: 8, label: "Projects" });
    const page = (n: number) => renderToStaticMarkup(<ProjectPage projects={model.projects} site={site} page={n} />);
    expect(cardsIn(page(1))).toBe(6);
    expect(cardsIn(page(2))).toBe(2);
    expect(page(2)).toContain(">P8<");
  });
});

describe("the wording in /desk reads the constant", () => {
  const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

  it("Site limits says the home page shows the first N projects and all are on /projects", () => {
    const report = {
      version: 1 as const,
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
    const html = renderToStaticMarkup(<BuildLimitsView report={report} state={buildState(report, null, new Date(report.built_at))} />);
    expect(text(html)).toContain(`The home page shows the first ${HOME_PROJECTS} projects; all projects are on /projects.`);
    expect(text(html)).not.toMatch(/\beight\b/i);
  });

  it("the project editor notice names the same number", () => {
    const big = { summary: "x".repeat(300), tags: [], links: [] };
    const html = renderToStaticMarkup(<CardSizeNotice data={big} />);
    expect(text(html)).toContain(`With ${HOME_PROJECTS} cards like it, a site build could fail`);
    expect(text(html)).not.toMatch(/\beight\b/i);
  });
});
