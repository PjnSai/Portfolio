import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProjectCard } from "@/components/public/ProjectCard";
import { Showcase } from "@/components/public/Showcase";
import { pageModel } from "@/lib/public/content";
import { inPairs } from "@/lib/public/showcase";
import type { PublicSite } from "@/lib/site";

const project = (n: number) => ({
  id: `id-${n}`,
  data: {
    title: `Project ${n}`, summary: `Summary ${n}.`, body: "", status: "live", colour: "blue",
    tags: [`tag-${n}`], images: [], links: [{ label: "Code", url: `https://example.com/${n}` }],
    fields: [{ label: "What I built", value: `Part ${n}` }],
  },
});

const site = (count: number): PublicSite => ({
  settings: {},
  palettes: [],
  media: {},
  sections: [{ type: "projects", title: "Work", items: Array.from({ length: count }, (_, i) => project(i + 1)) }],
});

const DECK_OPEN = '<ul class="cards showcase__deck" data-showcase-deck="true">';
const DECK_CLOSE = '</ul><div class="showcase__controls"';

// The deck's inner markup as the page writes it, and as one plain list of cards with no grouping.
function decks(count: number) {
  const s = site(count);
  const { projects } = pageModel(s);
  const out = renderToStaticMarkup(<Showcase projects={projects} site={s} />);
  const start = out.indexOf(DECK_OPEN);
  const end = out.indexOf(DECK_CLOSE);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  const plain = renderToStaticMarkup(
    <>
      {projects.map((p) => (
        <li key={p.id} className="showcase__slot" data-slot>
          <ProjectCard project={p} site={s} detail />
        </li>
      ))}
    </>,
  );
  return { deck: out.slice(start + DECK_OPEN.length, end), plain, out };
}

describe("inPairs", () => {
  it("keeps the order and puts the odd one last on its own", () => {
    expect(inPairs([])).toEqual([]);
    expect(inPairs([1])).toEqual([[1]]);
    expect(inPairs([1, 2])).toEqual([[1, 2]]);
    expect(inPairs([1, 2, 3])).toEqual([[1, 2], [3]]);
    expect(inPairs([1, 2, 3, 4, 5, 6, 7, 8])).toEqual([[1, 2], [3, 4], [5, 6], [7, 8]]);
  });

  it("leaves the list it is given alone", () => {
    const items = [1, 2, 3];
    inPairs(items);
    expect(items).toEqual([1, 2, 3]);
  });
});

describe("the deck with cards in pairs", () => {
  for (const count of [1, 2, 3, 4, 7, 8]) {
    it(`writes exactly the plain list of ${count} card(s), with no extra element`, () => {
      const { deck, plain } = decks(count);
      expect(deck).toBe(plain);
    });

    it(`shows each of ${count} card(s) once, in the owner's order`, () => {
      const { deck } = decks(count);
      expect(deck.match(/<li class="showcase__slot" data-slot="true">/g)).toHaveLength(count);
      expect(deck.match(/<article/g)).toHaveLength(count);
      const titles = [...deck.matchAll(/Project (\d+)</g)].map((m) => Number(m[1]));
      expect([...new Set(titles)]).toEqual(Array.from({ length: count }, (_, i) => i + 1));
    });
  }

  it("keeps one dot per card in the controls, in order", () => {
    const { out } = decks(7);
    const dots = [...out.matchAll(/aria-label="Project (\d+) of 7: Project \d+"/g)].map((m) => Number(m[1]));
    expect(dots).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});
