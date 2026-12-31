import { DisplayMenu, type PaletteOption } from "@/components/public/DisplayMenu";
import type { Link, PageSection } from "@/lib/public/content";
import { FOOTER_PAGES } from "@/lib/public/footer-pages";

type Props = {
  name: string;
  sections: readonly PageSection[];
  contact?: string;
  palettes?: readonly PaletteOption[];
  /** Adds All projects after the sections (the page that lists every project). */
  allProjects?: boolean;
  /** Not used: the Theme menu reads the palette in use from <html> when it is built. */
  defaultId?: string;
};

// Links are real fragments on the home page ("/#projects"), or the address of a
// section's own page ("/experience"), so they work with no JavaScript, from any
// page, and from a shared URL. NavEnhancer adds the burger menu and the
// current-section or current-page marker when JavaScript runs. The Get in touch
// link and the Theme control sit inside the nav so that, under 1280 px, they
// move into the open menu panel (the CSS places them) instead of being repeated.
export function SiteNav({ name, sections, contact, palettes = [], allProjects = false }: Props) {
  return (
    <header className="nav" data-nav>
      <div className="nav__inner wrap">
        <a className="nav__name" href="/">
          {name}
        </a>
        <nav className="nav__menu" aria-label="Main">
          <button
            type="button"
            className="nav__burger"
            aria-expanded="false"
            aria-controls="site-menu"
            data-burger
          >
            Menu
          </button>
          <ul className="nav__links" id="site-menu">
            {sections.map((entry) => (
              <li key={entry.anchor}>
                {entry.placement === "home" ? (
                  <a href={entry.href} data-nav-link>
                    <span className="nav__num" aria-hidden="true">
                      {entry.number}
                    </span>
                    {entry.label}
                  </a>
                ) : (
                  <a href={entry.href} data-nav-page>
                    {entry.label}
                  </a>
                )}
              </li>
            ))}
            {allProjects ? (
              <li className="nav__more">
                <a href="/projects">All projects</a>
              </li>
            ) : null}
          </ul>
          {contact ? (
            <a className="btn btn--fill nav__cta" href={`/#${contact}`}>
              Get in touch
            </a>
          ) : null}
          <DisplayMenu palettes={palettes} />
        </nav>
      </div>
    </header>
  );
}

/** The numbered pager on the right edge: a dot rail under 1000 px, a panel
    above. The Next section button is shown by NavEnhancer; without
    JavaScript the links and the footer's Back to top still work. */
export function SectionPager({ sections }: { sections: readonly PageSection[] }) {
  if (sections.length === 0) return null;
  return (
    <nav className="pager" aria-label="Sections">
      <ol>
        {/* Home is the top of this page. It is current above the first section. */}
        <li>
          <a href="#top" data-nav-link>
            <span className="pager__num" aria-hidden="true">
              00
            </span>
            <span className="pager__label">
              <span className="visually-hidden">Go to </span>
              Home
            </span>
          </a>
        </li>
        {sections.map((entry) => (
          <li key={entry.anchor}>
            <a href={`/#${entry.anchor}`} data-nav-link>
              <span className="pager__num" aria-hidden="true">
                {entry.number}
              </span>
              <span className="pager__label">
                <span className="visually-hidden">Go to </span>
                {entry.label}
              </span>
            </a>
          </li>
        ))}
      </ol>
      <button type="button" className="pager__next" data-pager-next hidden>
        <svg className="pager__arrow" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
          <path d="M8 2v11M3 8l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="2" />
        </svg>
        <span className="pager__next-label" data-pager-next-label>
          Next section
        </span>
      </button>
    </nav>
  );
}

export function Footer({
  name,
  hasProjects,
  profiles = [],
}: {
  name: string;
  hasProjects: boolean;
  /** The owner's links (already limited by profileLinks), in a nav of their own. */
  profiles?: readonly Link[];
}) {
  return (
    <footer className="footer">
      <div className="wrap footer__inner">
        <p>
          © {new Date().getFullYear()} {name}
        </p>
        {profiles.length > 0 ? (
          <nav aria-label="Profiles">
            <ul className="footer__links">
              {profiles.map((link) => (
                <li key={link.url}>
                  <a href={link.url} rel="noopener noreferrer me">
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        ) : null}
        <nav aria-label="Footer">
          <ul className="footer__links">
            {hasProjects ? (
              <li>
                <a href="/projects">All projects</a>
              </li>
            ) : null}
            {FOOTER_PAGES.map((page) => (
              <li key={page.route}>
                <a href={page.route}>{page.label}</a>
              </li>
            ))}
            <li>
              <a href="#top">Back to top</a>
            </li>
          </ul>
        </nav>
      </div>
    </footer>
  );
}
