import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SectionBlock } from "@/components/public/Sections";
import { pageModel } from "@/lib/public/content";
import type { PublicSite } from "@/lib/site";

// Links to the full project list and to the owner's profiles (design pass 13).

const project = (n: number) => ({
  id: `p${n}`,
  data: {
    title: `Project ${n}`, summary: "One.", body: "", status: "live", colour: "blue",
    tags: [], links: [], fields: [], images: [],
  },
});

function siteWith(projects: number, links: { label: string; url: string }[] = []): PublicSite {
  return {
    settings: {},
    palettes: [],
    media: {},
    sections: [
      { type: "hero", title: "Hero", name: "N", items: [] },
      { type: "projects", title: "Selected work", items: Array.from({ length: projects }, (_, i) => project(i + 1)) },
      { type: "contact", title: "Contact me", body: "", items: [] },
      { type: "links", title: "Elsewhere", items: links.map((data, i) => ({ id: `l${i}`, data })) },
    ],
  };
}

const html = (node: React.ReactElement) => renderToStaticMarkup(node);

function projectsBlock(site: PublicSite) {
  const model = pageModel(site);
  const entry = model.sections.find((section) => section.type === "projects")!;
  return html(<SectionBlock entry={entry} site={site} model={model} />);
}

describe("the See all projects button", () => {
  it("is a button-styled link to /projects that says how many projects there are", () => {
    const block = projectsBlock(siteWith(8));
    expect(block).toContain(
      '<p class="section__more"><a class="btn btn--fill" href="/projects">See all 8 projects</a></p>',
    );
  });

  it("shows from two projects, and the count is the number /projects lists", () => {
    expect(projectsBlock(siteWith(2))).toContain("See all 2 projects");
  });

  it("is not shown for one project or none", () => {
    expect(projectsBlock(siteWith(1))).not.toContain("See all");
    expect(projectsBlock(siteWith(1))).not.toContain("section__more");
    expect(projectsBlock(siteWith(0))).not.toContain("section__more");
  });
});
