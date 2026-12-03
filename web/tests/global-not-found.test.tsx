import { existsSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicSite } from "@/lib/site";

const load = vi.hoisted(() => vi.fn());
vi.mock("@/lib/site", async (original) => ({ ...(await original<object>()), loadSite: load }));
// The real module calls next/font, which only works inside a Next build.
vi.mock("chosen-font-pair", () => ({ FONT_PAIR: "default", fontVariables: "face-a face-b face-c" }));

const project = {
  id: "p1",
  data: { title: "One", summary: "S.", body: "", status: "live", colour: "blue", tags: [], links: [], fields: [], images: [] },
};

const site = (withProject: boolean): PublicSite => ({
  settings: {},
  palettes: [],
  media: {},
  sections: [
    { type: "hero", title: "Hero", name: "Test Name", role: "Role", body: "Hello." },
    { type: "projects", title: "Work", items: withProject ? [project] : [] },
  ],
});

const notFound = async (withProject = true) => {
  load.mockResolvedValue(site(withProject));
  const { default: GlobalNotFound } = await import("@/app/global-not-found");
  return renderToStaticMarkup(await GlobalNotFound());
};

const layout = async () => {
  load.mockResolvedValue(site(true));
  const { default: RootLayout } = await import("@/app/layout");
  return renderToStaticMarkup(await RootLayout({ children: <p>x</p>, params: Promise.resolve({}) }));
};

const upTo = (html: string, marker: string) => html.slice(0, html.indexOf(marker));

beforeEach(() => load.mockReset());

describe("the 404 page", () => {
  it("is a whole document with the site's nav, its words and a way home", async () => {
    const out = await notFound();
    expect(out.startsWith('<html lang="en-GB"')).toBe(true);
    expect(out).toContain('<header class="nav"');
    expect(out).toContain('<footer class="footer"');
    expect(out).toContain("Error 404");
    expect(out).toContain("Page not found");
    expect(out).toContain('<a class="btn btn--fill" href="/">Go to the home page</a>');
  });

  it("offers the projects page only when the site has projects", async () => {
    expect(await notFound(true)).toContain('href="/projects"');
    expect(await notFound(false)).not.toContain('href="/projects"');
  });

  it("has the same head as every other page: the boot script and the palette style", async () => {
    expect(upTo(await notFound(), "<body")).toBe(upTo(await layout(), "<body"));
  });
});

// Next sends a root not-found.tsx inside every page it builds, so the 404
// page's markup was repeated in each page's inline scripts and its hashes
// filled each page's Content-Security-Policy line.
describe("how the 404 page is wired", () => {
  const web = (path: string) => new URL(`../${path}`, import.meta.url);

  it("is a global 404 page and there is no root not-found file", () => {
    expect(existsSync(web("app/global-not-found.tsx"))).toBe(true);
    expect(existsSync(web("app/not-found.tsx"))).toBe(false);
  });

  it("is switched on in the Next configuration", () => {
    expect(readFileSync(web("next.config.ts"), "utf8")).toContain("experimental: { globalNotFound: true }");
  });
});
