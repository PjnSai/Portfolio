import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MoreLinks, SectionPage } from "@/components/public/Sections";
import { SiteChrome } from "@/components/public/SiteChrome";
import { NO_PAGES, pageModel, RESERVED_PAGES } from "@/lib/public/content";
import { sectionMetadata } from "@/lib/public/meta";
import { markPage } from "@/lib/public/site-nav";
import type { PublicSite, SiteSection } from "@/lib/site";

const load = vi.hoisted(() => vi.fn());
vi.mock("@/lib/site", async (original) => ({ ...(await original<object>()), loadSite: load }));

const site = (...sections: SiteSection[]): PublicSite => ({
  settings: {},
  palettes: [],
  media: { m1: { width: 480, height: 600, sources: [{ width: 480, height: 600, url: "/api/v1/media/a-480.webp" }] } },
  sections: [{ type: "hero", title: "Hero", name: "Test Name", role: "Role", body: "Hello." }, ...sections],
});

const about = (extra = {}) => ({
  type: "about", title: "Who I am", body: "ABOUTBODY", photo: { media: "m1", alt: "PORTRAITALT" }, items: [], ...extra,
});
const experience = (extra = {}) => ({
  type: "experience",
  title: "WORKTITLE",
  body: "",
  items: [{ id: "e1", data: {
    organisation: "ORGNAME", role: "ROLENAME", start: "2024-01", summary: "# DUTIES\n\nROLETEXT", tags: ["ROLETAG"],
  } }],
  ...extra,
});
const skills = (extra = {}) => ({
  type: "skills", title: "TOOLTITLE", items: [{ id: "s1", data: { name: "GROUPNAME", skills: ["Python"] } }], ...extra,
});
const words = (title: string, extra = {}) => ({ type: "text", title, body: `Body of ${title}.`, items: [], ...extra });
const contact = { type: "contact", title: "Contact me", body: "", items: [] };

const own = { placement: "page" };
const linked = { placement: "page_link" };

const home = async (of: PublicSite) => {
  load.mockResolvedValue(of);
  const { default: Home } = await import("@/app/(site)/page");
  return renderToStaticMarkup(await Home());
};
const chrome = (of: PublicSite) => renderToStaticMarkup(<SiteChrome site={of}>x</SiteChrome>);
const page = async (of: PublicSite, name: string) => {
  load.mockResolvedValue(of);
  const { default: OwnPage } = await import("@/app/(site)/[section]/page");
  const props = { params: Promise.resolve({ section: name }), searchParams: Promise.resolve({}) };
  return renderToStaticMarkup(await OwnPage(props));
};
const route = async () => import("@/app/(site)/[section]/page");

beforeEach(() => load.mockReset());

describe("the split in pageModel", () => {
  it("numbers the home sections with no gaps and keeps the owner's order in the menu", () => {
    const model = pageModel(site(about(), experience(own), skills(), words("Notes", linked), contact));
    expect(model.sections.map((s) => [s.number, s.anchor])).toEqual([["01", "about"], ["02", "skills"], ["03", "contact"]]);
    expect(model.pages.map((s) => [s.number, s.href])).toEqual([["", "/experience"], ["", "/notes"]]);
    expect(model.menu.map((s) => s.href)).toEqual(["/#about", "/experience", "/#skills", "/notes", "/#contact"]);
  });

  it.each([undefined, null, "", "home", "Page", "elsewhere", 1, true, ["page"]])("reads %j as home", (placement) => {
    const model = pageModel(site(experience({ placement })));
    expect(model.pages).toEqual([]);
    expect(model.sections.map((s) => s.href)).toEqual(["/#experience"]);
  });

  it("ignores the choice on the types that do not have it", () => {
    const model = pageModel(
      site({ type: "projects", title: "Work", items: [], ...own }, { type: "links", title: "Links", items: [], ...own }, { ...contact, ...own }),
    );
    expect(model.pages).toEqual([]);
    expect(model.contact?.href).toBe("/#contact");
  });

  it("gives two sections of one type an address each", () => {
    const model = pageModel(site(experience(own), experience(linked)));
    expect(model.pages.map((s) => s.href)).toEqual(["/experience", "/experience-2"]);
  });

  it("never uses one name for a home section and a page", () => {
    const model = pageModel(site(experience(), experience(own), words("Experience", own)));
    expect(model.menu.map((s) => s.href)).toEqual(["/#experience", "/experience-2", "/experience-3"]);
  });
});

