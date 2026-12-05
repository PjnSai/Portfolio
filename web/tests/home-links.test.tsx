import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SectionBlock } from "@/components/public/Sections";
import { SiteChrome } from "@/components/public/SiteChrome";
import { SiteNav } from "@/components/public/SiteNav";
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

describe("All projects in the Menu", () => {
  const nav = (allProjects?: boolean) =>
    html(<SiteNav name="N" sections={pageModel(siteWith(3)).sections} contact="contact" allProjects={allProjects} />);

  it("is the last item of the menu list, a plain link that is not a section marker", () => {
    const list = nav(true).match(/<ul class="nav__links" id="site-menu">(.*?)<\/ul>/)![1];
    expect(list.endsWith('<li class="nav__more"><a href="/projects">All projects</a></li>')).toBe(true);
    expect(list.match(/data-nav-link/g)).toHaveLength(pageModel(siteWith(3)).sections.length);
  });

  it("is left out unless asked for", () => {
    expect(nav()).not.toContain("All projects");
    expect(nav(false)).not.toContain("nav__more");
  });

  it("is on every page from two projects, and on none below that", () => {
    const chrome = (site: PublicSite) => html(<SiteChrome site={site}>x</SiteChrome>);
    expect(chrome(siteWith(2))).toContain("nav__more");
    expect(chrome(siteWith(1))).not.toContain("nav__more");
    // The footer link stays from one project.
    expect(chrome(siteWith(1))).toContain('<li><a href="/projects">All projects</a></li>');
  });
});
