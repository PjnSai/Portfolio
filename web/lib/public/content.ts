// The published site document turned into what the public pages render:
// sections in the owner's order with anchors and numbers, projects with slugs,
// and counts taken from the published content (never typed-in numbers).

import { ADMIN_PATH, PALETTE_DIR } from "../security-headers";
import type { PublicSite, SiteMedia, SiteSection } from "../site";
import { FOOTER_PAGES } from "./footer-pages";

export type ImageSlot = { media: string | null; alt: string; caption?: string };

export type Project = {
  title: string;
  summary: string;
  body: string;
  status: "live" | "demo" | "local" | "in_progress";
  created?: string;
  category?: string;
  colour: string;
  tags: string[];
  links: { kind: string; label: string; url: string }[];
  fields: { label: string; value: string }[];
  images: ImageSlot[];
};

export type Experience = {
  organisation: string;
  role: string;
  location?: string;
  start: string;
  end?: string;
  summary: string;
  tags: string[];
};

export type Education = {
  institution: string;
  qualification: string;
  grade?: string;
  start: string;
  end?: string;
  summary: string;
};

export type SkillGroup = { name: string; skills: string[] };
export type Link = { label: string; url: string };

/** `slug` is stored by the API for a project when it is first published. */
export type Item<T> = { id: string; slug?: string; data: T };

/** A card colour from the admin, as the slot it is painted with. */
export type Accent = "primary" | "1" | "2" | "3" | "4" | "ink";

const ACCENTS: Record<string, Accent> = {
  orange: "primary",
  blue: "1",
  pink: "2",
  yellow: "3",
  olive: "4",
  ink: "ink",
};

export const accentFor = (colour: string | undefined): Accent =>
  ACCENTS[colour ?? ""] ?? "primary";

export const STATUS_LABELS: Record<string, string> = {
  live: "Live",
  demo: "Demo",
  local: "Local",
  in_progress: "In progress",
};

const TYPE_LABELS: Record<string, string> = {
  about: "About",
  projects: "Projects",
  experience: "Experience",
  education: "Education",
  skills: "Skills",
  contact: "Contact",
  links: "Links",
};

/** Where the owner shows a section: on the home page, or on a page of its own
    that the menu links to, with or without a link on the home page as well. */
export type Placement = "home" | "page" | "page_link";

/** The types that may have a page of their own (PlacedContent in the API). */
const PLACED_TYPES = new Set(["about", "experience", "education", "skills", "text", "gallery"]);

/** Anything but the two page words, on a type that has the choice, is home. */
export function placementOf(section: SiteSection): Placement {
  const value = section.placement;
  if (!PLACED_TYPES.has(section.type ?? "")) return "home";
  return value === "page" || value === "page_link" ? value : "home";
}

export type PageSection = {
  type: string;
  /** The element id and #fragment on the home page, or the name of its own page. */
  anchor: string;
  /** The menu's link: "/#anchor" on the home page, "/anchor" for its own page. */
  href: string;
  placement: Placement;
  /** Short name for the nav and the mono label, for example "Projects". */
  label: string;
  /** Two digits, counting the home page's sections from 01 after the hero.
      Empty for a section on its own page. */
  number: string;
  section: SiteSection;
};

export type ProjectEntry = Item<Project> & { slug: string };

export type PageModel = {
  name: string;
  hero?: SiteSection;
  /** The sections on the home page. */
  sections: PageSection[];
  /** The sections with a page of their own. */
  pages: PageSection[];
  /** Both, in the owner's order, as the menu lists them. */
  menu: PageSection[];
  projects: ProjectEntry[];
  contact?: PageSection;
  links: Link[];
  photo?: ImageSlot;
};

/** The links to the full project list (button, menu item, heading link) show
    from this many projects; the footer link shows from one. */
export const MORE_FROM = 2;

/** How many projects the home page's Projects section shows, in the order of the
    admin list. The rest are on /projects, which lists every project. */
export const HOME_PROJECTS = 6;

export function slugify(text: string): string {
  const slug = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return slug || "section";
}

/** One slug per title, in order; a repeat gets -2, -3 and so on. */
export function uniqueSlugs(titles: readonly string[], taken: readonly string[] = []): string[] {
  const used = new Set(taken);
  return titles.map((title) => {
    const base = slugify(title);
    let slug = base;
    for (let n = 2; used.has(slug); n += 1) slug = `${base}-${n}`;
    used.add(slug);
    return slug;
  });
}

const STORED_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Each project's address: the slug the API stored when it was first published,
 * so a rename keeps the URL. A project without a usable stored slug (a site
 * document from before slugs were stored) gets one from its title that no
 * other project has. /projects/page/ holds the list pages, so "page" is never one.
 */
