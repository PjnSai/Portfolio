import {
  HOME_PROJECTS,
  MORE_FROM,
  dateRange,
  itemsOf,
  mediaFor,
  statsFor,
  type Education,
  type Experience,
  type ImageSlot,
  type Link,
  type PageModel,
  type PageSection,
  type SkillGroup,
} from "@/lib/public/content";
import { API_ORIGIN } from "@/lib/api-base";
import { Markdown, safeHref } from "@/lib/markdown";
import type { CvStatus } from "@/lib/public/cv-status";
import { SITE_KEY } from "@/lib/public/turnstile-key";
import { lookFrom } from "@/lib/public/look";
import { profileLinks } from "@/lib/public/profile-links";
import type { PublicSite, SiteSection } from "@/lib/site";
import { Button, Picture, Placeholder, SectionHeader, StatTiles, Tags } from "./bits";
import { ContactBlock } from "./ContactBlock";
import { Showcase } from "./Showcase";

const text = (value: unknown) => (typeof value === "string" ? value : "");

export function Hero({ site, model, cv = null }: { site: PublicSite; model: PageModel; cv?: CvStatus | null }) {
  const hero = model.hero;
  const role = text(hero?.role);
  const body = text(hero?.body);
  const availability = text(hero?.availability);
  const projects = model.sections.find((entry) => entry.type === "projects");
  const profiles = profileLinks(model.links);
  // The button needs the build's read of the API to say the CV can be viewed
  // and Turnstile to check a visitor, so a build without either has none.
  const preview = cv?.canView === true && API_ORIGIN !== "" && SITE_KEY !== "";
  return (
    <section className="hero" aria-labelledby="hero-name">
      <div className="hero__inner wrap">
        <div className="hero__text">
          <h1 id="hero-name" className="hero__name" tabIndex={-1}>
            {model.name}
          </h1>
          <p className="hero__role">{role || "TODO: role title"}</p>
          {body ? <Markdown source={body} headingLevel={2} /> : <Placeholder>TODO: short summary</Placeholder>}
          {projects || model.contact || preview ? (
            <p className="hero__actions">
              {projects ? <Button href={`#${projects.anchor}`}>See projects</Button> : null}
              {model.contact ? (
                <Button href={`#${model.contact.anchor}`} variant="outline">
                  Get in touch
                </Button>
              ) : null}
              {preview ? (
                <button
                  type="button"
                  className="hero__cv"
                  data-cv-preview
                  data-cv-block
                  aria-describedby="cv-preview-note"
                >
                  Preview CV
                </button>
              ) : null}
            </p>
          ) : null}
          {preview ? (
            <>
              <p id="cv-preview-note" className="hero__cv-note" role="status" aria-live="polite" data-cv-note />
              <div data-cv-check />
            </>
          ) : null}
          {availability ? <p className="hero__availability">{availability}</p> : null}
          {profiles.length > 0 ? (
            <ul className="hero__links" aria-label="Profiles">
              {profiles.map((link, index) => (
                <li key={index}>
                  <a href={link.url} rel="noopener noreferrer me">
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <div className="portrait">
          <div className="portrait__frame">
            <Picture
              slot={model.photo}
              media={mediaFor(site, model.photo)}
              sizes="(min-width: 760px) 40vw, 100vw"
              placeholder="TODO: portrait"
              eager
            />
          </div>
        </div>
      </div>
    </section>
  );
}

/** Every skill in one band under the hero. A static wrapping list without
    JavaScript; lib/public/marquee.ts makes it move, with a pause button. */
export function SkillsStrip({ site }: { site: PublicSite }) {
  const skills = site.sections
    .filter((section) => section.type === "skills")
    .flatMap((section) => itemsOf<SkillGroup>(section))
    .flatMap((group) => group.data.skills);
  if (skills.length === 0) return null;
  return (
    <section className="strip" aria-label="Skills strip" data-marquee>
      <button type="button" className="strip__toggle" data-marquee-toggle hidden>
        <span data-marquee-word>Pause</span>
        <span className="visually-hidden"> the skills strip</span>
      </button>
      <div className="strip__view">
        <div className="strip__track" data-marquee-track>
          <ul className="strip__list" aria-label="Skills">
            {skills.map((skill, index) => (
              <li key={`${skill}-${index}`}>{skill}</li>
            ))}
          </ul>
        </div>
      </div>
      <p className="visually-hidden" aria-live="polite" data-marquee-status />
    </section>
  );
}

const EMPTY: Record<string, string> = {
  projects: "TODO: add the first project.",
  experience: "TODO: add work experience.",
  education: "TODO: add education.",
  skills: "TODO: add skill groups.",
  links: "TODO: add professional links.",
  gallery: "TODO: add images.",
};

function Empty({ type }: { type: string }) {
  return <Placeholder>{EMPTY[type] ?? "TODO: add content."}</Placeholder>;
}

/** `level` is the heading level just below the section's title: 3 on the home
    page, where the title is an h2, and 2 on the section's own page. */
type Level = 2 | 3;

function Body({ section, level = 3 }: { section: SiteSection; level?: Level }) {
  const body = text(section.body);
  return body ? <Markdown source={body} headingLevel={level} /> : null;
}

function LinkList({ links: all }: { links: readonly Link[] }) {
  const links = all.filter((link) => safeHref(link.url)?.startsWith("https:"));
  if (links.length === 0) return <Empty type="links" />;
  return (
    <ul className="link-list">
      {links.map((link, index) => (
        <li key={index}>
          <a className="btn btn--outline" href={link.url} rel="noopener noreferrer me">
            {link.label}
          </a>
        </li>
      ))}
    </ul>
  );
}

type TimelineEntry = { title: string; place: string; when: string; extra?: string; summary: string; tags?: string[] };

function Timeline({ entries, level }: { entries: TimelineEntry[]; level: Level }) {
  const Heading = `h${level}` as const;
  return (
    <ol className="timeline">
      {entries.map((entry, index) => (
        <li key={index} className="timeline__entry">
          <p className="timeline__when">{entry.when}</p>
          <div className="timeline__body">
            <Heading>{entry.title}</Heading>
            <p className="timeline__place">
              {entry.place}
              {entry.extra ? ` · ${entry.extra}` : ""}
            </p>
            {entry.summary ? <Markdown source={entry.summary} headingLevel={level + 1} /> : null}
            {entry.tags ? <Tags tags={entry.tags} label={`Tags, ${entry.title}`} /> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

type BlockProps = {
  entry: PageSection;
  site: PublicSite;
  model: PageModel;
  /** The CV status as the build read it, for the contact form's CV option. */
  cv?: CvStatus | null;
};

function Content({ entry, site, model, cv = null, level = 3 }: BlockProps & { level?: Level }) {
  const { section } = entry;
  const Heading = `h${level}` as const;
  switch (entry.type) {
    case "about":
      return (
        <div className="about">
          <div>
            {text(section.body) ? <Body section={section} level={level} /> : <Placeholder>TODO: about me</Placeholder>}
            {text(section.location) ? (
              <p className="about__location">Based in {text(section.location)}</p>
            ) : null}
          </div>
          {lookFrom(site.settings).show_stat_tiles ? <StatTiles stats={statsFor(site, model)} /> : null}
        </div>
      );
    case "projects": {
      const items = itemsOf(section).map((item) => item.id);
      const projects = model.projects
        .filter((project) => items.includes(project.id))
        .slice(0, HOME_PROJECTS);
      return (
        <>
          <Body section={section} />
          {projects.length === 0 ? (
            <Empty type="projects" />
          ) : (
            <Showcase projects={projects} site={site} />
          )}
          {model.projects.length >= MORE_FROM ? (
            <p className="section__more">
              <Button href="/projects">{`See all ${model.projects.length} projects`}</Button>
            </p>
          ) : null}
        </>
      );
    }
    case "experience": {
      const items = itemsOf<Experience>(section);
      return (
        <>
          <Body section={section} level={level} />
          {items.length === 0 ? (
            <Empty type="experience" />
          ) : (
            <Timeline
              level={level}
              entries={items.map(({ data }) => ({
                title: data.role,
                place: data.organisation,
                extra: data.location,
                when: dateRange(data.start, data.end),
                summary: data.summary,
                tags: data.tags,
              }))}
            />
          )}
        </>
      );
    }
    case "education": {
      const items = itemsOf<Education>(section);
      return (
        <>
          <Body section={section} level={level} />
          {items.length === 0 ? (
            <Empty type="education" />
          ) : (
            <Timeline
              level={level}
              entries={items.map(({ data }) => ({
                title: data.qualification,
                place: data.institution,
                extra: data.grade,
                when: dateRange(data.start, data.end),
                summary: data.summary,
              }))}
            />
          )}
        </>
      );
    }
    case "skills": {
      const groups = itemsOf<SkillGroup>(section);
      return (
        <>
          <Body section={section} level={level} />
          {groups.length === 0 ? (
            <Empty type="skills" />
          ) : (
            <div className="skill-groups">
              {groups.map(({ data }, index) => (
                <div key={index} className="skill-group">
                  <Heading>{data.name}</Heading>
                  <Tags tags={data.skills} label={data.name} />
                </div>
              ))}
            </div>
          )}
        </>
      );
    }
    case "contact":
      return (
        <>
          <Body section={section} />
          <ContactBlock site={site} cv={cv} />
          <LinkList links={model.links} />
        </>
      );
    case "links":
      return <LinkList links={itemsOf<Link>(section).map((item) => item.data)} />;
    case "gallery": {
      const images = itemsOf<ImageSlot>(section);
      return images.length === 0 ? (
        <Empty type="gallery" />
      ) : (
        <ul className="gallery">
          {images.map(({ data }, index) => (
            <li key={index}>
              <figure>
                <Picture
                  slot={data}
                  media={mediaFor(site, data)}
                  sizes="(min-width: 760px) 50vw, 100vw"
                  placeholder="TODO: image"
                />
                {data.caption ? <figcaption>{data.caption}</figcaption> : null}
              </figure>
            </li>
          ))}
        </ul>
      );
    }
    default:
      return text(section.body) ? <Body section={section} level={level} /> : <Empty type="text" />;
  }
}

/** A section on a page of its own, laid out as the project list is. */
export function SectionPage({ entry, site, model }: Omit<BlockProps, "cv">) {
  return (
    <div className="wrap page section-page">
      <header className="page__header">
        <p className="label">
          <a href="/">Home</a> / {entry.label}
        </p>
        <h1 tabIndex={-1}>{entry.section.title}</h1>
      </header>
      <Content entry={entry} site={site} model={model} level={2} />
    </div>
  );
}

const MORE_WORDS: Record<string, string> = {
  about: "More about me",
  experience: "See my experience",
  education: "See my education",
  skills: "See my skills",
  gallery: "See the gallery",
};

/** The home page's row of links to the sections that ask for one. */
export function MoreLinks({ pages }: { pages: readonly PageSection[] }) {
  const linked = pages.filter((entry) => entry.placement === "page_link");
  if (linked.length === 0) return null;
  return (
    <nav className="more-links" aria-label="More pages">
      <ul className="wrap">
        {linked.map((entry) => (
          <li key={entry.anchor}>
            <a href={entry.href}>{MORE_WORDS[entry.type] ?? entry.section.title}</a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function SectionBlock({ entry, site, model, cv = null }: BlockProps) {
  return (
    <section
      id={entry.anchor}
      className={`section section--${entry.type}`}
      aria-labelledby={`${entry.anchor}-title`}
      data-section
    >
      <div className="wrap">
        <SectionHeader
          number={entry.number}
          label={entry.label}
          title={entry.section.title}
          id={`${entry.anchor}-title`}
          labelStyle={lookFrom(site.settings).section_label}
          more={
            entry.type === "projects" && model.projects.length >= MORE_FROM
              ? { href: "/projects", text: "View all", hiddenText: " projects" }
              : undefined
          }
        />
        <Content entry={entry} site={site} model={model} cv={cv} />
      </div>
    </section>
  );
}
