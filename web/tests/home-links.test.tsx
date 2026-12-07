import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Hero, SectionBlock } from "@/components/public/Sections";
import { SiteChrome } from "@/components/public/SiteChrome";
import { Footer, SectionPager, SiteNav } from "@/components/public/SiteNav";
import { pageModel } from "@/lib/public/content";
import { profileLinks } from "@/lib/public/profile-links";
import type { PublicSite } from "@/lib/site";

// Links to the full project list and to the owner's profiles (design pass 13).

const project = (n: number) => ({
  id: `p${n}`,
  data: {
    title: `Project ${n}`, summary: "One.", body: "", status: "live", colour: "blue",
    tags: [], links: [], fields: [], images: [],
  },
});

function siteWith(
  projects: number,
  links: { label: string; url: string }[] = [],
  settings: Record<string, unknown> = {},
): PublicSite {
  return {
    settings,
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

describe("the View all link on the Projects heading", () => {
  const TAIL = '<span>View all</span><span class="visually-hidden"> projects</span></a>';
  const LINK = `<a class="section-header__more" href="/projects"><span aria-hidden="true">·</span>${TAIL}`;
  const BARE = `<a class="section-header__more" href="/projects">${TAIL}`;

  it("follows the heading in the page, so the heading is met first, and is named View all projects", () => {
    const block = projectsBlock(siteWith(3));
    expect(block).toContain('<header class="section-header section-header--more">');
    expect(block).toContain(`</h2>${LINK}</header>`);
    expect(block.indexOf("01 / Projects")).toBeLessThan(block.indexOf("</h2>"));
  });

  it("is not there for one project, or on another section", () => {
    expect(projectsBlock(siteWith(1))).not.toContain("section-header__more");
    expect(projectsBlock(siteWith(1))).toContain('<header class="section-header">');
    const site = siteWith(3);
    const model = pageModel(site);
    const contact = model.sections.find((section) => section.type === "contact")!;
    expect(html(<SectionBlock entry={contact} site={site} model={model} />)).not.toContain("section-header__more");
  });

  it("stays when the label is switched off, without the dot and without a label", () => {
    const block = projectsBlock(siteWith(3, [], { section_label: "none" }));
    expect(block).toContain(BARE);
    expect(block).not.toContain("·");
    expect(block).not.toContain('class="label"');
  });
});

describe("the Home item in the pager", () => {
  const sections = pageModel(siteWith(3)).sections;
  const pager = html(<SectionPager sections={sections} />);

  it("is the first item: the top of the page, numbered 00, named Go to Home", () => {
    const first = pager.match(/<ol><li>(.*?)<\/li>/)![1];
    expect(first).toBe(
      '<a href="#top" data-nav-link="true"><span class="pager__num" aria-hidden="true">00</span>' +
        '<span class="pager__label"><span class="visually-hidden">Go to </span>Home</span></a>',
    );
  });

  it("is one more link than there are sections, and none is called Back to top", () => {
    expect(pager.match(/<a /g)).toHaveLength(sections.length + 1);
    expect(pager).not.toMatch(/>Back to top</);
  });

  it("is not shown when there are no sections", () => {
    expect(html(<SectionPager sections={[]} />)).toBe("");
  });
});

describe("the owner's links in the hero and the footer", () => {
  const six = [
    { label: "GitHub", url: "https://github.com/PjnSai" },
    { label: "LinkedIn", url: "https://www.linkedin.com/in/pujanshahi/" },
    { label: "Plain http", url: "http://example.com/a" },
    { label: "Script", url: "javascript:alert(1)" },
    { label: "Third", url: "https://example.com/3" },
    { label: "Fourth", url: "https://example.com/4" },
    { label: "Fifth", url: "https://example.com/5" },
    { label: "Sixth", url: "https://example.com/6" },
  ];

  it("profileLinks keeps https only, in the owner's order, at most four", () => {
    expect(profileLinks(six).map((link) => link.label)).toEqual(["GitHub", "LinkedIn", "Third", "Fourth"]);
    expect(profileLinks(six, 2)).toHaveLength(2);
    expect(profileLinks([])).toEqual([]);
    expect(profileLinks([{ label: "x", url: "https://user:pw@example.com/" }])).toEqual([]);
  });

  const heroOf = (site: PublicSite) => {
    const model = pageModel(site);
    return html(<Hero site={site} model={model} />);
  };

  it("the hero lists them in a labelled list after the other hero content", () => {
    const hero = heroOf(siteWith(3, six));
    const list = hero.match(/<ul class="hero__links" aria-label="Profiles">(.*?)<\/ul>/)![1];
    const labels = [...list.matchAll(/<a href="([^"]+)" rel="noopener noreferrer me">([^<]+)<\/a>/g)];
    expect(labels.map((m) => m[2])).toEqual(["GitHub", "LinkedIn", "Third", "Fourth"]);
    expect(labels[0][1]).toBe("https://github.com/PjnSai");
    expect(hero.indexOf("hero__links")).toBeGreaterThan(hero.indexOf("hero__name"));
    expect(hero.indexOf("hero__links")).toBeGreaterThan(hero.indexOf("hero__actions"));
  });

  it("the hero has no list when there are no links", () => {
    expect(heroOf(siteWith(3))).not.toContain("hero__links");
  });

  it("the footer lists them in a nav of their own, and the Footer nav is unchanged", () => {
    const links = profileLinks(six);
    const footer = html(<Footer name="N" hasProjects profiles={links} />);
    expect(footer).toContain('<nav aria-label="Profiles">');
    expect(footer.match(/<nav aria-label="Profiles">.*?<\/nav>/)![0].match(/<a /g)).toHaveLength(4);
    const own = footer.match(/<nav aria-label="Footer">.*?<\/nav>/)![0];
    expect(own).not.toContain("GitHub");
    expect(html(<Footer name="N" hasProjects />)).not.toContain("Profiles");
  });

  it("every page's chrome shows them in the footer", () => {
    const chrome = html(<SiteChrome site={siteWith(3, six)}>x</SiteChrome>);
    const footer = chrome.slice(chrome.indexOf("<footer"));
    expect(footer.match(/<nav aria-label="Profiles">.*?<\/nav>/)![0].match(/<a /g)).toHaveLength(4);
    expect(html(<SiteChrome site={siteWith(3)}>x</SiteChrome>)).not.toContain('aria-label="Profiles"');
  });

  it("the contact area still shows every https link", () => {
    const site = siteWith(3, six);
    const model = pageModel(site);
    const contact = model.sections.find((section) => section.type === "contact")!;
    const block = html(<SectionBlock entry={contact} site={site} model={model} />);
    expect(block.match(/btn btn--outline/g)).toHaveLength(6);
  });
});
