import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Picture } from "@/components/public/bits";
import { Hero, SectionBlock } from "@/components/public/Sections";
import { pageModel } from "@/lib/public/content";
import type { PublicSite, SiteMedia } from "@/lib/site";

// What every image on the public pages carries: its size (so the page does not
// jump), its alt text, and lazy loading except for the first picture a visitor
// sees (the portrait, and the first image of a project's own page).

const MEDIA: SiteMedia = {
  width: 1600,
  height: 900,
  sources: [
    { width: 480, height: 270, url: "/api/v1/media/aaaa-480.webp" },
    { width: 1600, height: 900, url: "/api/v1/media/aaaa-1600.webp" },
  ],
};
const ID = "11111111-1111-1111-1111-111111111111";
const SECOND = "22222222-2222-2222-2222-222222222222";
const slot = (media: string, alt: string) => ({ media, alt, caption: "" });

const SITE: PublicSite = {
  settings: {},
  palettes: [],
  media: { [ID]: MEDIA, [SECOND]: MEDIA },
  sections: [
    { type: "about", title: "About", photo: slot(ID, "Portrait at a desk"), items: [] },
    {
      type: "projects",
      title: "Work",
      items: [
        {
          id: "p1",
          data: {
            title: "Ledger", summary: "One.", body: "", status: "live", colour: "blue",
            tags: [], links: [], fields: [],
            images: [slot(ID, "The ledger screen"), slot(SECOND, "The report screen")],
          },
        },
      ],
    },
    { type: "gallery", title: "Gallery", items: [{ id: "g1", data: slot(ID, "Work in progress") }] },
  ],
};

const html = (node: React.ReactElement) => renderToStaticMarkup(node);
const images = (markup: string) => markup.match(/<img[^>]*>/g) ?? [];

describe("Picture", () => {
  it("writes the size, the alt text and lazy loading on an ordinary image", () => {
    const [tag] = images(
      html(<Picture slot={slot(ID, "A desk")} media={MEDIA} sizes="100vw" placeholder="TODO" />),
    );
    expect(tag).toContain('width="1600"');
    expect(tag).toContain('height="900"');
    expect(tag).toContain('alt="A desk"');
    expect(tag).toContain('loading="lazy"');
    expect(tag).toContain('decoding="async"');
    expect(tag).toContain("480w");
  });

  it("loads an image straight away only when asked to", () => {
    const [tag] = images(
      html(<Picture slot={slot(ID, "A desk")} media={MEDIA} sizes="100vw" placeholder="TODO" eager />),
    );
    expect(tag).toContain('loading="eager"');
    expect(tag).not.toContain('loading="lazy"');
  });

  it("shows a visible placeholder, not an image, when there is no media", () => {
    const markup = html(<Picture slot={slot(ID, "A desk")} media={undefined} sizes="100vw" placeholder="TODO: image" />);
    expect(images(markup)).toHaveLength(0);
    expect(markup).toContain("TODO: image");
  });
});

describe("where the pages use it", () => {
  const model = pageModel(SITE);

  it("does not lazy-load the portrait in the hero", () => {
    const [tag] = images(html(<Hero site={SITE} model={model} />));
    expect(tag).toContain('alt="Portrait at a desk"');
    expect(tag).toContain('loading="eager"');
  });

  it("lazy-loads the project card image and the gallery images", () => {
    for (const type of ["projects", "gallery"]) {
      const entry = model.sections.find((section) => section.type === type)!;
      const found = images(html(<SectionBlock entry={entry} site={SITE} model={model} />));
      expect(found.length).toBeGreaterThan(0);
      for (const tag of found) {
        expect(tag).toMatch(/alt="[^"]+"/);
        expect(tag).toContain('width="1600"');
        expect(tag).toContain('height="900"');
        expect(tag).toContain('loading="lazy"');
      }
    }
  });

  it("does not lazy-load the first image on a project's own page, and lazy-loads the rest", async () => {
    vi.resetModules();
    vi.doMock("@/lib/site", async (original) => ({
      ...(await original<typeof import("@/lib/site")>()),
      loadSite: async () => SITE,
    }));
    const { default: CaseStudy } = await import("@/app/(site)/projects/[slug]/page");
    const slug = pageModel(SITE).projects[0].slug;
    const found = images(html(await CaseStudy({ params: Promise.resolve({ slug }) } as never)));
    vi.doUnmock("@/lib/site");

    expect(found).toHaveLength(2);
    expect(found[0]).toContain('alt="The ledger screen"');
    expect(found[0]).toContain('loading="eager"');
    expect(found[1]).toContain('alt="The report screen"');
    expect(found[1]).toContain('loading="lazy"');
  });
});
