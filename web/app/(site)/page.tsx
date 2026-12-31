import type { Metadata } from "next";
import { Fragment } from "react";
import { JsonLd } from "@/components/public/bits";
import { PageLoaders } from "@/components/public/PageLoaders";
import { Hero, MoreLinks, SectionBlock, SkillsStrip } from "@/components/public/Sections";
import { SectionPager } from "@/components/public/SiteNav";
import { pageModel } from "@/lib/public/content";
import { loadCvStatus } from "@/lib/public/cv-build";
import { lookFrom } from "@/lib/public/look";
import { hiddenMetadata, homeMetadata, personData } from "@/lib/public/meta";
import { loadSite } from "@/lib/site";

// Built from the published site at build time.
// With nothing published the home page is a placeholder and stays out of search.
export async function generateMetadata(): Promise<Metadata> {
  const site = await loadSite();
  if (site.sections.length === 0) return hiddenMetadata(site.settings.title || "Portfolio");
  return homeMetadata(site, pageModel(site));
}

export default async function Home() {
  const site = await loadSite();
  if (site.sections.length === 0) {
    return (
      <div className="wrap placeholder-page">
        <h1>{site.settings.title || "Portfolio"}</h1>
        <p>Site coming soon</p>
      </div>
    );
  }
  const model = pageModel(site);
  const look = lookFrom(site.settings);
  const cv = await loadCvStatus();
  return (
    <>
      <JsonLd data={personData(site, model)} />
      <Hero site={site} model={model} cv={cv} />
      {look.show_skills_ticker ? <SkillsStrip site={site} /> : null}
      {model.sections.map((entry) => (
        <Fragment key={entry.anchor}>
          {entry === model.contact ? <MoreLinks pages={model.pages} /> : null}
          <SectionBlock entry={entry} site={site} model={model} cv={cv} />
        </Fragment>
      ))}
      {model.contact ? null : <MoreLinks pages={model.pages} />}
      {look.show_side_tabs ? <SectionPager sections={model.sections} /> : null}
      <PageLoaders />
    </>
  );
}