export function projectSlugs(items: readonly Item<Project>[]): ProjectEntry[] {
  const taken = new Set(["page"]);
  const stored = items.map((item) => {
    const slug = typeof item.slug === "string" && STORED_SLUG.test(item.slug) ? item.slug : null;
    if (!slug || taken.has(slug)) return null;
    taken.add(slug);
    return slug;
  });
  const missing = items.filter((_, index) => stored[index] === null);
  const made = uniqueSlugs(
    missing.map((item) => item.data.title),
    [...taken],
  );
  let next = 0;
  return items.map((item, index) => ({ ...item, slug: stored[index] ?? made[next++] }));
}

export function itemsOf<T>(section: SiteSection | undefined): Item<T>[] {
  const items = section?.items;
  return Array.isArray(items) ? (items as Item<T>[]) : [];
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

// "main" and "top" are used by the skip link and the page itself.
const RESERVED = ["main", "top", "site-nav", "site-menu"];

/** The page built when no section has its own: a static export must build at
    least one page for a dynamic route. */
export const NO_PAGES = "none";

/** First path parts a section's page may not take: every other page and folder
    at the top of the site. tests/section-pages.test.ts compares it with app/ and public/. */
export const RESERVED_PAGES: readonly string[] = [
  "projects",
  ADMIN_PATH.slice(1),
  PALETTE_DIR,
  "404",
  "index",
  NO_PAGES,
  ...FOOTER_PAGES.map((page) => page.route.slice(1)),
];

export function pageModel(site: PublicSite): PageModel {
  const hero = site.sections.find((section) => section.type === "hero");
  const rest = site.sections.filter((section) => section !== hero);
  // With a contact section, the links are shown inside it rather than on their own.
  const hasContact = rest.some((section) => section.type === "contact");
  const shown = rest.filter((section) => !(hasContact && section.type === "links"));
  const taken = [...RESERVED];
  let count = 0;
  const menu = shown.map((section): PageSection => {
    const type = section.type ?? "text";
    const placement = placementOf(section);
    const home = placement === "home";
    const [anchor] = uniqueSlugs(
      [TYPE_LABELS[type] ? type : section.title],
      home ? taken : [...taken, ...RESERVED_PAGES],
    );
    taken.push(anchor);
    if (home) count += 1;
    return {
      type,
      anchor,
      href: home ? `/#${anchor}` : `/${anchor}`,
      placement,
      label: TYPE_LABELS[type] ?? section.title,
      number: home ? String(count).padStart(2, "0") : "",
      section,
    };
  });
  const sections = menu.filter((entry) => entry.placement === "home");

  const projectItems = rest
    .filter((section) => section.type === "projects")
    .flatMap((section) => itemsOf<Project>(section));
  const projects = projectSlugs(projectItems);

  const about = rest.find((section) => section.type === "about");
  const photo = about?.photo as ImageSlot | null | undefined;

  return {
    name: text(hero?.name) || text(site.settings.title) || "Portfolio",
    hero,
    sections,
    pages: menu.filter((entry) => entry.placement !== "home"),
    menu,
    projects,
    contact: sections.find((entry) => entry.type === "contact"),
    links: rest
      .filter((section) => section.type === "links")
      .flatMap((section) => itemsOf<Link>(section).map((item) => item.data)),
    photo: photo ?? undefined,
  };
}

export type Stat = { value: number; label: string };

/** Counts of what is published, for the stat tiles. Zero counts are left out. */
export function statsFor(site: PublicSite, model: PageModel): Stat[] {
  const count = (type: string) =>
    site.sections
      .filter((section) => section.type === type)
      .reduce((total, section) => total + itemsOf(section).length, 0);
  const skills = site.sections
    .filter((section) => section.type === "skills")
    .flatMap((section) => itemsOf<SkillGroup>(section))
    .reduce((total, group) => total + group.data.skills.length, 0);
  const stats: Stat[] = [
    { value: model.projects.length, label: model.projects.length === 1 ? "Project" : "Projects" },
    { value: count("experience"), label: count("experience") === 1 ? "Role" : "Roles" },
    {
      value: count("education"),
      label: count("education") === 1 ? "Qualification" : "Qualifications",
    },
    { value: skills, label: skills === 1 ? "Skill" : "Skills" },
  ];
  return stats.filter((stat) => stat.value > 0);
}

/** "2024-09" as "Sep 2024"; an empty end means the entry is current. */
export function monthLabel(value: string | undefined): string {
  const match = /^(\d{4})-(\d{2})$/.exec(value ?? "");
  if (!match) return "";
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${names[Number(match[2]) - 1]} ${match[1]}`;
}

export function dateRange(start: string, end: string | undefined): string {
  return `${monthLabel(start)} to ${end ? monthLabel(end) : "now"}`;
}

export function mediaFor(site: PublicSite, slot: ImageSlot | undefined): SiteMedia | undefined {
  return slot?.media ? site.media[slot.media] : undefined;
}