describe("reserved addresses", () => {
  it.each([
    ["Projects", "/projects-2"],
    ["Security", "/security-2"],
    ["Desk", "/desk-2"],
    ["Index", "/index-2"],
    ["404", "/404-2"],
    ["None", "/none-2"],
    ["How this site is built", "/how-this-site-is-built-2"],
  ])("a text section titled %j does not take the real page", (title, href) => {
    expect(pageModel(site(words(title, own))).pages[0].href).toBe(href);
  });

  it("leaves the anchors of home sections as they were", () => {
    expect(pageModel(site(words("Security"))).sections[0].href).toBe("/#security");
  });

  it("covers every page and folder at the top of the site", () => {
    const root = resolve(__dirname, "..");
    const folders = (dir: string) =>
      readdirSync(resolve(root, dir), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    // A route group adds nothing to the address, so its folders are at the top too.
    const top = folders("app").flatMap((name) => (name.startsWith("(") ? folders(`app/${name}`) : [name]));
    const fixed = top.filter((name) => !name.startsWith("["));
    expect(fixed).toEqual(expect.arrayContaining(["projects", "desk", "privacy", "security"]));
    const files = existsSync(resolve(root, "public")) ? folders("public") : [];
    for (const name of [...fixed, ...files, "404", "index", NO_PAGES]) expect(RESERVED_PAGES, name).toContain(name);
    // One dynamic route at the top: another could take a section's address.
    expect(top.filter((name) => name.startsWith("["))).toEqual(["[section]"]);
  });
});

describe("the home page", () => {
  it("has none of a moved section's text, and no side tab for it", async () => {
    const all = [about(), experience(own), contact];
    const out = await home(site(...all));
    for (const gone of ["WORKTITLE", "ORGNAME", "ROLENAME", "ROLETEXT", "DUTIES", "ROLETAG", "experience"]) {
      expect(out, gone).not.toContain(gone);
    }
    expect(out).toContain("02 / Contact");
    const stays = await home(site(about(), experience(), contact));
    expect(stays).toContain("ROLETEXT");
  });

  it("links only to the sections that ask for it, in one row above Contact", async () => {
    const out = await home(site(experience(linked), skills(own), words("My notes", linked), contact));
    const row = /<nav class="more-links".*?<\/nav>/.exec(out)?.[0] ?? "";
    expect(row).toContain('<a href="/experience">See my experience</a>');
    expect(row).toContain('<a href="/my-notes">My notes</a>');
    expect(row).not.toContain("/skills");
    expect(row).not.toContain("data-section");
    expect(out).toContain(`${row}<section id="contact"`);
    expect(out.match(/more-links/g)).toHaveLength(1);
  });

  it("puts the row last without a Contact section, and leaves it out when nothing asks", async () => {
    const last = await home(site(experience(linked), words("Notes")));
    expect(last.indexOf("more-links")).toBeGreaterThan(last.indexOf('id="notes"'));
    expect(await home(site(experience(own), contact))).not.toContain("more-links");
    expect(await home(site(experience(), contact))).not.toContain("more-links");
  });

  it("has the row's words for each type", () => {
    const model = pageModel(
      site(
        about(linked), experience(linked), { ...experience(linked), type: "education" }, skills(linked),
        { type: "gallery", title: "Pictures", items: [], ...linked }, words("Notes", linked),
      ),
    );
    const out = renderToStaticMarkup(<MoreLinks pages={model.pages} />);
    expect([...out.matchAll(/">([^<]+)<\/a>/g)].map((m) => m[1])).toEqual([
      "More about me", "See my experience", "See my education", "See my skills", "See the gallery", "Notes",
    ]);
  });

  it("keeps the photo in the hero and moves the stat tiles with About", async () => {
    const moved = site(about(own), skills(own));
    const out = await home(moved);
    expect(out).toContain("PORTRAITALT");
    expect(out).not.toContain("ABOUTBODY");
    expect(out).not.toContain('class="tiles"');
    expect(out).toContain('class="strip"');
    expect(await page(moved, "about")).toContain('class="tiles"');
  });
});

describe("the menu", () => {
  const nav = chrome(site(about(), experience(own), contact));

  it("links to the page with no number, and to home sections as before", () => {
    expect(nav).toContain('<a href="/experience" data-nav-page="true">Experience</a>');
    expect(nav).toContain('<a href="/#about" data-nav-link="true"><span class="nav__num" aria-hidden="true">01</span>About</a>');
    expect(nav).toContain('aria-hidden="true">02</span>Contact');
  });

  it("is marked after hydration, not in the page", () => {
    expect(nav).not.toContain('aria-current="page"');
  });

  it.each([
    ["/experience", ["/experience"]],
    ["/experience/", ["/experience"]],
    ["/", []],
    ["/experience-2", []],
  ])("on %s marks %j as the current page", (path, expected) => {
    const marked: string[] = [];
    const link = (pathname: string) => ({
      pathname,
      setAttribute: (name: string, value: string) => void marked.push(`${name}=${value} ${pathname}`),
    });
    markPage([link("/experience"), link("/notes")], path);
    expect(marked).toEqual(expected.map((p) => `aria-current=page ${p}`));
  });
});

describe("a section's own page", () => {
  const headings = (out: string) => [...out.matchAll(/<h([1-6])/g)].map((m) => Number(m[1]));

  it("has one h1, no skipped level and a link home", async () => {
    const out = await page(site(experience({ ...own, body: "# Intro" })), "experience");
    expect(out).toContain('<h1 tabindex="-1">WORKTITLE</h1>');
    expect(headings(out)).toEqual([1, 2, 2, 3]);
    expect(out).toContain('<a href="/">Home</a>');
  });

  it.each([about(own), skills(own), words("Notes", own)])("renders the $type section one level up", (section) => {
    const s = site(section);
    const model = pageModel(s);
    const levels = headings(renderToStaticMarkup(<SectionPage entry={model.pages[0]} site={s} model={model} />));
    expect(levels.filter((level) => level === 1)).toHaveLength(1);
    expect(levels).not.toContain(3);
  });

  it("keeps h3 entries under the h2 on the home page", async () => {
    expect(await home(site(experience()))).toContain("<h3>ROLENAME</h3>");
  });

  it("builds one page per moved section, or a placeholder kept out of search", async () => {
    const { generateMetadata, generateStaticParams, dynamicParams } = await route();
    expect(dynamicParams).toBe(false);
    load.mockResolvedValue(site(experience(own), words("Notes", linked), contact));
    expect(await generateStaticParams()).toEqual([{ section: "experience" }, { section: "notes" }]);
    load.mockResolvedValue(site(experience()));
    expect(await generateStaticParams()).toEqual([{ section: NO_PAGES }]);
    const params = Promise.resolve({ section: NO_PAGES });
    const metadata = await generateMetadata({ params, searchParams: Promise.resolve({}) });
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.alternates).toBeUndefined();
    expect(await page(site(experience()), NO_PAGES)).toContain("No section has a page of its own.");
  });

  it("has its title, description and canonical", () => {
    const [bare, written] = pageModel(site(experience(own), words("Notes", own))).pages;
    const model = pageModel(site());
    expect(sectionMetadata(model, bare)).toMatchObject({
      title: { absolute: "WORKTITLE | Test Name" },
      description: "WORKTITLE, from the portfolio of Test Name.",
      alternates: { canonical: "http://localhost:3000/experience" },
    });
    expect(sectionMetadata(model, written).description).toBe("Body of Notes.");
  });

  it("is in the sitemap, and the placeholder is not", async () => {
    const { default: sitemap } = await import("@/app/sitemap");
    load.mockResolvedValue(site(experience(own), contact));
    expect((await sitemap()).map((e) => e.url)).toContain("http://localhost:3000/experience");
    load.mockResolvedValue(site(experience(), contact));
    const urls = (await sitemap()).map((e) => e.url);
    expect(urls).not.toContain("http://localhost:3000/experience");
    expect(urls).not.toContain(`http://localhost:3000/${NO_PAGES}`);
  });
});

it("the nav code that marks the page stays out of the first load", () => {
  const source = readFileSync(resolve(__dirname, "../components/public/NavEnhancer.tsx"), "utf8");
  expect(source).not.toContain("markPage");
});
