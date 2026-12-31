import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Placeholder } from "@/components/public/bits";
import { SectionPage } from "@/components/public/Sections";
import { NO_PAGES, pageModel } from "@/lib/public/content";
import { hiddenMetadata, sectionMetadata } from "@/lib/public/meta";
import { loadSite } from "@/lib/site";

export const dynamicParams = false;

// One page per section the owner gave a page of its own. With none, one
// placeholder page stands in, kept out of search.
export async function generateStaticParams() {
  const pages = pageModel(await loadSite()).pages.map((entry) => ({ section: entry.anchor }));
  return pages.length > 0 ? pages : [{ section: NO_PAGES }];
}

async function find(name: string) {
  const site = await loadSite();
  const model = pageModel(site);
  return { site, model, entry: model.pages.find((page) => page.anchor === name) };
}

export async function generateMetadata({ params }: PageProps<"/[section]">): Promise<Metadata> {
  const { model, entry } = await find((await params).section);
  return entry ? sectionMetadata(model, entry) : hiddenMetadata(`Sections | ${model.name}`);
}

export default async function OwnPage({ params }: PageProps<"/[section]">) {
  const name = (await params).section;
  const { site, model, entry } = await find(name);
  if (!entry && name === NO_PAGES) {
    return (
      <div className="wrap page">
        <h1 tabIndex={-1}>Sections</h1>
        <Placeholder>No section has a page of its own.</Placeholder>
      </div>
    );
  }
  if (!entry) notFound();
  return <SectionPage entry={entry} site={site} model={model} />;
}
