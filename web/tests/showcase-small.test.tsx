import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Showcase } from "@/components/public/Showcase";
import { SETTINGS_FIELDS, toForm } from "@/lib/admin/content-types";
import { SMALL_SCREENS as ADMIN_SMALL, settingsSchema } from "@/lib/admin/schemas";
import { pageModel } from "@/lib/public/content";
import { SMALL_SCREENS, smallOf } from "@/lib/public/showcase";
import type { PublicSite } from "@/lib/site";

const PALETTE = "11111111-1111-4111-8111-111111111111";

const project = (title: string) => ({
  id: `id-${title}`,
  data: {
    title, summary: "S.", body: "", status: "live", colour: "blue", tags: [], images: [],
    links: [], fields: [{ label: "What I built", value: "All of it" }],
  },
});

const site = (count: number, settings = {}): PublicSite => ({
  settings,
  palettes: [],
  media: {},
  sections: [
    { type: "projects", title: "Work", items: Array.from({ length: count }, (_, i) => project(`P${i + 1}`)) },
  ],
});
const html = (s: PublicSite) => renderToStaticMarkup(<Showcase projects={pageModel(s).projects} site={s} />);

const base = {
  title: "A site",
  description: "",
  contact_form: true,
  showcase_layout: "ring",
  layout_switcher: false,
  palette_mode: "fixed",
  default_palette_id: PALETTE,
  enabled_palette_ids: [PALETTE],
};

describe("the small-screens list", () => {
  it("is the carousel then the grid, in the public code and the admin schema alike", () => {
    expect([...SMALL_SCREENS]).toEqual(["carousel", "grid"]);
    expect([...ADMIN_SMALL]).toEqual([...SMALL_SCREENS]);
  });

  it("accepts the exact names only and falls back to the carousel", () => {
    expect(smallOf("grid")).toBe("grid");
    expect(smallOf("carousel")).toBe("carousel");
    expect(["Grid", "GRID", " grid", "grid ", "grids", "small", "", null, undefined, 3, ["grid"]].map(smallOf)).toEqual(
      Array(11).fill("carousel"),
    );
  });
});

describe("the admin schema", () => {
  it("takes a draft with no choice stored, as every older site has", () => {
    expect(settingsSchema.safeParse(base).success).toBe(true);
  });

  it("takes each choice", () => {
    for (const value of SMALL_SCREENS) {
      expect(settingsSchema.safeParse({ ...base, showcase_small: value }).success).toBe(true);
    }
  });

  it("refuses anything else, as the serializer does", () => {
    const accepts = (value: unknown) => settingsSchema.safeParse({ ...base, showcase_small: value }).success;
    expect(["Grid", "grid ", "grids", "small", "", null, 3].map(accepts)).toEqual(Array(7).fill(false));
  });
});

describe("the /desk field", () => {
  const field = SETTINGS_FIELDS.find((f) => f.name === "showcase_small");

  it("is a choice of Carousel and Grid with the hint about touch and reduced motion", () => {
    expect(field).toEqual({
      name: "showcase_small",
      label: "Project showcase on small screens",
      kind: "choice",
      options: [
        ["carousel", "Carousel"],
        ["grid", "Grid"],
      ],
      hint: "Also used on touch screens and when a visitor asks for less motion.",
    });
  });

  it("sits with the other showcase settings", () => {
    const names = SETTINGS_FIELDS.map((f) => f.name);
    expect(names.indexOf("showcase_small")).toBe(names.indexOf("layout_switcher") + 1);
  });

  it("shows the carousel when nothing is stored and what is stored otherwise", () => {
    expect(toForm(SETTINGS_FIELDS, {}).showcase_small).toBe("carousel");
    expect(toForm(SETTINGS_FIELDS, { showcase_small: "grid" }).showcase_small).toBe("grid");
  });
});

describe("the showcase markup", () => {
  it("carries the choice for small screens on the showcase", () => {
    expect(html(site(3, { showcase_small: "grid" }))).toContain('data-small="grid"');
    expect(html(site(3, { showcase_small: "carousel" }))).toContain('data-small="carousel"');
  });

  it("is the carousel when the setting is missing or odd", () => {
    for (const settings of [{}, { showcase_small: "Grid" }, { showcase_small: 3 }, { showcase_small: null }]) {
      const out = html(site(3, settings));
      expect(out).toContain('data-small="carousel"');
      expect(out).not.toContain('data-small="grid"');
    }
  });

  it("keeps the owner's layout and the visitor's choices as they were", () => {
    const out = html(site(3, { showcase_layout: "train", layout_switcher: true, showcase_small: "grid" }));
    expect(out).toContain('data-layout="train"');
    const values = (out.match(/<input[^>]*>/g) ?? []).map((tag) => /value="(\w+)"/.exec(tag)?.[1]);
    expect(values).toEqual(["ring", "vertical", "stack", "train", "grid"]);
  });

  it("still prerenders every card and the hidden controls, with no style attribute", () => {
    const out = html(site(4, { showcase_small: "grid" }));
    expect(out.match(/<article/g)).toHaveLength(4);
    expect(out).toMatch(/data-showcase-controls="true" hidden=""/);
    expect(out).not.toMatch(/\sstyle=/);
  });
});
