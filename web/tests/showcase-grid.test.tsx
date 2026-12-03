import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Showcase } from "@/components/public/Showcase";
import { LAYOUTS as ADMIN_LAYOUTS, settingsSchema } from "@/lib/admin/schemas";
import { pageModel } from "@/lib/public/content";
import { LAYOUT_NAMES, LAYOUTS, layoutOf, stackOffsetOf } from "@/lib/public/showcase";
import type { PublicSite } from "@/lib/site";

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

describe("the layout lists", () => {
  it("name Grid last, in the public code and the admin schema alike", () => {
    expect(LAYOUTS).toEqual(["ring", "vertical", "stack", "train", "grid"]);
    expect([...ADMIN_LAYOUTS]).toEqual([...LAYOUTS]);
    expect(LAYOUT_NAMES.grid).toBe("Grid");
  });

  it("accept the exact name only and still fall back to the ring", () => {
    expect(layoutOf("grid")).toBe("grid");
    expect(["Grid", "GRID", " grid", "grids", "", null, 3].map(layoutOf)).toEqual(Array(7).fill("ring"));
  });

  it("let the admin schema take grid and refuse its near misses", () => {
    const accepts = (value: unknown) => settingsSchema.shape.showcase_layout.safeParse(value).success;
    expect(accepts("grid")).toBe(true);
    expect(["Grid", "grid ", "grids"].map(accepts)).toEqual([false, false, false]);
  });
});

describe("the Grid showcase markup", () => {
  it("prerenders every card, the owner's layout and the hidden controls, with no style attribute", () => {
    const out = html(site(5, { showcase_layout: "grid" }));
    expect(out).toContain('data-layout="grid"');
    expect(out.match(/<article/g)).toHaveLength(5);
    expect(out).toMatch(/data-showcase-controls="true" hidden=""/);
    expect(out).not.toMatch(/\sstyle=/);
    expect(out).not.toContain("data-offset");
  });

  it("offers Grid last among the visitor's choices, checked when it is the owner's", () => {
    const out = html(site(3, { showcase_layout: "grid", layout_switcher: true }));
    const radios = out.match(/<input[^>]*>/g) ?? [];
    const valueOf = (tag: string) => /value="(\w+)"/.exec(tag)?.[1];
    expect(radios.map(valueOf)).toEqual(["ring", "vertical", "stack", "train", "grid"]);
    expect(radios.filter((tag) => tag.includes('checked=""')).map(valueOf)).toEqual(["grid"]);
  });

  it("leaves the default alone: no setting means the ring", () => {
    expect(html(site(3))).toContain('data-layout="ring"');
  });
});

describe("Stack offsets", () => {
  const offsets = (active: number, count: number) =>
    Array.from({ length: count }, (_, i) => stackOffsetOf(i, active, count));

  it("keep the start picture: front card, then the next ones behind it", () => {
    expect(offsets(0, 8)).toEqual([0, 1, 2, 3, 3, 3, 3, -1]);
    expect(offsets(0, 4)).toEqual([0, 1, 2, -1]);
  });

  it("wrap: after the last project the first ones are behind it", () => {
    expect(offsets(7, 8)).toEqual([1, 2, 3, 3, 3, 3, -1, 0]);
    expect(offsets(3, 4)).toEqual([1, 2, -1, 0]);
  });

  it("make the step from the last project to the first like any other step", () => {
    const pattern = (active: number, count: number) => {
      const found = offsets(active, count);
      return [...found.slice(active), ...found.slice(0, active)];
    };
    for (const count of [3, 4, 5, 8, 12]) {
      for (let active = 0; active < count; active += 1) {
        expect(pattern(active, count)).toEqual(pattern(0, count));
      }
    }
  });

  it("put the card just before the front one on the gone side, at every position", () => {
    for (const count of [3, 4, 8]) {
      for (let active = 0; active < count; active += 1) {
        const found = offsets(active, count);
        expect(found[active]).toBe(0);
        expect(found[(active + count - 1) % count]).toBe(-1);
        expect(found[(active + 1) % count]).toBe(1);
        expect(found.filter((o) => o < 0)).toHaveLength(1);
      }
    }
  });

  it("never repeat an offset on small counts and never go past three", () => {
    for (const count of [3, 4]) {
      for (let active = 0; active < count; active += 1) {
        expect(new Set(offsets(active, count)).size).toBe(count);
      }
    }
    for (let active = 0; active < 30; active += 1) {
      expect(Math.max(...offsets(active, 30))).toBe(3);
    }
  });

  it("keep two cards as a pair, one in front and one behind, and one card alone", () => {
    expect(offsets(0, 2)).toEqual([0, 1]);
    expect(offsets(1, 2)).toEqual([1, 0]);
    expect(offsets(0, 1)).toEqual([0]);
  });
});
