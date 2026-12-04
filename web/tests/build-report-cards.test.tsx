import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Showcase } from "@/components/public/Showcase";
import { projectCards } from "@/lib/build-report";
import { pageModel } from "@/lib/public/content";
import type { PublicSite } from "@/lib/site";

const project = (n: number) => ({
  id: `id-${n}`,
  data: {
    title: `Project ${n}`, summary: `Summary ${n}.`, body: "", status: "live", colour: "blue",
    tags: [`tag-${n}`], images: [], links: [], fields: [],
  },
});

const site = (count: number): PublicSite => ({
  settings: {},
  palettes: [],
  media: {},
  sections: [{ type: "projects", title: "Work", items: Array.from({ length: count }, (_, i) => project(i + 1)) }],
});

// The build report counts cards by the slot attribute the showcase writes; if
// the attribute is renamed or dropped, /desk would show the wrong number.
describe("the build report's card count follows the showcase markup", () => {
  for (const count of [0, 1, 4, 7, 8]) {
    it(`finds ${count} card(s)`, () => {
      const s = site(count);
      const html = renderToStaticMarkup(<Showcase projects={pageModel(s).projects} site={s} />);
      expect(projectCards(html)).toBe(count);
    });
  }
});
