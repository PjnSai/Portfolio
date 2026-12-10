import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublicSite } from "@/lib/site";

// The three home-page loaders are placed together by PageLoaders. They render
// nothing, so the markup the hero and the contact block write is all a visitor
// without JavaScript gets, and what the loaders look for must still be there.

const SET = { NEXT_PUBLIC_API_BASE_URL: "http://localhost:8100", NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000BB" };

// The build read viewing as on.
const VIEWABLE = { canView: true, canRequest: true, instantDownload: true, updated: null };

const SITE: PublicSite = {
  settings: {},
  palettes: [],
  media: {},
  sections: [
    { type: "projects", title: "Work", items: [] },
    { type: "contact", title: "Contact", items: [] },
  ],
};

async function render(env: Record<string, string>) {
  vi.resetModules();
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  const { PageLoaders } = await import("@/components/public/PageLoaders");
  const { ContactBlock } = await import("@/components/public/ContactBlock");
  const { Hero } = await import("@/components/public/Sections");
  const { pageModel } = await import("@/lib/public/content");
  return {
    loaders: renderToStaticMarkup(<PageLoaders />),
    hero: renderToStaticMarkup(<Hero site={SITE} model={pageModel(SITE)} cv={VIEWABLE} />),
    contact: renderToStaticMarkup(<ContactBlock site={SITE} />),
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("PageLoaders", () => {
  it("writes no markup of its own", async () => {
    expect((await render(SET)).loaders).toBe("");
    expect((await render({ ...SET, NEXT_PUBLIC_API_BASE_URL: "" })).loaders).toBe("");
  });

  it("leaves the hero's Preview CV markup and the contact form's markup in the page", async () => {
    const { hero, contact } = await render(SET);
    expect(hero).toContain("data-cv-preview");
    expect(hero).toContain("data-cv-note");
    expect(hero).toContain("data-cv-check");
    expect(contact).toContain("data-contact-root");
    expect(contact).toContain("data-contact-failed");
    expect(contact.match(/<form id="contact-form"/g)).toHaveLength(1);
  });

  it("adds nothing to the hero or the contact block when there is no API", async () => {
    const { hero, contact } = await render({ ...SET, NEXT_PUBLIC_API_BASE_URL: "" });
    expect(hero).not.toContain("data-cv-preview");
    expect(contact).not.toContain("data-contact-root");
    expect(contact).not.toContain("<script");
  });
});
