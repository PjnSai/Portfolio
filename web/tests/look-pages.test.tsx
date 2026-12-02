import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SectionHeader } from "@/components/public/bits";
import { SectionBlock } from "@/components/public/Sections";
import { pageModel } from "@/lib/public/content";
import type { PublicSite } from "@/lib/site";

const load = vi.hoisted(() => vi.fn());
vi.mock("@/lib/site", async (original) => ({ ...(await original<object>()), loadSite: load }));
// The real module calls next/font, which only works inside a Next build.
vi.mock("chosen-font-pair", () => ({ FONT_PAIR: "default", fontVariables: "face-a face-b face-c" }));

const site = (settings: Record<string, unknown> = {}): PublicSite => ({
  settings,
  palettes: [],
  media: {},
  sections: [
    { type: "hero", title: "Hero", name: "Test Name", role: "Role", body: "Hello." },
    { type: "about", title: "About me", body: "About text.", items: [] },
    {
      type: "projects",
      title: "Work",
      items: [
        {
          id: "p1",
          data: { title: "One", summary: "S.", body: "", status: "live", colour: "blue", tags: [], links: [], fields: [], images: [] },
        },
      ],
    },
    { type: "skills", title: "Skills", items: [{ id: "s", data: { name: "Group", skills: ["Python", "SQL"] } }] },
  ],
});

const home = async (settings: Record<string, unknown> = {}) => {
  load.mockResolvedValue(site(settings));
  const { default: Home } = await import("@/app/(site)/page");
  return renderToStaticMarkup(await Home());
};

beforeEach(() => load.mockReset());

describe("the section label", () => {
  const header = (labelStyle?: "numbered" | "plain" | "none") =>
    renderToStaticMarkup(<SectionHeader number="02" label="Projects" title="Work" id="t" labelStyle={labelStyle} />);

  it("is numbered unless told otherwise", () => {
    expect(header()).toBe(header("numbered"));
    expect(header()).toContain('<p class="label">02 / Projects</p>');
  });

  it("plain shows the name alone", () => {
    expect(header("plain")).toContain('<p class="label">Projects</p>');
    expect(header("plain")).not.toContain("02");
  });

  it("none builds no label at all and keeps the heading", () => {
    expect(header("none")).not.toContain("label");
    expect(header("none")).toContain('<h2 id="t" tabindex="-1">Work</h2>');
  });

  it.each([
    [{}, "01 / About"],
    [{ section_label: "numbered" }, "01 / About"],
    [{ section_label: "plain" }, ">About<"],
  ])("follows the published settings %j", (settings, expected) => {
    const s = site(settings);
    const model = pageModel(s);
    const out = renderToStaticMarkup(<SectionBlock entry={model.sections[0]} site={s} model={model} />);
    expect(out).toContain(expected);
  });

  it("is absent from every section when the setting is none", () => {
    const s = site({ section_label: "none" });
    const model = pageModel(s);
    for (const entry of model.sections) {
      expect(renderToStaticMarkup(<SectionBlock entry={entry} site={s} model={model} />)).not.toContain('class="label"');
    }
  });
});

describe("the home page with every switch on, or with the keys missing", () => {
  it.each([[{}], [{ show_stat_tiles: true, show_skills_ticker: true, show_side_tabs: true }]])(
    "builds the stat tiles, the skills strip and the side tabs for %j",
    async (settings) => {
      const out = await home(settings);
      expect(out).toContain('class="tiles"');
      expect(out).toContain('class="strip"');
      expect(out).toContain("data-marquee");
      expect(out).toContain('class="pager"');
      expect(out).toContain("data-pager-next");
    },
  );
});

describe("the switches", () => {
  it("stat tiles off: no tiles are built, the rest of About stays", async () => {
    const out = await home({ show_stat_tiles: false });
    expect(out).not.toContain("tiles");
    expect(out).not.toContain("tile__value");
    expect(out).toContain("About text.");
    expect(out).toContain('class="strip"');
    expect(out).toContain('class="pager"');
  });

  it("skills strip off: no strip, no marquee hooks and no skills list under the hero", async () => {
    const out = await home({ show_skills_ticker: false });
    expect(out).not.toContain('class="strip');
    expect(out).not.toContain("data-marquee");
    expect(out).not.toContain("Skills strip");
    expect(out).toContain('class="tiles"');
    expect(out).toContain('class="pager"');
  });

  it("side tabs off: no pager, no Next section button, and the nav links are still there", async () => {
    const out = await home({ show_side_tabs: false });
    expect(out).not.toContain('class="pager"');
    expect(out).not.toContain("pager__");
    expect(out).not.toContain("data-pager-next");
    expect(out).not.toContain('aria-label="Sections"');
    expect(out).toContain('class="tiles"');
    expect(out).toContain('class="strip"');
    for (const anchor of ["about", "projects", "skills"]) expect(out).toContain(`id="${anchor}"`);
  });

  it("all three off at once", async () => {
    const out = await home({ show_stat_tiles: false, show_skills_ticker: false, show_side_tabs: false });
    for (const gone of ["tiles", "strip", "data-marquee", "pager"]) expect(out).not.toContain(gone);
    expect(out).toContain("About text.");
  });

  it("a switch with a value that is not false stays on", async () => {
    const out = await home({ show_stat_tiles: "false", show_skills_ticker: 0, show_side_tabs: null });
    expect(out).toContain('class="tiles"');
    expect(out).toContain('class="strip"');
    expect(out).toContain('class="pager"');
  });
});

describe("the root layout", () => {
  const layout = async (settings: Record<string, unknown>) => {
    load.mockResolvedValue(site(settings));
    const { default: RootLayout } = await import("@/app/layout");
    return renderToStaticMarkup(await RootLayout({ children: <p>x</p>, params: Promise.resolve({}) }));
  };

  it("writes the default of every choice on <html> when nothing is set", async () => {
    const out = await layout({});
    for (const attribute of [
      'data-font-pair="default"',
      'data-heading-weight="default"',
      'data-text-size="default"',
      'data-border-weight="default"',
      'data-section-label="numbered"',
      'data-hero-text="default"',
    ]) {
      expect(out).toContain(attribute);
    }
    expect(out).toContain('class="face-a face-b face-c"');
  });

  it("writes each non-default choice as the page's data attribute", async () => {
    const out = await layout({
      heading_weight: "light",
      text_size: "large",
      border_weight: "bold",
      section_label: "plain",
      hero_text: "compact",
    });
    for (const attribute of [
      'data-heading-weight="light"',
      'data-text-size="large"',
      'data-border-weight="bold"',
      'data-section-label="plain"',
      'data-hero-text="compact"',
    ]) {
      expect(out).toContain(attribute);
    }
  });

  it("writes the default for a value it does not know", async () => {
    const out = await layout({ text_size: "huge", section_label: "" });
    expect(out).toContain('data-text-size="default"');
    expect(out).toContain('data-section-label="numbered"');
  });

  it("refuses to build when the settings name a font pair the build was not made with", async () => {
    await expect(layout({ font_pair: "hanken-plex" })).rejects.toThrow(/"hanken-plex" font pair but the build has "default"/);
  });

  it("keeps the boot script and adds no style attribute", async () => {
    const out = await layout({ text_size: "large" });
    expect(out).not.toMatch(/\sstyle=/);
    expect(out).toContain("<script>(function(){");
  });
});
