import type { ReactNode } from "react";
import { SkipLink } from "@/components/public/bits";
import { DisplayEnhancer } from "@/components/public/DisplayEnhancer";
import { NavEnhancer } from "@/components/public/NavEnhancer";
import { Footer, SiteNav } from "@/components/public/SiteNav";
import { MORE_FROM, pageModel } from "@/lib/public/content";
import { pickablePalettes } from "@/lib/public/tokens";
import type { PublicSite } from "@/lib/site";

/** The nav, main landmark and footer every public page shares, the 404 page too. */
export function SiteChrome({ site, children }: { site: PublicSite; children: ReactNode }) {
  const model = pageModel(site);
  return (
    <div className="site" id="top">
      <SkipLink />
      <SiteNav
        name={model.name}
        sections={model.sections}
        contact={model.contact?.anchor}
        palettes={pickablePalettes(site)}
        allProjects={model.projects.length >= MORE_FROM}
      />
      <main id="main" tabIndex={-1}>
        {children}
      </main>
      <Footer name={model.name} hasProjects={model.projects.length > 0} />
      <NavEnhancer />
      <DisplayEnhancer />
    </div>
  );
}
